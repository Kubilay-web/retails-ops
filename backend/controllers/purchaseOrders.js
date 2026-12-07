const pool = require("../db/db");
const { changeStock } = require("../services/stock");

// Kalemleriyle birlikte tedarik siparişi(leri). current_stock: ürünün giriş deposundaki güncel stoğu.
const SELECT_PO = `
  SELECT po.*, w.name AS warehouse_name,
         COALESCE(json_agg(json_build_object(
           'product_id', i.product_id, 'sku', p.sku, 'name', p.name,
           'quantity', i.quantity, 'unit_cost', i.unit_cost,
           'current_stock', COALESCE(ws.qty, 0)
         ) ORDER BY p.sku) FILTER (WHERE i.id IS NOT NULL), '[]') AS items
  FROM purchase_orders po
  JOIN warehouses w ON w.id = po.warehouse_id
  LEFT JOIN purchase_order_items i ON i.po_id = po.id
  LEFT JOIN products p ON p.id = i.product_id
  LEFT JOIN warehouse_stock ws ON ws.product_id = i.product_id AND ws.warehouse_id = po.warehouse_id`;

async function findOne(db, id) {
  const { rows } = await db.query(`${SELECT_PO} WHERE po.id = $1 GROUP BY po.id, w.name`, [id]);
  return rows[0] ?? null;
}

// GET /api/purchase-orders
async function list(req, res) {
  const { rows } = await pool.query(`${SELECT_PO} GROUP BY po.id, w.name ORDER BY po.created_at DESC`);
  res.json(rows);
}

// POST /api/purchase-orders
// Body: { supplier, warehouse_id, status: "draft" | "ordered", expected_at?, note?, items: [{ product_id, quantity, unit_cost }] }
async function create(req, res) {
  const { supplier, warehouse_id, status = "ordered", expected_at = null, note = null, items } = req.body ?? {};
  if (typeof supplier !== "string" || supplier.trim().length < 2) return res.status(400).json({ error: "Tedarikçi gerekli" });
  if (!Number.isInteger(warehouse_id)) return res.status(400).json({ error: "warehouse_id tam sayı olmalı" });
  if (!["draft", "ordered"].includes(status)) return res.status(400).json({ error: "status 'draft' veya 'ordered' olmalı" });
  if (expected_at !== null && !/^\d{4}-\d{2}-\d{2}$/.test(expected_at)) return res.status(400).json({ error: "expected_at YYYY-AA-GG olmalı" });
  if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: "En az bir kalem gerekli" });
  for (const it of items) {
    if (!Number.isInteger(it?.product_id) || !Number.isInteger(it?.quantity) || it.quantity <= 0 || typeof it.unit_cost !== "number" || it.unit_cost < 0)
      return res.status(400).json({ error: "Her kalemde product_id, quantity (pozitif) ve unit_cost (0+) olmalı" });
  }
  if (new Set(items.map((i) => i.product_id)).size !== items.length) return res.status(400).json({ error: "Aynı ürün birden fazla kalemde olamaz" });

  const code = `TED-${Date.now().toString().slice(-8)}`;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const po = await client.query(
      `INSERT INTO purchase_orders (po_code, supplier, warehouse_id, status, expected_at, note)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [code, supplier.trim(), warehouse_id, status, expected_at, note?.trim() || null],
    );
    const poId = po.rows[0].id;
    // Kalemler tek sorguda: dizileri unnest ile satırlara aç
    await client.query(
      `INSERT INTO purchase_order_items (po_id, product_id, quantity, unit_cost)
       SELECT $1, * FROM unnest($2::int[], $3::int[], $4::numeric[])`,
      [poId, items.map((i) => i.product_id), items.map((i) => i.quantity), items.map((i) => i.unit_cost)],
    );
    await client.query(
      `UPDATE purchase_orders
       SET total_amount = (SELECT SUM(quantity * unit_cost) FROM purchase_order_items WHERE po_id = $1)
       WHERE id = $1`,
      [poId],
    );
    await client.query("COMMIT");
    res.status(201).json(await findOne(pool, poId));
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23503") return res.status(400).json({ error: "Ürün veya depo bulunamadı" });
    throw err;
  } finally {
    client.release();
  }
}

const TRANSITIONS = { draft: ["ordered", "cancelled"], ordered: ["received", "cancelled"] };

// PATCH /api/purchase-orders/:id/status   Body: { status }
// "received": her kalem giriş deposuna eklenir + 'in' hareketi (tek transaction)
async function updateStatus(req, res) {
  const { status } = req.body ?? {};
  if (!["ordered", "received", "cancelled"].includes(status))
    return res.status(400).json({ error: "status 'ordered', 'received' veya 'cancelled' olmalı" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Aynı sipariş iki kez teslim alınıp stok iki kez eklenmesin: satırı kilitle
    const cur = await client.query("SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE", [req.params.id]);
    const po = cur.rows[0];
    if (!po) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Tedarik siparişi bulunamadı" });
    }
    if (!(TRANSITIONS[po.status] ?? []).includes(status)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: `'${po.status}' durumundaki sipariş '${status}' durumuna geçemez` });
    }

    if (status === "received") {
      const items = await client.query("SELECT product_id, quantity FROM purchase_order_items WHERE po_id = $1 ORDER BY product_id", [po.id]);
      for (const it of items.rows) {
        await changeStock(client, { productId: it.product_id, warehouseId: po.warehouse_id, delta: it.quantity });
      }
      await client.query(
        `INSERT INTO stock_movements (product_id, warehouse_id, movement_type, quantity, note)
         SELECT product_id, $2, 'in', quantity, $3 FROM purchase_order_items WHERE po_id = $1`,
        [po.id, po.warehouse_id, `${po.po_code} teslim alındı · ${po.supplier}`.slice(0, 255)],
      );
    }
    await client.query(
      `UPDATE purchase_orders SET status = $2::text, received_at = CASE WHEN $2::text = 'received' THEN now() ELSE received_at END WHERE id = $1`,
      [po.id, status],
    );
    await client.query("COMMIT");
    res.json(await findOne(pool, po.id));
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { list, create, updateStatus };
