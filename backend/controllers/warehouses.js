const pool = require("../db/db");

// GET /api/warehouses
async function list(req, res) {
  const { rows } = await pool.query("SELECT * FROM warehouses ORDER BY id");
  res.json(rows);
}

module.exports = { list };
