// Koneksi ke Neon (PostgreSQL). Pool dipakai ulang antar-request selama fungsi masih "hangat".
const { Pool } = require('pg');

function pool() {
  if (!globalThis.__bioskopPool) {
    const url = process.env.DATABASE_URL;
    if (!url) {
      const e = new Error('Konfigurasi server belum lengkap: DATABASE_URL belum diatur.');
      e.status = 500;
      throw e;
    }
    globalThis.__bioskopPool = new Pool({
      connectionString: url,
      max: 3,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 8000,
    });
  }
  return globalThis.__bioskopPool;
}

// query(sql, params) -> array of rows
const query = (text, params) => pool().query(text, params).then((r) => r.rows);

// tx(async (q) => { ... }) -> semua query di dalam q berjalan dalam satu transaksi
async function tx(fn) {
  const c = await pool().connect();
  try {
    await c.query('BEGIN');
    const out = await fn((text, params) => c.query(text, params).then((r) => r.rows));
    await c.query('COMMIT');
    return out;
  } catch (e) {
    try { await c.query('ROLLBACK'); } catch (_) { /* abaikan */ }
    throw e;
  } finally {
    c.release();
  }
}

module.exports = { query, tx };
