const pool = require("../db/db");
const { changeStock } = require("../services/stock");

// GET /api/products  (her ürünün depo bazında stoğuyla)
async function list(req, res) {
  const { rows } = await pool.query(
    `SELECT p.*,
            COALESCE(
              json_agg(json_build_object('warehouse_id', ws.warehouse_id, 'qty', ws.qty) ORDER BY ws.warehouse_id)
                FILTER (WHERE ws.warehouse_id IS NOT NULL),
              '[]'
            ) AS stock_by_warehouse
     FROM products p
     LEFT JOIN warehouse_stock ws ON ws.product_id = p.id
     GROUP BY p.id
     ORDER BY p.id`,
  );
  res.json(rows);
}

// GET /api/products/:id
async function getById(req, res) {
  const { rows } = await pool.query("SELECT * FROM products WHERE id = $1", [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: "Ürün bulunamadı" });
  res.json(rows[0]);
}

// GET /api/products/:id/movements
// Ürünün stok hareket geçmişi, depo adıyla birlikte, en yeni en üstte.
async function movements(req, res) {
  const { rows } = await pool.query(
    `SELECT
         sm.*,
         w.name AS warehouse_name,
         tw.name AS to_warehouse_name
     FROM stock_movements sm
     LEFT JOIN warehouses w
         ON sm.warehouse_id = w.id
     LEFT JOIN warehouses tw
         ON sm.to_warehouse_id = tw.id
     WHERE sm.product_id = $1
     ORDER BY sm.created_at DESC`,
    [req.params.id],
  );
  res.json(rows);
}

// POST /api/products
// Body: { sku, name, category, unit_price, min_stock, initial_stock?: [{ warehouse_id, qty }] }
// Ürün + başlangıç stoğu + 'in' hareketleri tek transaction'da.
async function create(req, res) {
  const { sku, name, category, unit_price, min_stock = 10, initial_stock = [] } = req.body ?? {};
  if (typeof sku !== "string" || !/^[A-Z]{2,5}-\d{3,6}$/.test(sku.trim()))
    return res.status(400).json({ error: "SKU biçimi: ELK-1042 gibi (harf-rakam)" });
  if (typeof name !== "string" || name.trim().length < 2) return res.status(400).json({ error: "Ürün adı gerekli" });
  if (typeof category !== "string" || !category.trim()) return res.status(400).json({ error: "Kategori gerekli" });
  if (typeof unit_price !== "number" || !(unit_price >= 0)) return res.status(400).json({ error: "unit_price 0 veya pozitif sayı olmalı" });
  if (!Number.isInteger(min_stock) || min_stock < 0) return res.status(400).json({ error: "min_stock 0 veya pozitif tam sayı olmalı" });
  if (!Array.isArray(initial_stock) || initial_stock.some((s) => !Number.isInteger(s?.warehouse_id) || !Number.isInteger(s?.qty) || s.qty < 0))
    return res.status(400).json({ error: "initial_stock: [{ warehouse_id, qty }] olmalı" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const created = await client.query(
      `INSERT INTO products (sku, name, category, unit_price, stock_qty, min_stock)
       VALUES ($1, $2, $3, $4, 0, $5)
       RETURNING id`,
      [sku.trim(), name.trim(), category.trim(), unit_price, min_stock],
    );
    const productId = created.rows[0].id;

    for (const s of initial_stock.filter((s) => s.qty > 0)) {
      await changeStock(client, { productId, warehouseId: s.warehouse_id, delta: s.qty });
      await client.query(
        `INSERT INTO stock_movements (product_id, warehouse_id, movement_type, quantity, note)
         VALUES ($1, $2, 'in', $3, 'Açılış stoğu')`,
        [productId, s.warehouse_id, s.qty],
      );
    }

    const { rows } = await client.query("SELECT * FROM products WHERE id = $1", [productId]);
    await client.query("COMMIT");
    res.status(201).json(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    if (err.code === "23505") return res.status(409).json({ error: `Bu SKU zaten kayıtlı: ${sku}` }); // UNIQUE ihlali
    if (err.code === "23503") return res.status(404).json({ error: "Depo bulunamadı" });
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { list, getById, create, movements };
