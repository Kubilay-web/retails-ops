const { Router } = require("express");
const warehouses = require("../controllers/warehouses");
const products = require("../controllers/products");
const stockMovements = require("../controllers/stockMovements");
const orders = require("../controllers/orders");
const tickets = require("../controllers/tickets");
const dashboard = require("../controllers/dashboard");
const reports = require("../controllers/reports");
const webhooks = require("../controllers/webhooks");
const promptRuns = require("../controllers/promptRuns");
const purchaseOrders = require("../controllers/purchaseOrders");

const router = Router();

// Panel
router.get("/dashboard/summary", dashboard.summary);
router.get("/dashboard/sales-trend", dashboard.salesTrend);

// Ürünler & stok
router.get("/warehouses", warehouses.list);
router.get("/products", products.list);
router.get("/products/:id", products.getById);
router.post("/products", products.create);
router.get("/products/:id/movements", products.movements);
router.get("/stock-movements", stockMovements.list);
router.post("/stock-movements", stockMovements.create);

// Siparişler
router.get("/orders", orders.list);
router.get("/orders/:id", orders.getById);
router.post("/orders", orders.create);
router.patch("/orders/:id/status", orders.updateStatus);

// Tedarik siparişleri
router.get("/purchase-orders", purchaseOrders.list);
router.post("/purchase-orders", purchaseOrders.create);
router.patch("/purchase-orders/:id/status", purchaseOrders.updateStatus);

// Destek & triyaj
router.get("/tickets", tickets.list);
router.post("/tickets", tickets.create);
router.get("/tickets/match-orders", tickets.matchOrders);
router.post("/tickets/:id/triage", tickets.triage);
router.patch("/tickets/:id/review", tickets.review);
router.get("/prompt-runs", promptRuns.list); // LLM denetim kaydı

// Raporlar
router.get("/reports", reports.index);
router.get("/reports/triage-summary", reports.triageSummary); // :key'den önce olmalı
router.get("/reports/:key", reports.run);
router.get("/reports/:key/sql", reports.sql);
router.get("/reports/:key/explain", reports.explain);

// Dış otomasyon (n8n / Power Automate)
router.post("/webhooks/tickets", webhooks.incomingTicket);
router.get("/webhooks/events", webhooks.events);

module.exports = router;
