// Membangun objek data untuk frontend dari tabel-tabel database.
const T = (c) => `floor(extract(epoch from ${c}) * 1000)::float8`;

const KOLOM_PESANAN = `
  kode AS "k", status AS "st", nama AS "n", array_to_string(kursi, ', ') AS "ks", film AS "f", audi AS "a", jam AS "j",
  qty AS "q", total AS "amt", subtotal AS "sb", diskon AS "ds", kode_promo AS "pk", harga_tiket AS "tk",
  harga_makanan AS "fd", show_id AS "sid", to_char(tgl_tayang, 'YYYY-MM-DD') AS "td", isi AS "it", ppn AS "px",
  ppn_persen AS "pr", paket AS "tp", kanal AS "ch", metode AS "m", metode_bayar AS "mb", alasan AS "why",
  bayar AS "by", kembalian AS "kb", refund AS "rf",
  ${T('dibuat')} AS "t", ${T('paid_at')} AS "pt", ${T('antri_ts')} AS "qs", ${T('refund_at')} AS "rt"`;

// Pesanan (antrian pembayaran): t = waktu dibuat
const serPesanan = (r) => ({
  k: r.k, st: r.st, t: r.t, n: r.n, ks: r.ks, f: r.f, a: r.a, j: r.j, q: r.q, amt: r.amt, sb: r.sb, ds: r.ds,
  pk: r.pk, tk: r.tk, fd: r.fd, sid: r.sid, td: r.td, it: r.it, px: r.px, pr: r.pr, tp: r.tp, ch: r.ch,
  m: r.m, why: r.why, pt: r.pt, qs: r.qs,
});

// Penjualan (log pembayaran / struk): t = waktu lunas
const serPenjualan = (r) => ({
  k: r.k, t: r.pt, n: r.n, ks: r.ks, f: r.f, a: r.a, j: r.j, q: r.q, amt: r.amt, sb: r.sb, ds: r.ds, pk: r.pk,
  tk: r.tk, fd: r.fd, sid: r.sid, td: r.td, it: r.it, px: r.px, pr: r.pr, tp: r.tp, ch: r.ch,
  m: r.mb || r.m, by: r.by, kb: r.kb, rf: r.rf, rt: r.rt,
});

async function stateUmum(q) {
  const [films, shows, menu, paket, peng, ppn] = await Promise.all([
    q(`SELECT id, judul AS j, genre AS g, durasi AS d, audi AS a, harga AS h,
              to_char(tgl_mulai, 'YYYY-MM-DD') AS ts, to_char(tgl_selesai, 'YYYY-MM-DD') AS te,
              (poster IS NOT NULL) AS ada_poster, ${T('poster_diubah')} AS pv
         FROM film ORDER BY id`),
    q(`SELECT t.id, f.judul AS f, f.audi AS a, t.jam AS j FROM tayangan t JOIN film f ON f.id = t.film_id ORDER BY t.id`),
    q(`SELECT id, nama AS n, harga AS h FROM menu ORDER BY id`),
    q(`SELECT p.id, p.nama AS n,
              coalesce(array_agg(m.nama ORDER BY m.id) FILTER (WHERE m.id IS NOT NULL), '{}'::text[]) AS i
         FROM paket p LEFT JOIN paket_isi x ON x.paket_id = p.id LEFT JOIN menu m ON m.id = x.menu_id
        GROUP BY p.id ORDER BY p.id`),
    q(`SELECT akhir_pekan_persen AS wk, jam_malam_persen AS ml, jam_malam_mulai AS jm FROM pengaturan WHERE id = 1`),
    q(`SELECT id, min_harga AS m, persen AS r FROM ppn_tingkat ORDER BY min_harga`),
  ]);
  const p = peng[0] || { wk: 0, ml: 0, jm: '18:00' };
  return {
    films: films.map((f) => ({
      id: f.id, j: f.j, g: f.g, d: f.d, a: f.a, h: f.h, ts: f.ts, te: f.te,
      ...(f.ada_poster ? { p: `/api/rpc?poster=${f.id}&v=${Math.round(f.pv || 0)}` } : {}),
    })),
    shows, menu, paket,
    cfg: { wk: p.wk, ml: p.ml, jm: p.jm, ppn },
  };
}

async function stateStaf(q, peran) {
  const s = await stateUmum(q);
  const jobs = [
    q(`SELECT ${KOLOM_PESANAN} FROM pesanan
        WHERE status = 'menunggu' OR coalesce(paid_at, dibuat) > now() - interval '24 hours'
        ORDER BY dibuat`),
    q(`SELECT ${KOLOM_PESANAN} FROM pesanan WHERE status = 'lunas' ORDER BY paid_at, kode`),
  ];
  if (peran === 'admin') {
    jobs.push(
      q(`SELECT kode AS "c", tipe AS "t", nilai AS "v", hari AS "h", aktif AS "on" FROM promo ORDER BY kode`),
      q(`SELECT kode AS "k", nama AS "n", ${T('waktu')} AS "t", items AS "it", qty AS "q", subtotal AS "sb", ppn AS "px",
                ppn_persen AS "pr", total AS "amt", metode AS "m", bayar AS "by", kembalian AS "kb"
           FROM penjualan_makanan ORDER BY waktu`),
    );
  }
  const [orders, sales, promo, fsales] = await Promise.all(jobs);
  s.orders = orders.map(serPesanan);
  s.sales = sales.map(serPenjualan);
  if (peran === 'admin') { s.promo = promo; s.fsales = fsales; }
  return s;
}

// Satu pesanan + posisi antriannya (untuk layar tunggu pelanggan)
async function ambilPesanan(q, kode) {
  const [r] = await q(`SELECT ${KOLOM_PESANAN} FROM pesanan WHERE kode = $1`, [kode]);
  if (!r) return null;
  let pos = 0;
  if (r.st === 'menunggu') {
    const [z] = await q(
      `SELECT pos::int AS pos FROM (
         SELECT kode, row_number() OVER (ORDER BY coalesce(antri_ts, dibuat), kode) AS pos
           FROM pesanan WHERE status = 'menunggu') z WHERE kode = $1`, [kode]);
    pos = z ? z.pos : 0;
  }
  return { o: { ...serPesanan(r), pos }, sale: r.st === 'lunas' ? serPenjualan(r) : null };
}

module.exports = { KOLOM_PESANAN, serPesanan, serPenjualan, stateUmum, stateStaf, ambilPesanan };
