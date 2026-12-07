const pool = require("../db/db");
const { changeStock, stockInfo } = require("../services/stock");
const { notifyCriticalCrossings } = require("../services/automation");

// GET /api/stock-movements?limit=50  (son hareketler)
async function list(req, res) {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await pool.query(
    `SELECT m.*, p.sku, p.name AS product_name,
            w.name AS warehouse_name, tw.name AS to_warehouse_name
     FROM stock_movements m
     JOIN products p ON p.id = m.product_id
     LEFT JOIN warehouses w ON w.id = m.warehouse_id
     LEFT JOIN warehouses tw ON tw.id = m.to_warehouse_id
     ORDER BY m.created_at DESC
     LIMIT $1`,
    [limit],
  );
  res.json(rows);
}

// POST /api/stock-movements
// Body: { product_id, movement_type: "in" | "out" | "transfer", quantity, warehouse_id, to_warehouse_id?, note? }
//   in/out:   warehouse_id deposunda stok artar/azalır, toplam da değişir
//   transfer: warehouse_id → to_warehouse_id, toplam değişmez
async function create(req, res) {
  const { product_id, warehouse_id = 1, to_warehouse_id = null, movement_type, quantity, note = null } = req.body ?? {};

  // 1) Gelen veriyi kontrol et
  if (!Number.isInteger(product_id)) return res.status(400).json({ error: "product_id tam sayı olmalı" });
  if (!["in", "out", "transfer"].includes(movement_type))
    return res.status(400).json({ error: "movement_type 'in', 'out' veya 'transfer' olmalı" });
  if (!Number.isInteger(quantity) || quantity <= 0) return res.status(400).json({ error: "quantity pozitif tam sayı olmalı" });
  if (!Number.isInteger(warehouse_id)) return res.status(400).json({ error: "warehouse_id tam sayı olmalı" });
  if (movement_type === "transfer") {
    if (!Number.isInteger(to_warehouse_id)) return res.status(400).json({ error: "Transfer için to_warehouse_id gerekli" });
    if (to_warehouse_id === warehouse_id) return res.status(400).json({ error: "Çıkış ve varış deposu aynı olamaz" });
  }

  // 2) Transaction: stok güncellemesi ve hareket kaydı ya birlikte olur ya hiç olmaz.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    let product;
    let delta = 0; // toplam stoktaki değişim (kritik stok bildirimi için)
    if (movement_type === "transfer") {
      // Önce çıkış deposundan düş (yetmezse dur), sonra varış deposuna ekle
      product = await changeStock(client, { productId: product_id, warehouseId: warehouse_id, delta: -quantity, updateTotal: false });
      if (product) await changeStock(client, { productId: product_id, warehouseId: to_warehouse_id, delta: quantity, updateTotal: false });
    } else {
      delta = movement_type === "in" ? quantity : -quantity;
      product = await changeStock(client, { productId: product_id, warehouseId: warehouse_id, delta });
    }

    if (!product) {
      await client.query("ROLLBACK");
      const info = await stockInfo(pool, product_id);
      if (!info) return res.status(404).json({ error: "Ürün bulunamadı" });
      const wh = await pool.query("SELECT name FROM warehouses WHERE id = $1", [warehouse_id]);
      if (!wh.rows[0]) return res.status(404).json({ error: "Depo bulunamadı" });
      const available = info.by_warehouse[wh.rows[0].name] ?? 0;
      return res.status(400).json({ error: `Yetersiz stok: ${wh.rows[0].name} (mevcut: ${available}, istenen: ${quantity})` });
    }

    const movement = await client.query(
      `INSERT INTO stock_movements (product_id, warehouse_id, to_warehouse_id, movement_type, quantity, note)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [product_id, warehouse_id, movement_type === "transfer" ? to_warehouse_id : null, movement_type, quantity, note],
    );

    await client.query("COMMIT");
    if (delta < 0) notifyCriticalCrossings([{ product, delta }], { source: "stock_movement", movement_id: movement.rows[0].id });
    res.status(201).json({ movement: movement.rows[0], product });
  } catch (err) {
    await client.query("ROLLBACK");
    // Varış deposu yoksa: foreign key ihlali
    if (err.code === "23503") return res.status(404).json({ error: "Depo bulunamadı" });
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { list, create };
