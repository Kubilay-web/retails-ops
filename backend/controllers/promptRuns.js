const pool = require("../db/db");

// GET /api/prompt-runs?status=failed&ticket_id=2&limit=50
// LLM denetim (audit) görünümü: her çağrının ham yanıtı, doğrulama sonucu, gecikme ve token'ları
async function list(req, res) {
  const status = ["valid", "retried_valid", "failed"].includes(req.query.status) ? req.query.status : null;
  const ticketId = Number.isInteger(Number(req.query.ticket_id)) && req.query.ticket_id ? Number(req.query.ticket_id) : null;
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const { rows } = await pool.query(
    `SELECT r.*, t.subject, t.customer_email
     FROM prompt_runs r
     LEFT JOIN tickets t ON t.id = r.ticket_id
     WHERE ($1::text IS NULL OR r.validation_status = $1)
       AND ($2::int  IS NULL OR r.ticket_id = $2)
     ORDER BY r.created_at DESC
     LIMIT $3`,
    [status, ticketId, limit],
  );
  res.json(rows);
}

module.exports = { list };
