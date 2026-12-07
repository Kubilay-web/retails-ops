// Güvenlik katmanı: helmet (HTTP başlıkları), rate limit (istek sınırı), csurf (CSRF koruması)
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const csurf = require("csurf");

const isProd = process.env.NODE_ENV === "production";

// API yalnızca JSON döndürür: hiçbir kaynak yüklenmesin, sayfa iframe'e gömülemesin
const securityHeaders = helmet({
  contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
  crossOriginResourcePolicy: { policy: "same-site" },
});

const limitHandler = (message) => (req, res) => res.status(429).json({ error: message });

// Genel sınır: IP başına 15 dakikada 600 istek
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 600,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: limitHandler("Çok fazla istek. Lütfen biraz sonra tekrar deneyin."),
});

// Yazma işlemleri (POST/PATCH/DELETE): dakikada 60
const writeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  skip: (req) => ["GET", "HEAD", "OPTIONS"].includes(req.method),
  handler: limitHandler("Çok fazla kayıt isteği. Bir dakika sonra tekrar deneyin."),
});

// LLM çağrısı ücretli ve yavaş: dakikada 10 triyaj
const llmLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: limitHandler("LLM analiz sınırına ulaşıldı (dakikada 10). Biraz bekleyin."),
});

// Dışarıdan gelen webhook (n8n vb.): dakikada 30
const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: limitHandler("Webhook istek sınırı aşıldı."),
});

// CSRF: gizli anahtar httpOnly çerezde, token her yazma isteğinde X-CSRF-Token başlığında gelir.
// Frontend ile backend farklı alan adlarındaysa (prod) çerez SameSite=None + Secure olmalı.
const csrfProtection = csurf({
  cookie: { key: "_csrf", httpOnly: true, sameSite: isProd ? "none" : "lax", secure: isProd },
});

// Webhook makineden makineye çağrılır (tarayıcı çerezi yok): X-Webhook-Secret ile korunur, CSRF'ten muaf
const CSRF_EXEMPT = new Set(["/webhooks/tickets"]);
const csrfUnlessExempt = (req, res, next) => (CSRF_EXEMPT.has(req.path) ? next() : csrfProtection(req, res, next));

module.exports = { securityHeaders, apiLimiter, writeLimiter, llmLimiter, webhookLimiter, csrfUnlessExempt };
