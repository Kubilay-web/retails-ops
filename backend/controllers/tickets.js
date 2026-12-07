const pool = require("../db/db");
const { TriageSchema, triageTicket } = require("../services/triage");

// GET /api/tickets  (sınıflandırma + gösterilecek triyaj JSON'u ile)
// triage = operatörün düzenlediği hali varsa o, yoksa son geçerli LLM yanıtı
async function list(req, res) {
  const { rows } = await pool.query(
    `SELECT t.*, o.order_code,
            c.category, c.urgency, c.sentiment, c.suggested_action, c.needs_review, c.operator_note,
            COALESCE(c.final_json, r.parsed_json) AS triage,
            (c.final_json IS NOT NULL) AS edited
     FROM tickets t
     LEFT JOIN orders o ON o.id = t.order_id
     LEFT JOIN ticket_classifications c ON c.ticket_id = t.id
     LEFT JOIN LATERAL (
       SELECT parsed_json FROM prompt_runs
       WHERE ticket_id = t.id AND parsed_json IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 1
     ) r ON true
     ORDER BY t.created_at DESC`,
  );
  res.json(rows);
}

const CHANNELS = ["web", "email", "whatsapp", "phone", "webhook"];

// POST /api/tickets
// Body: { customer_email, body, subject?, order_id? }
async function create(req, res) {
  const { customer_email, body, order_id = null, channel = "web" } = req.body ?? {};
  if (typeof customer_email !== "string" || !customer_email.trim()) {
    return res.status(400).json({ error: "customer_email gerekli" });
  }
  if (typeof body !== "string" || body.trim().length < 10) {
    return res.status(400).json({ error: "Mesaj en az 10 karakter olmalı" });
  }
  if (order_id !== null && !Number.isInteger(order_id)) {
    return res.status(400).json({ error: "order_id tam sayı veya null olmalı" });
  }
  // Formda konu alanı yok: verilmediyse mesajın ilk 60 karakteri
  const text = body.trim().replace(/\s+/g, " ");
  const subject = (req.body.subject || (text.length > 60 ? text.slice(0, 57) + "..." : text)).slice(0, 200);

  try {
    const { rows } = await pool.query(
      `INSERT INTO tickets (order_id, customer_email, subject, body, channel)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [order_id, customer_email.trim(), subject, body.trim(), CHANNELS.includes(channel) ? channel : "web"],
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    // 23503 = foreign key ihlali: böyle bir sipariş yok
    if (err.code === "23503") return res.status(400).json({ error: `Sipariş bulunamadı (id: ${order_id})` });
    throw err;
  }
}

// GET /api/tickets/match-orders?text=...&email=...
// Mesajda sipariş kodu geçen veya e-postası eşleşen siparişler, puana göre
async function matchOrders(req, res) {
  const text = String(req.query.text ?? "");
  const email = String(req.query.email ?? "").trim();
  if (!text.trim() && !email) return res.json([]);

  const { rows } = await pool.query(
    `SELECT id, order_code, customer_email, status, total_amount, created_at,
            (CASE WHEN $1 ILIKE '%' || order_code || '%' THEN 70 ELSE 0 END
           + CASE WHEN customer_email = $2 THEN 20 ELSE 0 END) AS score
     FROM orders
     WHERE $1 ILIKE '%' || order_code || '%'
        OR customer_email = $2
     ORDER BY score DESC, created_at DESC
     LIMIT 5`,
    [text, email],
  );
  res.json(rows);
}

// Arayüz "urgent" diyor, tablo CHECK'i "critical" bekliyor
const toUrgency = (priority) => (priority === "urgent" ? "critical" : priority);

// POST /api/tickets/:id/triage
// Talep + sipariş bağlamı → LLM → doğrulama (gerekirse tekrar) → prompt_runs + ticket_classifications
async function triage(req, res) {
  const { status, body } = await triageTicket(Number(req.params.id));
  res.status(status).json(body);
}

// PATCH /api/tickets/:id/review
// Body: { decision: "approved" | "rejected", result?, note?, approved_by? }
// result gönderildiyse operatör LLM önerisini düzenlemiştir: aynı şemayla doğrulanır.
async function review(req, res) {
  const { decision, result = null, note = null, approved_by = "operatör" } = req.body ?? {};
  if (!["approved", "rejected"].includes(decision)) {
    return res.status(400).json({ error: "decision 'approved' veya 'rejected' olmalı" });
  }
  let edited = null;
  if (result !== null) {
    const check = TriageSchema.safeParse(result);
    if (!check.success) {
      return res.status(400).json({ error: "Düzenlenen JSON geçersiz", issues: check.error.issues });
    }
    edited = check.data;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const c = await client.query(
      `UPDATE ticket_classifications SET
         category = COALESCE($2, category),
         urgency = COALESCE($3, urgency),
         sentiment = COALESCE($4, sentiment),
         suggested_action = COALESCE($5, suggested_action),
         final_json = COALESCE($6, final_json),
         operator_note = $7,
         approved_by = $8,
         needs_review = false,
         updated_at = now()
       WHERE ticket_id = $1
       RETURNING *`,
      [req.params.id, edited?.category ?? null, edited ? toUrgency(edited.priority) : null,
       edited?.sentiment ?? null, edited?.suggested_action ?? null, edited, note, approved_by],
    );
    if (c.rowCount === 0) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Bu talep henüz triyaj edilmemiş" });
    }
    await client.query("UPDATE tickets SET status = $2 WHERE id = $1", [
      req.params.id,
      decision === "approved" ? "resolved" : "closed",
    ]);
    await client.query("COMMIT");
    res.json(c.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  CHANNELS,
  list,
  create,
  matchOrders,
  triage,
  review,
};
