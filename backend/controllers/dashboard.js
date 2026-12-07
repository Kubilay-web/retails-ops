const pool = require("../db/db");

// Ciroya iptal ve iade edilen siparişler girmez
const VALID = "status NOT IN ('cancelled', 'returned')";

// GET /api/dashboard/summary  → KPI'lar tek sorguda (her biri skaler alt sorgu)
async function summary(req, res) {
  const { rows } = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM products)::int                                          AS product_count,
      (SELECT COUNT(*) FROM products WHERE stock_qty < min_stock)::int              AS critical_count,
      (SELECT COALESCE(SUM(stock_qty * unit_price), 0) FROM products)               AS stock_value,
      (SELECT COALESCE(SUM(total_amount), 0) FROM orders
        WHERE ${VALID} AND created_at >= date_trunc('day', now()))                  AS revenue_today,
      (SELECT COALESCE(SUM(total_amount), 0) FROM orders
        WHERE ${VALID} AND created_at >= now() - interval '7 days')                 AS revenue_7d,
      (SELECT COALESCE(SUM(total_amount), 0) FROM orders
        WHERE ${VALID} AND created_at >= now() - interval '14 days'
                       AND created_at <  now() - interval '7 days')                 AS revenue_prev_7d,
      (SELECT COUNT(*) FROM orders WHERE created_at >= now() - interval '7 days')::int AS orders_7d,
      (SELECT COUNT(*) FROM orders WHERE status IN ('pending', 'confirmed'))::int   AS open_orders,
      (SELECT COALESCE(ROUND(AVG(total_amount), 2), 0) FROM orders
        WHERE ${VALID} AND created_at >= now() - interval '30 days')                AS avg_order_value_30d,
      (SELECT COUNT(*) FROM ticket_classifications WHERE needs_review)::int         AS pending_review,
      (SELECT COUNT(*) FROM tickets t WHERE NOT EXISTS
         (SELECT 1 FROM ticket_classifications c WHERE c.ticket_id = t.id))::int     AS untriaged
  `);
  res.json(rows[0]);
}

// GET /api/dashboard/sales-trend?days=30
// Satış olmayan günler de 0 olarak gelir (generate_series + LEFT JOIN); 7 günlük hareketli ortalama window ile.
async function salesTrend(req, res) {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 7), 180);
  const { rows } = await pool.query(
    `WITH daily AS (
       SELECT d::date AS day,
              COALESCE(SUM(o.total_amount), 0) AS revenue,
              COUNT(o.id)::int                 AS orders
       FROM generate_series(current_date - ($1::int - 1), current_date, interval '1 day') AS d
       LEFT JOIN orders o
              ON o.created_at >= d AND o.created_at < d + interval '1 day'
             AND o.${VALID}
       GROUP BY d
     )
     SELECT day, revenue, orders,
            ROUND(AVG(revenue) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW), 2) AS moving_avg_7d
     FROM daily
     ORDER BY day`,
    [days],
  );
  res.json(rows);
}

module.exports = { summary, salesTrend };
