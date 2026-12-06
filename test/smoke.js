// Smoke test: menjalankan seluruh alur API terhadap Postgres in-memory (PGlite).
// Tidak butuh Neon / internet:  npm test
const fs = require('fs');
const path = require('path');
const Module = require('module');
const assert = require('assert');
const { PGlite } = require('@electric-sql/pglite');

process.env.ADMIN_PIN = '1234';
process.env.KASIR_PIN = '5678';
process.env.AUTH_SECRET = 'rahasia-untuk-test';
process.env.APP_TIMEZONE = 'Asia/Makassar';

const pg = new PGlite();
const adapter = {
  query: (t, p) => pg.query(t, p).then((r) => r.rows),
  tx: (fn) => pg.transaction((t) => fn((x, p) => t.query(x, p).then((r) => r.rows))),
};
const dbPath = require.resolve('../lib/db.js');
const m = new Module(dbPath); m.filename = dbPath; m.exports = adapter; m.loaded = true; require.cache[dbPath] = m;

const handler = require('../api/rpc.js');
const { sekarang, tambahHari, hariKe } = require('../lib/util');

async function call(a, body, token) {
  const req = { method: 'POST', url: '/api/rpc', headers: token ? { authorization: 'Bearer ' + token } : {}, body: { a, ...body } };
  return new Promise((resolve) => {
    const res = {
      headers: {}, statusCode: 200,
      setHeader(k, v) { this.headers[k] = v; },
      end(b) { resolve({ status: this.statusCode, json: Buffer.isBuffer(b) ? null : JSON.parse(b), raw: b, headers: this.headers }); },
    };
    handler(req, res);
  });
}
let n = 0;
const ok = (name, fn) => fn().then(() => { n++; console.log('  ✓', name); }, (e) => { console.error('  ✗', name, '\n   ', e.message); process.exitCode = 1; });

(async () => {
  await pg.exec(fs.readFileSync(path.join(__dirname, '../db/schema.sql'), 'utf8'));
  await pg.exec(fs.readFileSync(path.join(__dirname, '../db/seed.sql'), 'utf8'));
  console.log('Skema + seed dimuat');

  let kasir, admin, pub;
  const besok = tambahHari(sekarang().tgl, 1);

  await ok('state publik berisi data seed', async () => {
    const r = await call('state', {});
    assert.equal(r.status, 200); pub = r.json.state;
    assert.equal(pub.films.length, 6); assert.equal(pub.shows.length, 7);
    assert.deepEqual(pub.menu.map((x) => x.n), ['Popcorn', 'Minuman', 'Hotdog']);
    assert.equal(pub.paket.length, 4); assert.equal(pub.cfg.ppn.length, 4);
    assert.equal(pub.cfg.wk, 20); assert.equal(pub.cfg.jm, '18:00');
    assert.ok(!('promo' in pub) && !('orders' in pub), 'data staf bocor ke publik');
    const av = pub.shows.filter((s) => s.f === 'Avengers'); assert.deepEqual(av.map((s) => s.a), [3, 3]);
  });

  await ok('login: PIN salah ditolak, PIN benar dapat token', async () => {
    assert.equal((await call('login', { role: 'kasir', pin: '0000' })).status, 401);
    const k = await call('login', { role: 'kasir', pin: '5678' }); assert.equal(k.status, 200); kasir = k.json.token;
    const a = await call('login', { role: 'admin', pin: '1234' }); assert.equal(a.status, 200); admin = a.json.token;
    assert.equal((await call('login', { role: 'admin', pin: '5678' })).status, 401);
  });

  await ok('hak akses: tanpa token / token kasir untuk aksi admin', async () => {
    assert.equal((await call('state', { staff: true })).status, 401);
    assert.equal((await call('order_pay', { kode: 'AAAAAAAA' })).status, 401);
    assert.equal((await call('film_del', { id: 1 }, kasir)).status, 403);
    assert.equal((await call('refund', { kode: 'AAAAAAAA' }, kasir)).status, 403);
    assert.equal((await call('state', { staff: true }, 'palsu.1.2')).status, 401);
  });

  await ok('promo_cek hanya mengembalikan promo aktif', async () => {
    assert.equal((await call('promo_cek', { kode: 'pelajar' })).json.promo.v, 10);
    assert.equal((await call('promo_cek', { kode: 'NGAWUR' })).json.promo, null);
  });

  const show = () => pub.shows.find((s) => s.f === 'Avengers' && s.j === '19:00');
  let kodeA, kodeB;

  await ok('order_create: harga dihitung server (akhir pekan, jam malam, paket, promo, PPN)', async () => {
    const f = pub.films.find((x) => x.j === 'Avengers');
    const d = hariKe(besok);
    const tix = Math.round(f.h * (1 + ((d === 0 || d === 6 ? 20 : 0) + 10) / 100) / 500) * 500;
    const perKursi = tix + 20000 + 15000; // Paket Combo
    const sub = perKursi * 2;
    const promoOk = d === 2 ? 15 : 10; // SELASA tidak dipakai, PELAJAR 10%
    const disc = Math.round(sub * 10 / 100);
    const pr = perKursi >= 100000 ? 0.05 : perKursi >= 75000 ? 0.04 : perKursi >= 50000 ? 0.03 : 0.02;
    const ppn = Math.round((sub - disc) * pr);
    const r = await call('order_create', { nama: 'Budi', show: show().id, tgl: besok, kursi: ['A2', 'A1'], paket: 'Paket Combo', metode: 'Tunai', promo: 'PELAJAR', channel: 'Kasir', amt: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    kodeA = r.json.order.k;
    assert.equal(r.json.order.ks, 'A1, A2'); assert.equal(r.json.order.pos, 1);
    assert.equal(r.json.order.amt, sub - disc + ppn, 'total dari server harus dipakai, bukan dari klien');
    assert.equal(r.json.order.ds, disc); assert.equal(r.json.order.px, ppn);
    assert.equal(r.json.order.tk + r.json.order.fd, sub - disc);
  });

  await ok('kursi yang sudah dipesan tidak bisa dipesan lagi (409 + daftar kursi)', async () => {
    const r = await call('order_create', { nama: 'Siti', show: show().id, tgl: besok, kursi: ['A2', 'A3'], paket: 'Tiket Saja', metode: 'QRIS', channel: 'Kasir' });
    assert.equal(r.status, 409); assert.deepEqual(r.json.taken, ['A2']);
    const k = await call('kursi', { show: show().id, tgl: besok });
    assert.deepEqual(k.json.kursi.sort(), ['A1', 'A2'], 'A3 tidak boleh tertahan oleh transaksi yang gagal');
  });

  await ok('pesanan kedua masuk antrian ke-2; validasi input', async () => {
    const r = await call('order_create', { nama: 'Siti', show: show().id, tgl: besok, kursi: ['B1'], paket: 'Tiket Saja', metode: 'QRIS', channel: 'Kasir' });
    assert.equal(r.status, 200); kodeB = r.json.order.k; assert.equal(r.json.order.pos, 2);
    const g = await call('order_get', { kode: kodeB }); assert.equal(g.json.o.pos, 2);
    const bad = (b) => call('order_create', { nama: 'X', show: show().id, tgl: besok, kursi: ['C1'], paket: 'Tiket Saja', metode: 'QRIS', channel: 'Kasir', ...b });
    assert.equal((await bad({ nama: '  ' })).status, 400);
    assert.equal((await bad({ kursi: ['Z9'] })).status, 400);
    assert.equal((await bad({ kursi: ['C1', 'C1'] })).status, 400);
    assert.equal((await bad({ tgl: tambahHari(sekarang().tgl, 90) })).status, 400);
    assert.equal((await bad({ tgl: tambahHari(sekarang().tgl, -1) })).status, 400);
    assert.equal((await bad({ paket: 'Paket Hantu' })).status, 400);
    assert.equal((await bad({ metode: 'Cek' })).status, 400);
    assert.equal((await bad({ metode: 'Tunai', channel: 'Aplikasi' })).status, 400);
    assert.equal((await bad({ kursi: Array.from({ length: 11 }, (_, i) => 'D' + (i + 1)) })).status, 400);
  });

  await ok('state staf menampilkan antrian; kasir tidak melihat promo/fsales', async () => {
    const r = await call('state', { staff: true }, kasir);
    assert.equal(r.json.state.orders.filter((o) => o.st === 'menunggu').length, 2);
    assert.ok(!('promo' in r.json.state) && !('fsales' in r.json.state));
    const a = await call('state', { staff: true }, admin); assert.equal(a.json.state.promo.length, 2); assert.ok(Array.isArray(a.json.state.fsales));
  });

  await ok('tunda ke belakang mengubah urutan antrian', async () => {
    await call('order_tunda', { kode: kodeA }, kasir);
    assert.equal((await call('order_get', { kode: kodeA })).json.o.pos, 2);
    assert.equal((await call('order_get', { kode: kodeB })).json.o.pos, 1);
  });

  await ok('order_pay: tunai kurang ditolak, cukup berhasil + kembalian, tidak bisa bayar dua kali', async () => {
    const o = (await call('order_get', { kode: kodeA })).json.o;
    assert.equal((await call('order_pay', { kode: kodeA, metode: 'Tunai', bayar: o.amt - 1 }, kasir)).status, 400);
    const r = await call('order_pay', { kode: kodeA, metode: 'Tunai', bayar: o.amt + 5000 }, kasir);
    assert.equal(r.status, 200); assert.equal(r.json.kembali, 5000);
    const s = r.json.state.sales.find((x) => x.k === kodeA);
    assert.equal(s.by, o.amt + 5000); assert.equal(s.kb, 5000); assert.equal(s.m, 'Tunai'); assert.ok(s.t > 0);
    assert.equal((await call('order_pay', { kode: kodeA, metode: 'Tunai', bayar: o.amt }, kasir)).status, 409);
    const g = await call('order_get', { kode: kodeA }); assert.equal(g.json.o.st, 'lunas'); assert.equal(g.json.sale.k, kodeA);
  });

  await ok('pelanggan tidak bisa membatalkan pesanan yang sudah lunas; bisa membatalkan yang menunggu', async () => {
    await call('order_cancel', { kode: kodeA });
    assert.equal((await call('order_get', { kode: kodeA })).json.o.st, 'lunas');
    const r = await call('order_cancel', { kode: kodeB });
    assert.equal(r.json.o.st, 'batal'); assert.equal(r.json.o.why, 'pelanggan');
    const k = await call('kursi', { show: show().id, tgl: besok }); assert.deepEqual(k.json.kursi.sort(), ['A1', 'A2']);
  });

  await ok('pesanan kedaluwarsa otomatis dan kursi dilepas', async () => {
    const r = await call('order_create', { nama: 'Lama', show: show().id, tgl: besok, kursi: ['E5'], paket: 'Tiket Saja', metode: 'QRIS', channel: 'Kasir' });
    await pg.query(`UPDATE pesanan SET dibuat = now() - interval '20 minutes' WHERE kode = $1`, [r.json.order.k]);
    const g = await call('order_get', { kode: r.json.order.k });
    assert.equal(g.json.o.st, 'batal'); assert.equal(g.json.o.why, 'kedaluwarsa');
    assert.ok(!(await call('kursi', { show: show().id, tgl: besok })).json.kursi.includes('E5'));
  });

  await ok('kasir membatalkan pesanan; refund oleh admin melepas kursi', async () => {
    const r = await call('order_create', { nama: 'Cancel', show: show().id, tgl: besok, kursi: ['F1'], paket: 'Tiket Saja', metode: 'QRIS', channel: 'Kasir' });
    const c = await call('order_cancel_staff', { kode: r.json.order.k }, kasir); assert.equal(c.json.dibatalkan, true);
    const rf = await call('refund', { kode: kodeA }, admin);
    assert.equal(rf.json.refund.ok, true);
    assert.equal(rf.json.state.sales.find((x) => x.k === kodeA).rf, true);
    assert.deepEqual((await call('kursi', { show: show().id, tgl: besok })).json.kursi, []);
    assert.equal((await call('refund', { kode: kodeA }, admin)).json.refund.ok, false);
  });

  await ok('admin: bentrok jadwal audi ditolak (pesan lengkap), jadwal lain diterima', async () => {
    const av = pub.films.find((x) => x.j === 'Avengers');
    const b = await call('show_add', { film: av.id, jam: '14:00' }, admin);
    assert.equal(b.status, 409); assert.match(b.json.error, /Audi 4 bentrok.*Avengers pukul 13:00 sampai 16:00/);
    const ts = pub.films.find((x) => x.j === 'Toy Story'); // 100 menit, Audi 5, sudah ada 13:00
    assert.equal((await call('show_add', { film: ts.id, jam: '14:00' }, admin)).status, 409);
    assert.equal((await call('show_add', { film: ts.id, jam: '14:55' }, admin)).status, 200, 'tepat setelah jeda 15 menit harus boleh');
    const j = pub.films.find((x) => x.j === 'Joker');
    const mv = await call('film_audi', { id: j.id, audi: 3 }, admin); // Joker 19:00 bentrok Avengers 19:00 di Audi 4
    assert.equal(mv.status, 409); assert.match(mv.json.error, /^Film tidak dipindah\./);
    assert.equal((await call('film_audi', { id: j.id, audi: 0 }, admin)).status, 200);
  });

  await ok('admin: tambah/ubah/hapus film, masa tayang, harga, poster', async () => {
    const jpg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';
    let r = await call('film_add', { judul: 'Tom & Jerry', genre: 'Animation', durasi: 90, harga: 40000, lama: 7, audi: 2, poster: jpg }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const f = r.json.state.films.find((x) => x.j === 'Tom & Jerry');
    assert.equal(f.te, tambahHari(sekarang().tgl, 6)); assert.match(f.p, /^\/api\/rpc\?poster=\d+&v=\d+$/);
    assert.equal((await call('film_add', { judul: 'tom & jerry', genre: 'x', durasi: 90, harga: 1, lama: 1, audi: 0 }, admin)).status, 409);
    assert.equal((await call('film_add', { judul: 'X', genre: 'x', durasi: 0, harga: 1, lama: 1, audi: 0 }, admin)).status, 400);
    assert.equal((await call('film_harga', { id: f.id, harga: 45000 }, admin)).json.state.films.find((x) => x.id === f.id).h, 45000);
    assert.equal((await call('film_masa', { id: f.id, tgl_mulai: besok, hari: 3 }, admin)).json.state.films.find((x) => x.id === f.id).te, tambahHari(besok, 2));
    const g = await new Promise((resolve) => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { resolve({ s: this.statusCode, b, h: this.headers }); } }; handler({ method: 'GET', url: '/api/rpc?poster=' + f.id + '&v=1', headers: {} }, res); });
    assert.equal(g.s, 200); assert.equal(g.h['Content-Type'], 'image/jpeg'); assert.ok(Buffer.isBuffer(g.b) && g.b.length > 10);
    assert.equal((await call('film_poster', { id: f.id, data: 'bukan-gambar' }, admin)).status, 400);
    assert.ok(!('p' in (await call('film_poster', { id: f.id, data: null }, admin)).json.state.films.find((x) => x.id === f.id)));
    assert.equal((await call('film_del', { id: f.id }, admin)).json.state.films.some((x) => x.id === f.id), false);
  });

  await ok('admin: menu, paket, promo, PPN, pengaturan', async () => {
    let r = await call('menu_add', { nama: "Nac'hos", harga: 22000 }, admin);
    const nachos = r.json.state.menu.find((x) => x.n === 'Nachos'); assert.ok(nachos, 'karakter berbahaya harus dibuang');
    assert.equal((await call('menu_add', { nama: 'nachos', harga: 1 }, admin)).status, 409);
    const lengkap = r.json.state.paket.find((x) => x.n === 'Paket Lengkap');
    r = await call('paket_toggle', { paket: lengkap.id, menu: nachos.id }, admin);
    assert.ok(r.json.state.paket.find((x) => x.n === 'Paket Lengkap').i.includes('Nachos'));
    r = await call('menu_del', { id: nachos.id }, admin);
    assert.ok(!r.json.state.paket.find((x) => x.n === 'Paket Lengkap').i.includes('Nachos'), 'hapus menu harus melepas dari paket');
    r = await call('paket_add', { nama: 'Paket Hemat' }, admin); assert.equal(r.json.state.paket.length, 5);
    assert.equal((await call('paket_add', { nama: 'tiket saja' }, admin)).status, 409);
    r = await call('paket_del', { id: r.json.state.paket.find((x) => x.n === 'Paket Hemat').id }, admin); assert.equal(r.json.state.paket.length, 4);

    r = await call('promo_add', { kode: 'hari ibu', tipe: 'n', nilai: 5000, hari: -1 }, admin);
    assert.ok(r.json.state.promo.find((x) => x.c === 'HARIIBU' && x.t === 'n'));
    assert.equal((await call('promo_add', { kode: 'X', tipe: 'p', nilai: 150, hari: -1 }, admin)).status, 400);
    assert.equal((await call('promo_toggle', { kode: 'HARIIBU' }, admin)).json.state.promo.find((x) => x.c === 'HARIIBU').on, false);
    assert.equal((await call('promo_cek', { kode: 'HARIIBU' })).json.promo, null, 'promo nonaktif tidak boleh valid');
    assert.equal((await call('promo_del', { kode: 'HARIIBU' }, admin)).json.state.promo.length, 2);

    r = await call('ppn_add', {}, admin); const t = r.json.state.cfg.ppn; assert.equal(t.length, 5); assert.equal(t[4].m, 125000);
    assert.equal((await call('ppn_set', { id: t[4].id, field: 'r', value: 6 }, admin)).json.state.cfg.ppn[4].r, 6);
    assert.equal((await call('ppn_set', { id: t[1].id, field: 'm', value: 125000 }, admin)).status, 409);
    assert.equal((await call('ppn_set', { id: t[0].id, field: 'm', value: 10 }, admin)).status, 400);
    assert.equal((await call('ppn_del', { id: t[4].id }, admin)).json.state.cfg.ppn.length, 4);
    assert.equal((await call('ppn_del', { id: t[0].id }, admin)).json.state.cfg.ppn.length, 4, 'tingkat pertama tidak boleh dihapus');

    assert.equal((await call('cfg_set', { field: 'wk', value: 25 }, admin)).json.state.cfg.wk, 25);
    assert.equal((await call('cfg_set', { field: 'jm', value: '17:30' }, admin)).json.state.cfg.jm, '17:30');
    assert.equal((await call('cfg_set', { field: 'ml', value: 500 }, admin)).status, 400);
    await call('cfg_set', { field: 'wk', value: 20 }, admin); await call('cfg_set', { field: 'jm', value: '18:00' }, admin);
  });

  await ok('admin: jual makanan konter (harga dari server) dan reset penjualan', async () => {
    const m = (await call('state', {})).json.state.menu;
    const pop = m.find((x) => x.n === 'Popcorn'), mnm = m.find((x) => x.n === 'Minuman');
    const sb = pop.h * 2 + mnm.h; const pr = (sb / 3) >= 50000 ? 0.03 : 0.02; const amt = sb + Math.round(sb * pr);
    let r = await call('food_sell', { items: [{ n: 'Popcorn', q: 2, h: 1 }, { n: 'Minuman', q: 1 }, { n: 'Hotdog', q: 0 }], metode: 'Tunai', bayar: amt + 1000, nama: 'Andi' }, admin);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.penjualan.amt, amt); assert.equal(r.json.penjualan.kembali, 1000);
    assert.equal(r.json.state.fsales.length, 1); assert.equal(r.json.state.fsales[0].it.length, 2);
    assert.equal((await call('food_sell', { items: [{ n: 'Popcorn', q: 1 }], metode: 'Tunai', bayar: 1 }, admin)).status, 400);
    assert.equal((await call('food_sell', { items: [{ n: 'Pizza', q: 1 }], metode: 'QRIS' }, admin)).status, 400);
    r = await call('reset', {}, admin);
    assert.equal(r.json.state.sales.length, 0); assert.equal(r.json.state.fsales.length, 0); assert.equal(r.json.state.orders.length, 0);
    assert.deepEqual((await call('kursi', { show: show().id, tgl: besok })).json.kursi, []);
  });

  await ok('pembatasan percobaan login (brute force PIN)', async () => {
    let last;
    for (let i = 0; i < 10; i++) last = await call('login', { role: 'admin', pin: String(i).repeat(4) });
    assert.equal(last.status, 429);
  });

  console.log(process.exitCode ? '\nADA YANG GAGAL' : `\nSemua ${n} pengujian lulus`);
  process.exit(process.exitCode || 0);
})();
