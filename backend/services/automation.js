// Dış otomasyon (n8n / Power Automate / Zapier) bildirimleri.
// AUTOMATION_WEBHOOK_URL tanımlıysa JSON POST edilir; her deneme webhook_events tablosuna yazılır.
const pool = require("../db/db");

async function log(e) {
  await pool.query(
    `INSERT INTO webhook_events (direction, event_type, target_url, payload, status, status_code, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [e.direction, e.event_type, e.target_url ?? null, e.payload, e.status, e.status_code ?? null, e.error ?? null],
  );
}

async function emit(eventType, data) {
  const url = process.env.AUTOMATION_WEBHOOK_URL;
  const payload = { event: eventType, sent_at: new Date().toISOString(), data };
  if (!url) return log({ direction: "out", event_type: eventType, payload, status: "skipped", error: "AUTOMATION_WEBHOOK_URL tanımlı değil" });

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": process.env.WEBHOOK_SECRET ?? "" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000), // dış servis yavaşsa API'yi bekletme
    });
    await log({ direction: "out", event_type: eventType, target_url: url, payload, status: res.ok ? "delivered" : "failed", status_code: res.status });
  } catch (err) {
    await log({ direction: "out", event_type: eventType, target_url: url, payload, status: "failed", error: err.message });
  }
}

// Stok değişiminden sonra: minimum seviyenin ALTINA YENİ düşen ürünler için bildirim.
// Zaten kritik olan ürün her satışta tekrar bildirilmez (spam olmasın).
// changes: [{ product: {id, sku, name, stock_qty, min_stock}, delta }]
function notifyCriticalCrossings(changes, context) {
  const crossed = changes.filter(({ product, delta }) => {
    const before = product.stock_qty - delta;
    return product.stock_qty < product.min_stock && before >= product.min_stock;
  });
  // Yanıtı bekletmemek için arka planda; hata olursa sadece loglanır
  for (const { product } of crossed) {
    emit("stock.critical", {
      product_id: product.id,
      sku: product.sku,
      name: product.name,
      stock_qty: product.stock_qty,
      min_stock: product.min_stock,
      shortage: product.min_stock - product.stock_qty,
      context,
    }).catch((err) => console.error("webhook log hatası:", err.message));
  }
}

module.exports = { emit, log, notifyCriticalCrossings };
