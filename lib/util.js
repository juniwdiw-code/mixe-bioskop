// Fungsi bantu umum: error HTTP, pembersihan input, tanggal/jam.
const crypto = require('crypto');

const E = (status, message, extra) => Object.assign(new Error(message), { status, extra });

const MAX_KURSI = 10;
const BARIS = 'ABCDEFGH';
const METODE = ['Tunai', 'QRIS', 'Transfer Bank', 'E-Wallet'];
const TTL_MS = 15 * 60000; // harus sama dengan TTL di frontend

// Sama dengan cln() di frontend: buang karakter yang berbahaya untuk HTML/JS
const bersih = (s, max = 80) => String(s == null ? '' : s).replace(/['"\\<>&`$]/g, '').trim().slice(0, max);

const rp = (n) => 'Rp' + Math.round(n).toLocaleString('id-ID');
const int = (v) => (typeof v === 'number' || /^-?\d+$/.test(String(v))) ? Math.trunc(Number(v)) : NaN;
const num = (v) => (v === '' || v == null ? NaN : Number(v));

const reTgl = /^\d{4}-\d{2}-\d{2}$/;
function tglValid(s) {
  if (!reTgl.test(s || '')) return false;
  const [y, m, d] = s.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d;
}
const jamValid = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '');

const mn = (t) => +t.slice(0, 2) * 60 + +t.slice(3);
const hm = (m) => String(Math.floor(m / 60) % 24).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

function hariKe(tgl) { // 0 = Minggu ... 6 = Sabtu
  const [y, m, d] = tgl.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
function tambahHari(tgl, n) {
  const [y, m, d] = tgl.split('-').map(Number);
  const x = new Date(Date.UTC(y, m - 1, d + n));
  return x.getUTCFullYear() + '-' + String(x.getUTCMonth() + 1).padStart(2, '0') + '-' + String(x.getUTCDate()).padStart(2, '0');
}

// Tanggal & jam "sekarang" menurut zona waktu bioskop (env APP_TIMEZONE, default Asia/Makassar = WITA)
function sekarang() {
  const tz = process.env.APP_TIMEZONE || 'Asia/Makassar';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  const g = (t) => parts.find((p) => p.type === t).value;
  return { tgl: `${g('year')}-${g('month')}-${g('day')}`, menit: +g('hour') * 60 + +g('minute') };
}

function kodeAcak() {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let k = '';
  for (let i = 0; i < 8; i++) k += c[crypto.randomInt(c.length)];
  return k;
}

const urutKursi = (a, b) => (a[0] === b[0] ? Number(a.slice(1)) - Number(b.slice(1)) : a < b ? -1 : 1);
const kursiValid = (k) => typeof k === 'string' && /^[A-H](1[0-2]|[1-9])$/.test(k) && BARIS.includes(k[0]);

module.exports = {
  E, MAX_KURSI, BARIS, METODE, TTL_MS, bersih, rp, int, num,
  tglValid, jamValid, mn, hm, hariKe, tambahHari, sekarang, kodeAcak, urutKursi, kursiValid,
};
