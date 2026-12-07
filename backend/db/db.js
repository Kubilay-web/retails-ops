const { Pool, types } = require("pg");

// DATE kolonları (OID 1082) JS Date'e çevrilmesin: saat dilimi kaymasıyla bir gün geri görünür.
// "2026-12-03" olarak düz metin gelir.
types.setTypeParser(1082, (value) => value);

// Render PostgreSQL: tüm bağlantı bilgisi tek URL'de (DATABASE).
// Render dışından (lokal) bağlanırken SSL zorunlu.
const pool = new Pool({
  connectionString: process.env.DATABASE,
  // Render iç ağ URL'sinde (aynı bölge) SSL gerekmez: DATABASE_SSL=false ile kapatılabilir
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
  max: Number(process.env.DATABASE_POOL_MAX) || 10,
  // Varsayılan 10 sn'de boşta bağlantı kapanır; yeni SSL el sıkışması ~1 sn sürer. Bağlantıları sıcak tut.
  idleTimeoutMillis: 60_000,
  keepAlive: true,
  connectionTimeoutMillis: 10_000,
  // "Bugün", "bu hafta" gibi hesaplar (date_trunc, current_date) Türkiye saatine göre yapılsın
  options: "-c timezone=Europe/Istanbul",
});

pool.on("connect", () => {
  console.log("Connected to PostgreSQL!!!!");
});

pool.on("error", (err) => {
  console.error("PostgreSQL pool hatası:", err.message);
});

module.exports = pool;
