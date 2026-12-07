const pool = require("../db/db");
const { changeStock, pickWarehouse, stockInfo } = require("../services/stock");
const { notifyCriticalCrossings } = require("../services/automation");

// GET /api/orders
async function list(req, res) {
  const { rows } = await pool.query("SELECT * FROM orders ORDER BY created_at DESC");
  res.json(rows);
}

// POST /api/orders
// Body: { customer_email, items: [{ product_id, quantity }, ...] }
// Tek transaction: sipariş + kalemler + stok düşümü + stok hareketleri + toplam tutar.
async function create(req, res) {
  const { customer_email, items } = req.body ?? {};

  // 1) Gelen veriyi kontrol et
  if (typeof customer_email !== "string" || !customer_email.includes("@")) {
    return res.status(400).json({ error: "Geçerli bir customer_email gerekli" });
  }
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "items en az bir kalem içermeli" });
  }
  for (const it of items) {
    if (!Number.isInteger(it?.product_id) || !Number.isInteger(it?.quantity) || it.quantity <= 0) {
      return res.status(400).json({ error: "Her kalemde product_id (tam sayı) ve quantity (pozitif tam sayı) olmalı" });
    }
  }
  if (new Set(items.map((it) => it.product_id)).size !== items.length) {
    return res.status(400).json({ error: "Aynı ürün birden fazla kalemde olamaz" });
  }

  // Kalemleri product_id'ye göre sırala: iki sipariş aynı ürünleri farklı sırayla kilitlemeye
  // çalışırsa birbirini sonsuza kadar bekleyebilir (deadlock). Hep aynı sırayla kilitlemek bunu önler.
  const sorted = [...items].sort((a, b) => a.product_id - b.product_id);

  // Sipariş kodu (UNIQUE kolon); ör. SIP-48213977
  const orderCode = `SIP-${Date.now().toString().slice(-8)}`;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1) Sipariş satırı
    const order = await client.query(
      "INSERT INTO orders (order_code, customer_email) VALUES ($1, $2) RETURNING id",
      [orderCode, customer_email],
    );
    const orderId = order.rows[0].id;

    // 2) Her kalem için: depo seç → stok düş → kalem ekle → hareket kaydı
    const changes = [];
    for (const it of sorted) {
      // 2a) Kalemin tamamını karşılayan depo (en çok stoğu olan). Satırı kilitler.
      const warehouseId = await pickWarehouse(client, it.product_id, it.quantity);
      const product = warehouseId && (await changeStock(client, { productId: it.product_id, warehouseId, delta: -it.quantity }));

      if (!product) {
        await client.query("ROLLBACK"); // sipariş ve önceki kalemlerin stok düşümleri geri alınır
        const info = await stockInfo(pool, it.product_id);
        if (!info) return res.status(404).json({ error: `Ürün bulunamadı (id: ${it.product_id})` });
        const byWh = Object.entries(info.by_warehouse).map(([w, q]) => `${w}: ${q}`).join(", ");
        return res.status(400).json({
          error: `Yetersiz stok: ${info.name} (istenen: ${it.quantity}; tek depodan karşılanmalı — ${byWh})`,
        });
      }
      changes.push({ product, delta: -it.quantity });

      // 2b) Kalem ekle (o anki fiyatla; fiyat sonradan değişse de sipariş tutarı değişmez)
      await client.query(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price, warehouse_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [orderId, it.product_id, it.quantity, product.unit_price, warehouseId],
      );

      // 2c) Hareket kaydı
      await client.query(
        `INSERT INTO stock_movements (product_id, warehouse_id, movement_type, quantity, note)
         VALUES ($1, $2, 'out', $3, $4)`,
        [it.product_id, warehouseId, it.quantity, orderCode],
      );
    }

    // 3) Toplam tutar
    const final = await client.query(
      `UPDATE orders
       SET total_amount = (SELECT SUM(quantity * unit_price) FROM order_items WHERE order_id = $1)
       WHERE id = $1
       RETURNING *`,
      [orderId],
    );

    await client.query("COMMIT");
    notifyCriticalCrossings(changes, { source: "order", order_code: orderCode });
    res.status(201).json(final.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// GET /api/orders/:id
// Sipariş bilgisi + kalemleri (ürün adlarıyla)
async function getById(req, res) {
  const order = await pool.query("SELECT * FROM orders WHERE id = $1", [req.params.id]);
  if (!order.rows[0]) return res.status(404).json({ error: "Sipariş bulunamadı" });

  const items = await pool.query(
    `SELECT oi.product_id,
            p.sku,
            p.name,
            oi.quantity,
            oi.unit_price,
            oi.quantity * oi.unit_price AS line_total,
            p.stock_qty AS current_stock,
            w.name AS warehouse_name
     FROM order_items oi
     JOIN products p ON p.id = oi.product_id
     LEFT JOIN warehouses w ON w.id = oi.warehouse_id
     WHERE oi.order_id = $1`,
    [req.params.id],
  );

  res.json({ ...order.rows[0], items: items.rows });
}

// İzin verilen durum geçişleri: mevcut durum → gidilebilecek durumlar
const TRANSITIONS = {
  pending: ["shipped", "cancelled"],
  confirmed: ["shipped", "cancelled"],
  shipped: ["delivered"],
  delivered: ["returned"],
};
// Bu durumlara geçilince stok geri eklenir
const RESTOCK = { cancelled: "iptal", returned: "iade" };

// PATCH /api/orders/:id/status
// Body: { status }  — iptal ve iadede stok geri eklenir (transaction)
async function updateStatus(req, res) {
  const { status } = req.body ?? {};
  const allStatuses = ["pending", "confirmed", "shipped", "delivered", "cancelled", "returned"];
  if (!allStatuses.includes(status)) {
    return res.status(400).json({ error: `status şunlardan biri olmalı: ${allStatuses.join(", ")}` });
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // 1) Siparişi kilitle ve mevcut durumunu oku (aynı anda iki iptal stoğu iki kez geri eklemesin)
    const current = await client.query("SELECT status, order_code FROM orders WHERE id = $1 FOR UPDATE", [req.params.id]);
    if (!current.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Sipariş bulunamadı" });
    }
    const { status: from, order_code } = current.rows[0];
    if (!(TRANSITIONS[from] ?? []).includes(status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: `'${from}' durumundaki sipariş '${status}' durumuna geçemez` });
    }

    // 2) Durumu güncelle
    const updated = await client.query("UPDATE orders SET status = $2 WHERE id = $1 RETURNING *", [req.params.id, status]);

    if (RESTOCK[status]) {
      // 3) Toplam stoğu bütün kalemler için tek sorguda geri ekle (UPDATE ... FROM)
      await client.query(
        `UPDATE products p
         SET stock_qty = p.stock_qty + oi.quantity
         FROM order_items oi
         WHERE oi.product_id = p.id AND oi.order_id = $1`,
        [req.params.id],
      );

      // 4) Depo stoğunu, kalemin düşüldüğü depoya geri ekle (yoksa satır oluştur)
      await client.query(
        `INSERT INTO warehouse_stock (product_id, warehouse_id, qty)
         SELECT oi.product_id, COALESCE(oi.warehouse_id, 1), oi.quantity
         FROM order_items oi
         WHERE oi.order_id = $1
         ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty = warehouse_stock.qty + EXCLUDED.qty`,
        [req.params.id],
      );

      // 5) Her kalem için 'in' hareketi ekle (INSERT ... SELECT)
      await client.query(
        `INSERT INTO stock_movements (product_id, warehouse_id, movement_type, quantity, note)
         SELECT oi.product_id, COALESCE(oi.warehouse_id, 1), 'in', oi.quantity, $2
         FROM order_items oi
         WHERE oi.order_id = $1`,
        [req.params.id, `${order_code} ${RESTOCK[status]}`],
      );
    }

    await client.query("COMMIT");
    res.json(updated.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  list,
  create,
  getById,
  updateStatus,
};
