const crypto = require("crypto");
const { z } = require("zod");
const pool = require("../db/db");
const { log } = require("../services/automation");
const { triageTicket } = require("../services/triage");

// n8n / Power Automate'in göndereceği JSON
const IncomingTicket = z.object({
  customer_email: z.string().trim().email(),
  body: z.string().trim().min(10),
  subject: z.string().trim().max(200).optional(),
  order_code: z.string().trim().max(40).optional(),
  channel: z.enum(["web", "email", "whatsapp", "phone", "webhook"]).default("webhook"),
  auto_triage: z.boolean().default(false), // true: talep hemen LLM'e gönderilir, sonuç yanıtta döner
});

// Paylaşılan gizli anahtar: zamanlama saldırısına karşı sabit sürede karşılaştır
function secretOk(given) {
  const expected = process.env.WEBHOOK_SECRET;
  if (!expected || typeof given !== "string") return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// POST /api/webhooks/tickets
// Header: X-Webhook-Secret: <WEBHOOK_SECRET>
async function incomingTicket(req, res) {
  if (!process.env.WEBHOOK_SECRET) return res.status(503).json({ error: "WEBHOOK_SECRET tanımlı değil (backend/.env)" });

  // Gelen her istek kaydedilir; gizli anahtar loglanmaz
  const reject = async (status, error, extra = {}) => {
    await log({ direction: "in", event_type: "ticket.incoming", payload: req.body ?? {}, status: "rejected", status_code: status, error });
    return res.status(status).json({ error, ...extra });
  };

  if (!secretOk(req.get("x-webhook-secret"))) return reject(401, "Geçersiz webhook anahtarı");
  const parsed = IncomingTicket.safeParse(req.body ?? {});
  if (!parsed.success) {
    return reject(400, "Geçersiz gövde", { issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  }
  const data = parsed.data;

  // Sipariş: order_code verildiyse onu, verilmediyse metinde geçen ilk SIP-… kodunu ara
  const code = data.order_code ?? data.body.match(/SIP-\d+/i)?.[0]?.toUpperCase() ?? null;
  let orderId = null;
  if (code) {
    const o = await pool.query("SELECT id FROM orders WHERE order_code = $1", [code]);
    orderId = o.rows[0]?.id ?? null;
  }

  const text = data.body.replace(/\s+/g, " ");
  const subject = data.subject || (text.length > 60 ? text.slice(0, 57) + "..." : text);
  const { rows } = await pool.query(
    `INSERT INTO tickets (order_id, customer_email, subject, body, channel)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING *`,
    [orderId, data.customer_email, subject, data.body, data.channel],
  );
  const ticket = rows[0];
  await log({ direction: "in", event_type: "ticket.incoming", payload: req.body, status: "accepted", status_code: 201 });

  let triage = null;
  if (data.auto_triage) {
    const t = await triageTicket(ticket.id);
    triage = t.status === 200 ? t.body : { error: t.body.error, status: t.status }; // triyaj başarısız olsa da talep kaydedildi
  }
  res.status(201).json({ ticket, order_matched: orderId !== null, triage });
}

// GET /api/webhooks/events?direction=out&limit=50  → otomasyon denetim kaydı
async function events(req, res) {
  const direction = ["in", "out"].includes(req.query.direction) ? req.query.direction : null;
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await pool.query(
    `SELECT * FROM webhook_events
     WHERE ($1::text IS NULL OR direction = $1)
     ORDER BY created_at DESC
     LIMIT $2`,
    [direction, limit],
  );
  res.json(rows);
}

module.exports = { incomingTicket, events };
