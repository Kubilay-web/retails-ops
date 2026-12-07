// Henüz SQL'i yazılmamış endpoint'ler için ortak cevap.
// `todo` alanı, o endpoint'te yazacağımız sorgunun ne yapması gerektiğini anlatır.
const notImplemented = (todo) => (req, res) => {
  res.status(501).json({ error: "Henüz yazılmadı", endpoint: `${req.method} ${req.originalUrl}`, todo });
};

module.exports = { notImplemented };
