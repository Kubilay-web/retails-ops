// Tabloları ve index'leri oluşturur: npm run db:init
// schema.sql tekrar çalıştırılabilir; mevcut veriyi silmez.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const pool = require("./db");

(async () => {
  const sql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  try {
    await pool.query(sql);
    console.log("Şema hazır.");
  } catch (err) {
    console.error("Şema oluşturulamadı:", err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
