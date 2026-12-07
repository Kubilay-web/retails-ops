// Triyajı yapılmamış talepleri sırayla LLM'e gönderir: npm run triage:pending
// Ücretsiz katman hız sınırına takılmamak için istekler arasında bekler.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const pool = require("../db/db");
const { triageTicket, llm } = require("../services/triage");

const WAIT_MS = Number(process.env.TRIAGE_WAIT_MS) || 4000;

(async () => {
  const { rows } = await pool.query(
    `SELECT t.id FROM tickets t
     WHERE NOT EXISTS (SELECT 1 FROM ticket_classifications c WHERE c.ticket_id = t.id)
     ORDER BY t.created_at`,
  );
  console.log(`${rows.length} talep triyaj edilecek (${llm.name} / ${llm.model})`);
  for (const [i, { id }] of rows.entries()) {
    const r = await triageTicket(id);
    const info = r.status === 200 ? `${r.body.result.category} / ${r.body.result.priority} · ${r.body.run.validation_status} · ${r.body.run.latency_ms} ms` : `HATA ${r.status}: ${r.body.error}`;
    console.log(`TRJ-${id}: ${info}`);
    if (r.status === 503) break;
    if (i < rows.length - 1) await new Promise((res) => setTimeout(res, WAIT_MS));
  }
  await pool.end();
})();
