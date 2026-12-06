// Perhitungan harga. Dijalankan DI SERVER supaya total tidak bisa dimanipulasi dari browser.
const { E, hariKe } = require('./util');

// harga tiket = harga film + kenaikan akhir pekan / jam malam, dibulatkan ke Rp500
function hargaTiket(film, jam, tgl, cfg) {
  const d = hariKe(tgl);
  const p = (d === 0 || d === 6 ? cfg.wk : 0) + (jam >= cfg.jm ? cfg.ml : 0);
  return Math.round((film.harga * (1 + p / 100)) / 500) * 500;
}

// tarif PPN ditentukan harga per kursi; tiap tingkat berlaku sampai batas tingkat berikutnya
function tarifPpn(tiers, harga) {
  let r = 0;
  [...tiers].sort((a, b) => a.m - b.m).forEach((t) => { if (harga >= t.m) r = t.r; });
  return r / 100;
}

const promoBerlaku = (promo, tgl) => !!(promo && promo.on && (promo.h < 0 || hariKe(tgl) === promo.h));

function hitungPesanan({ film, jam, tgl, qty, paket, menu, cfg, tiers, promo }) {
  const tix = hargaTiket(film, jam, tgl, cfg);
  const tambahan = paket.i.reduce((t, n) => t + ((menu.find((m) => m.n === n) || {}).h || 0), 0);
  const perKursi = tix + tambahan;
  const subtotal = perKursi * qty;
  const pm = promoBerlaku(promo, tgl) ? promo : null;
  const diskon = pm ? Math.min(subtotal, pm.t === 'p' ? Math.round((subtotal * pm.v) / 100) : pm.v) : 0;
  const pr = tarifPpn(tiers, perKursi);
  const ppn = Math.round((subtotal - diskon) * pr);
  const total = subtotal - diskon + ppn;
  const hargaTiketNet = Math.max(0, tix * qty - diskon);
  return {
    subtotal, diskon, ppn, ppnPersen: pr, total,
    kodePromo: pm ? pm.c : '',
    hargaTiket: hargaTiketNet,
    hargaMakanan: subtotal - diskon - hargaTiketNet,
  };
}

async function muatHarga(q) {
  const [cfg] = await q('SELECT akhir_pekan_persen AS wk, jam_malam_persen AS ml, jam_malam_mulai AS jm FROM pengaturan WHERE id = 1');
  if (!cfg) throw E(500, 'Tabel pengaturan kosong. Jalankan db/seed.sql di database Neon.');
  const tiers = await q('SELECT min_harga AS m, persen AS r FROM ppn_tingkat ORDER BY min_harga');
  const menu = await q('SELECT id, nama AS n, harga AS h FROM menu ORDER BY id');
  return { cfg, tiers, menu };
}

module.exports = { hargaTiket, tarifPpn, promoBerlaku, hitungPesanan, muatHarga };
