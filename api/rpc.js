// Satu-satunya fungsi serverless (cukup untuk batas 12 fungsi paket Hobby Vercel).
//   POST /api/rpc            -> { a: "nama_aksi", ...parameter }
//   GET  /api/rpc?poster=ID  -> gambar poster film
const db = require('../lib/db');
const auth = require('../lib/auth');
const { ACTIONS, kedaluwarsa } = require('../lib/actions');
const { E } = require('../lib/util');

function kirim(res, status, body, headers) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  for (const k in headers || {}) res.setHeader(k, headers[k]);
  if (Buffer.isBuffer(body)) return res.end(body);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function bacaBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let raw = typeof req.body === 'string' ? req.body : '';
  if (!raw) {
    const bagian = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > 4 * 1024 * 1024) throw E(413, 'Data terlalu besar.');
      bagian.push(c);
    }
    raw = Buffer.concat(bagian).toString('utf8');
  }
  try { return raw ? JSON.parse(raw) : {}; } catch (e) { throw E(400, 'Format permintaan tidak valid.'); }
}

async function kirimPoster(req, res, id) {
  const [r] = await db.query('SELECT poster FROM film WHERE id = $1', [Number.parseInt(id, 10) || 0]);
  const m = r && r.poster && /^data:(image\/jpeg);base64,(.+)$/.exec(r.poster);
  if (!m) return kirim(res, 404, { error: 'Poster tidak ada.' });
  const versi = new URL(req.url, 'http://x').searchParams.get('v');
  kirim(res, 200, Buffer.from(m[2], 'base64'), {
    'Content-Type': m[1],
    'Cache-Control': versi ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
  });
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === 'GET') {
      const poster = new URL(req.url, 'http://x').searchParams.get('poster');
      if (poster) return await kirimPoster(req, res, poster);
      return kirim(res, 200, { ok: true });
    }
    if (req.method !== 'POST') throw E(405, 'Metode tidak diizinkan.');

    const body = await bacaBody(req);
    const aksi = ACTIONS[body.a];
    if (!aksi) throw E(404, 'Aksi tidak dikenal.');

    const role = auth.dariHeader(req.headers.authorization);
    if (aksi.role && !role) throw E(401, 'Sesi berakhir. Silakan masuk lagi.');
    if (aksi.role === 'admin' && role !== 'admin') throw E(403, 'Hanya admin yang boleh melakukan ini.');

    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || (req.socket && req.socket.remoteAddress) || 'tak-dikenal';
    if (!aksi.tanpaKedaluwarsa) await kedaluwarsa(db.query);
    return kirim(res, 200, await aksi.run({ role, ip }, body));
  } catch (e) {
    let status = e.status || 500, pesan = e.status ? e.message : 'Terjadi kesalahan di server.';
    if (!e.status) {
      if (e.code === '42P01') { pesan = 'Tabel database belum dibuat. Jalankan db/schema.sql lalu db/seed.sql di Neon.'; }
      else if (e.code === '23503') { status = 400; pesan = 'Data terkait tidak ditemukan. Muat ulang halaman.'; }
      else if (e.code === '23505') { status = 409; pesan = 'Data itu sudah ada.'; }
      else if (e.code === '22P02' || e.code === '22003' || e.code === '23514') { status = 400; pesan = 'Input tidak valid.'; }
      else console.error(e);
    }
    kirim(res, status, { error: pesan, ...(e.extra || {}) });
  }
};
