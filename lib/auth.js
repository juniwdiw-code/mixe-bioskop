// Login PIN admin/kasir (dari environment variable) + token bertanda tangan (HMAC).
const crypto = require('crypto');
const { E } = require('./util');

const MASA_TOKEN_MS = 12 * 3600 * 1000;

function secret() {
  return process.env.AUTH_SECRET ||
    crypto.createHash('sha256').update('bioskop|' + (process.env.DATABASE_URL || '') + '|' + (process.env.ADMIN_PIN || '')).digest('hex');
}

const hmac = (s) => crypto.createHmac('sha256', secret()).update(s).digest('base64url');

function buatToken(peran) {
  const body = peran + '.' + (Date.now() + MASA_TOKEN_MS);
  return body + '.' + hmac(body);
}

// -> 'admin' | 'kasir' | null
function bacaToken(token) {
  if (!token) return null;
  const p = String(token).split('.');
  if (p.length !== 3) return null;
  const [peran, exp, sig] = p;
  const ok = hmac(peran + '.' + exp);
  const a = Buffer.from(sig), b = Buffer.from(ok);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!(Number(exp) > Date.now())) return null;
  return peran === 'admin' || peran === 'kasir' ? peran : null;
}

const dariHeader = (h) => bacaToken((h || '').replace(/^Bearer\s+/i, ''));

function pinBenar(peran, pin) {
  const nama = peran === 'admin' ? 'ADMIN_PIN' : 'KASIR_PIN';
  const benar = process.env[nama];
  if (!benar) throw E(500, `Konfigurasi server belum lengkap: ${nama} belum diatur.`);
  const h = (s) => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(pin), h(benar));
}

module.exports = { buatToken, bacaToken, dariHeader, pinBenar };
