// seed.sql dosyasını veritabanında çalıştırır: npm run db:seed
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const pool = require("./db");

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, "seed.sql"), "utf8");
  try {
    await pool.query(sql);
    console.log("Seed tamamlandı.");
  } catch (err) {
    console.error("Seed hatası:", err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
