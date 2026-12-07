const pool = require("../db/db");

// Rapor kayıt defteri: her raporun SQL'i tek yerde.
// Aynı SQL hem veriyi döndürür (GET /reports/:key), hem arayüzde gösterilir (…/sql),
// hem de EXPLAIN ANALYZE ile çalıştırılır (…/explain).
// Parametreler sadece $1, $2 ... ile gider (SQL injection yok); değerler aşağıda doğrulanır.
const REPORTS = {
  "stock-on-hand": {
    title: "Depo bazında eldeki stok",
    description: "Her ürünün her depodaki adedi ve stok değeri; toplam değerdeki payı window function ile.",
    params: [
      { name: "category", type: "text", default: null },
      { name: "warehouse_id", type: "int", default: null },
    ],
    sql: `
SELECT p.sku,
       p.name,
       p.category,
       w.name                         AS warehouse,
       ws.qty,
       p.unit_price,
       ws.qty * p.unit_price          AS stock_value,
       ROUND(100.0 * ws.qty * p.unit_price
             / NULLIF(SUM(ws.qty * p.unit_price) OVER (), 0), 2) AS value_share_pct
FROM warehouse_stock ws
JOIN products   p ON p.id = ws.product_id
JOIN warehouses w ON w.id = ws.warehouse_id
WHERE ($1::text IS NULL OR p.category = $1)
  AND ($2::int  IS NULL OR ws.warehouse_id = $2)
ORDER BY stock_value DESC`,
  },

  "critical-stock": {
    title: "Kritik stok",
    description: "Toplam stoğu minimum seviyenin altındaki ürünler, eksik miktara göre; depo dağılımı ve önerilen sipariş adedi.",
    params: [],
    sql: `
SELECT p.sku,
       p.name,
       p.category,
       p.stock_qty,
       p.min_stock,
       p.min_stock - p.stock_qty      AS eksik,
       p.min_stock * 2 - p.stock_qty  AS suggested_order,
       (SELECT json_object_agg(w.name, ws.qty ORDER BY w.id)
        FROM warehouse_stock ws JOIN warehouses w ON w.id = ws.warehouse_id
        WHERE ws.product_id = p.id)   AS by_warehouse
FROM products p
WHERE p.stock_qty < p.min_stock
ORDER BY eksik DESC`,
  },

  "category-performance": {
    title: "Kategori performansı",
    description: "Seçilen dönem ile bir önceki eşit dönemin cirosu; pay ve sıralama window function, dönemler FILTER ile.",
    params: [{ name: "days", type: "int", default: 30, min: 1, max: 365 }],
    sql: `
WITH bounds AS (
  SELECT now() - make_interval(days => $1)     AS cur_start,
         now() - make_interval(days => 2 * $1) AS prev_start
),
sales AS (
  SELECT p.category,
         o.created_at >= b.cur_start AS is_current,
         oi.quantity,
         oi.quantity * oi.unit_price AS revenue
  FROM order_items oi
  JOIN orders   o ON o.id = oi.order_id
  JOIN products p ON p.id = oi.product_id
  CROSS JOIN bounds b
  WHERE o.status NOT IN ('cancelled', 'returned')
    AND o.created_at >= b.prev_start
),
agg AS (
  SELECT category,
         COALESCE(SUM(revenue)  FILTER (WHERE is_current), 0)     AS revenue,
         COALESCE(SUM(quantity) FILTER (WHERE is_current), 0)     AS units,
         COALESCE(SUM(revenue)  FILTER (WHERE NOT is_current), 0) AS prev_revenue
  FROM sales
  GROUP BY category
)
SELECT category,
       revenue,
       units,
       prev_revenue,
       ROUND(100.0 * revenue / NULLIF(SUM(revenue) OVER (), 0), 1)        AS share_pct,
       ROUND(100.0 * (revenue - prev_revenue) / NULLIF(prev_revenue, 0), 1) AS change_pct,
       RANK() OVER (ORDER BY revenue DESC)                                AS rank
FROM agg
ORDER BY rank`,
  },

  turnover: {
    title: "Stok devir hızı",
    description:
      "Dönem satış adedi / ortalama stok. Dönem başı stok, bugünkü stoktan dönem içi net hareketler çıkarılarak geriye doğru hesaplanır.",
    params: [{ name: "days", type: "int", default: 30, min: 7, max: 365 }],
    sql: `
WITH period AS (
  SELECT now() - make_interval(days => $1) AS start_at
),
moves AS (               -- dönem içi net stok değişimi (transfer toplamı değiştirmez)
  SELECT m.product_id,
         SUM(CASE m.movement_type WHEN 'in' THEN m.quantity
                                  WHEN 'out' THEN -m.quantity
                                  ELSE 0 END) AS net
  FROM stock_movements m, period
  WHERE m.created_at >= period.start_at
  GROUP BY m.product_id
),
sold AS (                -- dönem içi satış (iptal/iade hariç)
  SELECT oi.product_id, SUM(oi.quantity) AS units_sold
  FROM order_items oi
  JOIN orders o ON o.id = oi.order_id, period
  WHERE o.created_at >= period.start_at
    AND o.status NOT IN ('cancelled', 'returned')
  GROUP BY oi.product_id
),
calc AS (
  SELECT p.sku, p.name, p.category,
         p.stock_qty                                     AS end_stock,
         p.stock_qty - COALESCE(mv.net, 0)               AS start_stock,
         (2 * p.stock_qty - COALESCE(mv.net, 0)) / 2.0   AS avg_stock,
         COALESCE(s.units_sold, 0)                       AS units_sold
  FROM products p
  LEFT JOIN moves mv ON mv.product_id = p.id
  LEFT JOIN sold  s  ON s.product_id  = p.id
)
SELECT sku, name, category, start_stock, end_stock,
       ROUND(avg_stock, 1)                                       AS avg_stock,
       units_sold,
       ROUND(units_sold / NULLIF(avg_stock, 0), 2)               AS turnover,
       ROUND(end_stock / NULLIF(units_sold / $1::numeric, 0))    AS days_of_supply,
       CASE WHEN units_sold = 0                      THEN 'Satış yok'
            WHEN units_sold / NULLIF(avg_stock, 0) < 0.5 THEN 'Yavaş'
            WHEN units_sold / NULLIF(avg_stock, 0) < 1.5 THEN 'Normal'
            ELSE 'Hızlı' END                                     AS speed
FROM calc
ORDER BY turnover ASC NULLS FIRST`,
  },

  "weekly-sales": {
    title: "Haftalık satış ve düşüş uyarısı",
    description:
      "Kategori bazında haftalık ciro; boş haftalar generate_series ile 0. Önceki hafta LAG, 3 haftalık hareketli ortalama window frame ile. Ortalamanın %30 altı = uyarı.",
    params: [{ name: "weeks", type: "int", default: 8, min: 4, max: 52 }],
    sql: `
WITH weeks AS (
  SELECT generate_series(date_trunc('week', now()) - make_interval(weeks => $1 - 1),
                         date_trunc('week', now()),
                         interval '1 week') AS week
),
categories AS (SELECT DISTINCT category FROM products),
weekly AS (
  SELECT date_trunc('week', o.created_at) AS week, p.category,
         SUM(oi.quantity * oi.unit_price)  AS revenue
  FROM order_items oi
  JOIN orders   o ON o.id = oi.order_id
  JOIN products p ON p.id = oi.product_id
  WHERE o.status NOT IN ('cancelled', 'returned')
    AND o.created_at >= date_trunc('week', now()) - make_interval(weeks => $1 - 1)
  GROUP BY 1, 2
),
filled AS (
  SELECT w.week, c.category, COALESCE(wk.revenue, 0) AS revenue
  FROM weeks w
  CROSS JOIN categories c
  LEFT JOIN weekly wk ON wk.week = w.week AND wk.category = c.category
),
windowed AS (
  SELECT week, category, revenue,
         LAG(revenue) OVER (PARTITION BY category ORDER BY week) AS prev_revenue,
         AVG(revenue) OVER (PARTITION BY category ORDER BY week
                            ROWS BETWEEN 3 PRECEDING AND 1 PRECEDING) AS avg_prev_3w
  FROM filled
)
SELECT week::date AS week, category, revenue, prev_revenue,
       ROUND(100.0 * (revenue - prev_revenue) / NULLIF(prev_revenue, 0), 1) AS change_pct,
       ROUND(avg_prev_3w, 2)                                              AS avg_prev_3w,
       (avg_prev_3w > 0 AND revenue < avg_prev_3w * 0.7)                  AS drop_alert
FROM windowed
ORDER BY week DESC, category`,
  },

  "triage-quality": {
    title: "LLM triyaj kalitesi",
    description:
      "Prompt sürümü + model + kategori bazında: kaç çalıştırma, ne kadar tekrar deneme/hata, kaç talep operatörce düzenlendi, gecikme (ortalama ve p95) ve token.",
    params: [],
    sql: `
SELECT r.prompt_version,
       r.model_name,
       COALESCE(c.category, '(sınıflanamadı)')                          AS category,
       COUNT(*)                                                         AS runs,
       COUNT(*) FILTER (WHERE r.validation_status = 'valid')            AS valid,
       COUNT(*) FILTER (WHERE r.validation_status = 'retried_valid')    AS retried_valid,
       COUNT(*) FILTER (WHERE r.validation_status = 'failed')           AS failed,
       ROUND(100.0 * COUNT(*) FILTER (WHERE r.validation_status <> 'valid') / COUNT(*), 1) AS retry_or_fail_pct,
       COUNT(DISTINCT c.ticket_id) FILTER (WHERE c.final_json IS NOT NULL) AS operator_edited,
       COUNT(DISTINCT c.ticket_id) FILTER (WHERE c.needs_review)        AS pending_review,
       ROUND(AVG(r.latency_ms))                                         AS avg_latency_ms,
       ROUND(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY r.latency_ms)) AS p95_latency_ms,
       ROUND(AVG(r.prompt_tokens + r.completion_tokens))                AS avg_tokens
FROM prompt_runs r
LEFT JOIN ticket_classifications c ON c.ticket_id = r.ticket_id
GROUP BY r.prompt_version, r.model_name, COALESCE(c.category, '(sınıflanamadı)')
ORDER BY r.prompt_version, r.model_name, runs DESC`,
  },
};

// Sorgu parametrelerini doğrula ve $1, $2 ... sırasına koy
function readParams(report, query) {
  return report.params.map((p) => {
    const raw = query[p.name];
    if (raw === undefined || raw === "") return p.default;
    if (p.type === "int") {
      const n = Number(raw);
      if (!Number.isInteger(n)) throw Object.assign(new Error(`${p.name} tam sayı olmalı`), { status: 400 });
      if (p.min !== undefined && n < p.min) throw Object.assign(new Error(`${p.name} en az ${p.min}`), { status: 400 });
      if (p.max !== undefined && n > p.max) throw Object.assign(new Error(`${p.name} en fazla ${p.max}`), { status: 400 });
      return n;
    }
    return String(raw).slice(0, 100);
  });
}

function getReport(req, res) {
  const report = REPORTS[req.params.key];
  if (!report) res.status(404).json({ error: `Rapor bulunamadı: ${req.params.key}`, available: Object.keys(REPORTS) });
  return report;
}

// GET /api/reports  → rapor listesi (arayüzdeki seçim için)
function index(req, res) {
  res.json(Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, description: r.description, params: r.params })));
}

// GET /api/reports/:key?param=...
async function run(req, res) {
  const report = getReport(req, res);
  if (!report) return;
  const { rows } = await pool.query(report.sql, readParams(report, req.query));
  res.json(rows);
}

// GET /api/reports/:key/sql
function sql(req, res) {
  const report = getReport(req, res);
  if (!report) return;
  res.json({ key: req.params.key, title: report.title, description: report.description, params: report.params, sql: report.sql.trim() });
}

// GET /api/reports/:key/explain?param=...
// EXPLAIN ANALYZE sorguyu gerçekten çalıştırır; READ ONLY transaction + ROLLBACK ile hiçbir şey değişemez.
async function explain(req, res) {
  const report = getReport(req, res);
  if (!report) return;
  const params = readParams(report, req.query);
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const { rows } = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${report.sql}`, params);
    res.json({ key: req.params.key, plan: rows.map((r) => r["QUERY PLAN"]).join("\n") });
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
}

// GET /api/reports/triage-summary  → panel için tek nesne
async function triageSummary(req, res) {
  const { rows } = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM tickets)::int                                                    AS total_tickets,
      (SELECT COUNT(*) FROM tickets t
        WHERE NOT EXISTS (SELECT 1 FROM ticket_classifications c WHERE c.ticket_id = t.id))::int AS untriaged,
      (SELECT COUNT(*) FROM ticket_classifications WHERE needs_review)::int                  AS pending_review,
      (SELECT COALESCE(json_object_agg(category, n), '{}')
         FROM (SELECT category, COUNT(*) n FROM ticket_classifications GROUP BY category) x) AS by_category,
      (SELECT COALESCE(json_object_agg(urgency, n), '{}')
         FROM (SELECT urgency, COUNT(*) n FROM ticket_classifications GROUP BY urgency) x)   AS by_urgency,
      (SELECT COUNT(*) FROM prompt_runs)::int                                                AS runs,
      (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE validation_status <> 'failed') / NULLIF(COUNT(*), 0), 1)
         FROM prompt_runs)                                                                   AS success_pct,
      (SELECT ROUND(AVG(latency_ms)) FROM prompt_runs WHERE latency_ms IS NOT NULL)          AS avg_latency_ms
  `);
  res.json(rows[0]);
}

module.exports = { REPORTS, index, run, sql, explain, triageSummary };
