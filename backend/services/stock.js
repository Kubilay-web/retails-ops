// Stok değişikliklerinin tek giriş noktası. Hepsi çağıranın transaction'ı (client) içinde çalışır.
// Kural: warehouse_stock (depo bazında) ve products.stock_qty (toplam) birlikte güncellenir.

// Depodaki stoğu delta kadar değiştir. Yetersizse null döner (hiçbir şey değişmez).
// updateTotal=false: transferde toplam değişmez, sadece depolar arası yer değiştirir.
async function changeStock(client, { productId, warehouseId, delta, updateTotal = true }) {
  if (delta > 0) {
    await client.query(
      `INSERT INTO warehouse_stock (product_id, warehouse_id, qty) VALUES ($1, $2, $3)
       ON CONFLICT (product_id, warehouse_id) DO UPDATE SET qty = warehouse_stock.qty + EXCLUDED.qty`,
      [productId, warehouseId, delta],
    );
  } else {
    // Koşullu UPDATE: stok eksiye düşecekse 0 satır güncellenir. Satır kilidi aynı anda gelen isteği bekletir.
    const r = await client.query(
      `UPDATE warehouse_stock SET qty = qty + $3
       WHERE product_id = $1 AND warehouse_id = $2 AND qty + $3 >= 0`,
      [productId, warehouseId, delta],
    );
    if (r.rowCount === 0) return null;
  }
  const p = await client.query(
    `UPDATE products SET stock_qty = stock_qty + $2 WHERE id = $1
     RETURNING id, sku, name, stock_qty, min_stock, unit_price`,
    [productId, updateTotal ? delta : 0],
  );
  return p.rows[0] ?? null;
}

// Sipariş için stoğu yeten depoyu seç (en çok stoğu olan). Satırı kilitler.
async function pickWarehouse(client, productId, qty) {
  const { rows } = await client.query(
    `SELECT warehouse_id FROM warehouse_stock
     WHERE product_id = $1 AND qty >= $2
     ORDER BY qty DESC, warehouse_id
     LIMIT 1
     FOR UPDATE`,
    [productId, qty],
  );
  return rows[0]?.warehouse_id ?? null;
}

// Hata mesajı için: ürün var mı, depolarda ne kadar var?
async function stockInfo(db, productId) {
  const { rows } = await db.query(
    `SELECT p.name, p.stock_qty,
            COALESCE(json_object_agg(w.name, ws.qty) FILTER (WHERE w.id IS NOT NULL), '{}') AS by_warehouse
     FROM products p
     LEFT JOIN warehouse_stock ws ON ws.product_id = p.id
     LEFT JOIN warehouses w ON w.id = ws.warehouse_id
     WHERE p.id = $1
     GROUP BY p.id`,
    [productId],
  );
  return rows[0] ?? null;
}

module.exports = { changeStock, pickWarehouse, stockInfo };
