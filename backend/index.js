require("dotenv").config({ quiet: true });

const express = require("express");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const morgan = require("morgan");
const compression = require("compression");
const pool = require("./db/db");
const apiRoutes = require("./routes");
const { securityHeaders, apiLimiter, writeLimiter, llmLimiter, webhookLimiter, csrfUnlessExempt } = require("./middleware/security");

const app = express();

// Render gibi bir proxy arkasında gerçek istemci IP'si (rate limit için) X-Forwarded-For'dan okunur
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);

// Request log: geliştirmede kısa renkli satırlar, production'da Apache formatı
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use(securityHeaders);
app.use(compression()); // JSON yanıtları gzip (ör. /orders ~58 KB → ~6 KB)
app.use(
  cors({
    origin: process.env.FRONTEND_URL,
    credentials: true, // CSRF çerezi için
    allowedHeaders: ["Content-Type", "X-CSRF-Token", "X-Webhook-Secret"],
  }),
);

app.use(express.json({ limit: "100kb" })); // büyük gövdeyle bellek şişirmeyi engelle
app.use(cookieParser());

// Sağlık kontrolü: API ve veritabanı ayakta mı? (limit ve CSRF dışı)
app.get("/api/health", async (req, res) => {
  const { rows } = await pool.query("SELECT current_database() AS db, NOW() AS time");
  res.json({ ok: true, ...rows[0] });
});

// İstek sınırları
app.use("/api", apiLimiter, writeLimiter);
app.use("/api/tickets/:id/triage", llmLimiter);
app.use("/api/webhooks/tickets", webhookLimiter);

// CSRF koruması (GET/HEAD/OPTIONS serbest; POST/PATCH/DELETE token ister)
app.use("/api", csrfUnlessExempt);
app.get("/api/csrf-token", (req, res) => res.json({ csrfToken: req.csrfToken() }));

app.use("/api", apiRoutes);

// Tanımsız endpoint
app.use((req, res) => {
  res.status(404).json({ error: "Endpoint bulunamadı", endpoint: `${req.method} ${req.originalUrl}` });
});

// Hata yakalayıcı (Express 5 async hataları da buraya düşürür)
app.use((err, req, res, next) => {
  if (err.code === "EBADCSRFTOKEN") return res.status(403).json({ error: "Geçersiz veya eksik CSRF token", code: "EBADCSRFTOKEN" });
  if (err.type === "entity.too.large") return res.status(413).json({ error: "İstek gövdesi çok büyük" });
  if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Geçersiz JSON" });
  const status = err.status || 500;
  if (status >= 500) console.error(err); // 4xx kullanıcı hatası, log kirletmesin
  res.status(status).json({ error: status >= 500 ? "Sunucu hatası" : err.message });
});

const PORT = process.env.PORT || 3001;

app.listen(PORT, () => {
  console.log(`Running on ${PORT}`);
});
