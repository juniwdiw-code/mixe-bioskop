// Semua aksi API. Setiap aksi: { role, run(ctx, body) }
//   role: null = publik | 'kasir' = kasir atau admin | 'admin' = hanya admin
const db = require('./db');
const auth = require('./auth');
const S = require('./state');
const { hitungPesanan, muatHarga, tarifPpn } = require('./pricing');
const {
  E, MAX_KURSI, METODE, TTL_MS, bersih, rp, int, num, tglValid, jamValid, mn, hm, sekarang, tambahHari,
  kodeAcak, urutKursi, kursiValid,
} = require('./util');

const teks = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const reKode = /^[A-Z0-9]{8}$/;
const dup = (pesan) => (e) => { if (e && e.code === '23505') throw E(409, pesan); throw e; };
const balasStaf = async (ctx, extra) => ({ state: await S.stateStaf(db.query, ctx.role), ...(extra || {}) });

// Pesanan yang tidak dibayar dalam TTL dibatalkan otomatis dan kursinya dilepas
async function kedaluwarsa(q) {
  await q(
    `WITH x AS (UPDATE pesanan SET status = 'batal', alasan = 'kedaluwarsa'
                 WHERE status = 'menunggu' AND dibuat < now() - make_interval(secs => $1::float8)
             RETURNING kode)
     DELETE FROM kursi_terisi WHERE kode IN (SELECT kode FROM x)`, [TTL_MS / 1000]);
}

// ---------- bentrok jadwal audi (jeda pembersihan 15 menit) ----------
const bertabrakan = (jam, dur, c) => mn(jam) < mn(c.jam) + c.durasi + 15 && mn(c.jam) < mn(jam) + dur + 15;
function pesanBentrok(audi, judul, durasi, c) {
  const e = mn(c.jam) + c.durasi;
  return `Audi ${audi + 1} bentrok. Audi ini dipakai ${c.judul} pukul ${c.jam} sampai ${hm(e)}, ditambah jeda 15 menit ` +
    `untuk pembersihan (baru bebas pukul ${hm(e + 15)}). Jadwal ${judul} (${durasi} menit) tidak bisa masuk di waktu tersebut.`;
}
const semuaTayangan = (q) => q(
  `SELECT t.id, t.jam, f.id AS film_id, f.judul, f.durasi, f.audi FROM tayangan t JOIN film f ON f.id = t.film_id`);

const filmById = async (q, id) => {
  const [f] = await q('SELECT id, judul, durasi, audi FROM film WHERE id = $1', [id]);
  if (!f) throw E(404, 'Film tidak ditemukan. Muat ulang halaman.');
  return f;
};

const posterValid = (d) => typeof d === 'string' && d.length < 700000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(d);

// ---------- hitung & simpan penjualan makanan / pembayaran ----------
function tentukanBayar(metode, amt, bayar) {
  if (metode !== 'Tunai') return amt;
  const by = int(bayar);
  if (!(by >= amt)) throw E(400, 'Uang diterima kurang dari total ' + rp(amt) + '.');
  return by;
}

const ACTIONS = {
  // ======================= PUBLIK =======================
  state: {
    role: null,
    run: async (ctx, p) => {
      if (p.staff && !ctx.role) throw E(401, 'Sesi berakhir. Silakan masuk lagi.');
      return { state: ctx.role ? await S.stateStaf(db.query, ctx.role) : await S.stateUmum(db.query) };
    },
  },

  login: {
    role: null, tanpaKedaluwarsa: true,
    run: async (ctx, p) => {
      const peran = p.role === 'admin' ? 'admin' : p.role === 'kasir' ? 'kasir' : null;
      if (!peran) throw E(400, 'Peran tidak valid.');
      const [c] = await db.query(
        `SELECT count(*)::int AS n FROM login_gagal WHERE ip = $1 AND waktu > now() - interval '10 minutes'`, [ctx.ip]);
      if (c.n >= 8) throw E(429, 'Terlalu banyak percobaan. Coba lagi beberapa menit lagi.');
      if (!auth.pinBenar(peran, String(p.pin == null ? '' : p.pin))) {
        await db.query('INSERT INTO login_gagal (ip, peran) VALUES ($1, $2)', [ctx.ip, peran]);
        throw E(401, 'PIN salah.');
      }
      await db.query(`DELETE FROM login_gagal WHERE ip = $1 OR waktu < now() - interval '1 day'`, [ctx.ip]);
      return { token: auth.buatToken(peran), role: peran };
    },
  },

  promo_cek: {
    role: null, tanpaKedaluwarsa: true,
    run: async (ctx, p) => {
      const kode = bersih(p.kode, 30).toUpperCase().replace(/\s+/g, '');
      if (!kode) return { promo: null };
      const [r] = await db.query(
        `SELECT kode AS c, tipe AS t, nilai AS v, hari AS h, TRUE AS "on" FROM promo WHERE kode = $1 AND aktif`, [kode]);
      return { promo: r || null };
    },
  },

  kursi: {
    role: null,
    run: async (ctx, p) => {
      const show = int(p.show);
      if (!(show > 0) || !tglValid(p.tgl)) throw E(400, 'Permintaan tidak valid.');
      const r = await db.query('SELECT kursi FROM kursi_terisi WHERE show_id = $1 AND tanggal = $2::date', [show, p.tgl]);
      return { kursi: r.map((x) => x.kursi) };
    },
  },

  order_create: {
    role: null,
    run: async (ctx, p) => {
      const nama = teks(p.nama, 60);
      if (!nama) throw E(400, 'Nama tidak boleh kosong!');
      const kanal = p.channel === 'Aplikasi' ? 'Aplikasi' : 'Kasir';
      if (!METODE.includes(p.metode)) throw E(400, 'Metode pembayaran tidak valid.');
      if (p.metode === 'Tunai' && kanal !== 'Kasir') throw E(400, 'Pembayaran tunai hanya tersedia di kasir.');
      const showId = int(p.show);
      if (!(showId > 0)) throw E(400, 'Jam tayang tidak valid.');
      if (!tglValid(p.tgl)) throw E(400, 'Tanggal tidak valid.');
      if (!Array.isArray(p.kursi) || !p.kursi.length) throw E(400, 'Pilih minimal satu kursi.');
      if (p.kursi.length > MAX_KURSI) throw E(400, 'Maksimal ' + MAX_KURSI + ' kursi per pemesanan.');
      if (new Set(p.kursi).size !== p.kursi.length || !p.kursi.every(kursiValid)) throw E(400, 'Pilihan kursi tidak valid.');
      const kursi = [...p.kursi].sort(urutKursi);
      const namaPaket = bersih(p.paket, 60) || 'Tiket Saja';
      const kodePromo = bersih(p.promo, 30).toUpperCase().replace(/\s+/g, '');

      const kode = await db.tx(async (q) => {
        const [sh] = await q(
          `SELECT t.id, t.jam, f.judul, f.durasi, f.audi, f.harga,
                  to_char(f.tgl_mulai, 'YYYY-MM-DD') AS ts, to_char(f.tgl_selesai, 'YYYY-MM-DD') AS te
             FROM tayangan t JOIN film f ON f.id = t.film_id WHERE t.id = $1`, [showId]);
        if (!sh) throw E(404, 'Tayangan tidak ditemukan. Muat ulang halaman.');

        const now = sekarang();
        const batas = tambahHari(now.tgl, 30);
        const lo = sh.ts > now.tgl ? sh.ts : now.tgl;
        const hi = sh.te < batas ? sh.te : batas;
        if (p.tgl < lo || p.tgl > hi) throw E(400, 'Tanggal itu di luar masa tayang film.');
        if (p.tgl === now.tgl && mn(sh.jam) <= now.menit) throw E(400, 'Jam tayang ini sudah lewat.');

        const { cfg, tiers, menu } = await muatHarga(q);
        let paket = { n: 'Tiket Saja', i: [] };
        if (namaPaket !== 'Tiket Saja') {
          const [pk] = await q(
            `SELECT p.nama AS n, coalesce(array_agg(m.nama ORDER BY m.id) FILTER (WHERE m.id IS NOT NULL), '{}'::text[]) AS i
               FROM paket p LEFT JOIN paket_isi x ON x.paket_id = p.id LEFT JOIN menu m ON m.id = x.menu_id
              WHERE p.nama = $1 GROUP BY p.id`, [namaPaket]);
          if (!pk) throw E(400, 'Paket tidak ditemukan. Muat ulang halaman.');
          paket = pk;
        }
        let promo;
        if (kodePromo) [promo] = await q('SELECT kode AS c, tipe AS t, nilai AS v, hari AS h, aktif AS "on" FROM promo WHERE kode = $1', [kodePromo]);

        const h = hitungPesanan({ film: { harga: sh.harga }, jam: sh.jam, tgl: p.tgl, qty: kursi.length, paket, menu, cfg, tiers, promo });

        let k = null;
        for (let i = 0; i < 6 && !k; i++) {
          const cand = kodeAcak();
          const ins = await q(
            `INSERT INTO pesanan (kode, nama, film, show_id, tgl_tayang, jam, audi, kursi, qty, paket, isi, kanal, metode,
                                  subtotal, diskon, kode_promo, ppn_persen, ppn, total, harga_tiket, harga_makanan)
             VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8::text[],$9,$10,$11::text[],$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
             ON CONFLICT (kode) DO NOTHING RETURNING kode`,
            [cand, nama, sh.judul, sh.id, p.tgl, sh.jam, sh.audi, kursi, kursi.length, paket.n, paket.i, kanal, p.metode,
              h.subtotal, h.diskon, h.kodePromo, h.ppnPersen, h.ppn, h.total, h.hargaTiket, h.hargaMakanan]);
          if (ins.length) k = cand;
        }
        if (!k) throw E(500, 'Gagal membuat kode pesanan. Coba lagi.');

        const dapat = await q(
          `INSERT INTO kursi_terisi (show_id, tanggal, kursi, kode)
           SELECT $1::int, $2::date, unnest($3::text[]), $4
           ON CONFLICT DO NOTHING RETURNING kursi`, [sh.id, p.tgl, kursi, k]);
        if (dapat.length !== kursi.length) {
          const bentur = await q(
            `SELECT kursi FROM kursi_terisi
              WHERE show_id = $1 AND tanggal = $2::date AND kursi = ANY($3::text[]) AND kode <> $4`,
            [sh.id, p.tgl, kursi, k]);
          const ks = bentur.map((x) => x.kursi);
          throw E(409, 'Kursi ' + ks.join(', ') + ' baru saja dipesan orang lain. Pilih kursi lain.', { taken: ks });
        }
        return k;
      });

      const r = await S.ambilPesanan(db.query, kode);
      return { order: r.o };
    },
  },

  order_get: {
    role: null,
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) return { o: null, sale: null };
      const r = await S.ambilPesanan(db.query, kode);
      return r || { o: null, sale: null };
    },
  },

  order_cancel: {
    role: null,
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) throw E(400, 'Kode tidak valid.');
      await db.query(
        `WITH u AS (UPDATE pesanan SET status = 'batal', alasan = 'pelanggan' WHERE kode = $1 AND status = 'menunggu' RETURNING kode)
         DELETE FROM kursi_terisi WHERE kode IN (SELECT kode FROM u)`, [kode]);
      return (await S.ambilPesanan(db.query, kode)) || { o: null, sale: null };
    },
  },

  // ======================= KASIR (dan admin) =======================
  order_pay: {
    role: 'kasir',
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) throw E(400, 'Kode tidak valid.');
      const hasil = await db.tx(async (q) => {
        const [o] = await q('SELECT kode, status, total, metode FROM pesanan WHERE kode = $1 FOR UPDATE', [kode]);
        if (!o || o.status !== 'menunggu') {
          throw E(409, 'Pesanan ' + kode + ' sudah tidak menunggu pembayaran (dibatalkan atau kedaluwarsa).');
        }
        const m = METODE.includes(p.metode) ? p.metode : o.metode;
        const by = tentukanBayar(m, o.total, p.bayar);
        await q(
          `UPDATE pesanan SET status = 'lunas', paid_at = now(), metode_bayar = $2, bayar = $3, kembalian = $4 WHERE kode = $1`,
          [kode, m, by, by - o.total]);
        return { kode, metode: m, kembali: by - o.total };
      });
      return balasStaf(ctx, hasil);
    },
  },

  order_cancel_staff: {
    role: 'kasir',
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) throw E(400, 'Kode tidak valid.');
      const [r] = await db.query(
        `WITH u AS (UPDATE pesanan SET status = 'batal', alasan = 'staf' WHERE kode = $1 AND status = 'menunggu' RETURNING kode),
              d AS (DELETE FROM kursi_terisi WHERE kode IN (SELECT kode FROM u))
         SELECT count(*)::int AS n FROM u`, [kode]);
      return balasStaf(ctx, { dibatalkan: r.n > 0 });
    },
  },

  order_tunda: {
    role: 'kasir',
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) throw E(400, 'Kode tidak valid.');
      await db.query(`UPDATE pesanan SET antri_ts = now() WHERE kode = $1 AND status = 'menunggu'`, [kode]);
      return balasStaf(ctx);
    },
  },

  // ======================= ADMIN: film & jadwal =======================
  film_add: {
    role: 'admin',
    run: async (ctx, p) => {
      const judul = teks(p.judul, 80), genre = teks(p.genre, 40);
      const durasi = int(p.durasi), harga = int(p.harga), lama = int(p.lama), audi = int(p.audi);
      const mulai = tglValid(p.tgl_mulai) ? p.tgl_mulai : sekarang().tgl;
      if (!judul || !genre || !(durasi > 0) || !(harga > 0) || !(lama > 0)) {
        throw E(400, 'Lengkapi judul, genre, durasi, harga tiket, dan lama tayang film.');
      }
      if (durasi > 600 || lama > 365) throw E(400, 'Durasi maksimal 600 menit dan lama tayang maksimal 365 hari.');
      if (!(audi >= 0 && audi <= 4)) throw E(400, 'Audi tidak valid.');
      const poster = p.poster ? (posterValid(p.poster) ? p.poster : null) : null;
      if (p.poster && !poster) throw E(400, 'Poster tidak valid (harus gambar JPEG hasil kompres).');
      await db.query(
        `INSERT INTO film (judul, genre, durasi, audi, harga, tgl_mulai, tgl_selesai, poster, poster_diubah)
         VALUES ($1, $2, $3, $4, $5, $6::date, $6::date + ($7::int - 1), $8::text, CASE WHEN $8::text IS NULL THEN NULL ELSE now() END)`,
        [judul, genre, durasi, audi, harga, mulai, lama, poster]).catch(dup('Film sudah ada.'));
      return balasStaf(ctx);
    },
  },

  film_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('DELETE FROM film WHERE id = $1', [int(p.id)]);
      return balasStaf(ctx);
    },
  },

  film_harga: {
    role: 'admin',
    run: async (ctx, p) => {
      const v = int(p.harga);
      if (!(v > 0)) throw E(400, 'Harga tiket harus lebih dari 0.');
      await db.query('UPDATE film SET harga = $2 WHERE id = $1', [int(p.id), v]);
      return balasStaf(ctx);
    },
  },

  film_masa: {
    role: 'admin',
    run: async (ctx, p) => {
      const hari = int(p.hari);
      if (!tglValid(p.tgl_mulai) || !(hari > 0) || hari > 365) throw E(400, 'Isi tanggal mulai dan lama tayang (hari).');
      await db.query('UPDATE film SET tgl_mulai = $2::date, tgl_selesai = $2::date + ($3::int - 1) WHERE id = $1',
        [int(p.id), p.tgl_mulai, hari]);
      return balasStaf(ctx);
    },
  },

  film_audi: {
    role: 'admin',
    run: async (ctx, p) => {
      const audi = int(p.audi);
      if (!(audi >= 0 && audi <= 4)) throw E(400, 'Audi tidak valid.');
      await db.tx(async (q) => {
        const f = await filmById(q, int(p.id));
        const semua = await semuaTayangan(q);
        const lain = semua.filter((x) => x.film_id !== f.id && x.audi === audi);
        for (const x of semua.filter((z) => z.film_id === f.id)) {
          const c = lain.find((w) => bertabrakan(x.jam, f.durasi, w));
          if (c) throw E(409, 'Film tidak dipindah. ' + pesanBentrok(audi, f.judul, f.durasi, c));
        }
        await q('UPDATE film SET audi = $2 WHERE id = $1', [f.id, audi]);
      });
      return balasStaf(ctx);
    },
  },

  film_poster: {
    role: 'admin',
    run: async (ctx, p) => {
      if (p.data == null) {
        await db.query('UPDATE film SET poster = NULL, poster_diubah = now() WHERE id = $1', [int(p.id)]);
      } else {
        if (!posterValid(p.data)) throw E(400, 'Poster tidak valid (harus gambar JPEG hasil kompres).');
        await db.query('UPDATE film SET poster = $2, poster_diubah = now() WHERE id = $1', [int(p.id), p.data]);
      }
      return balasStaf(ctx);
    },
  },

  show_add: {
    role: 'admin',
    run: async (ctx, p) => {
      if (!jamValid(p.jam)) throw E(400, 'Pilih film dan jam tayang.');
      await db.tx(async (q) => {
        const f = await filmById(q, int(p.film));
        const c = (await semuaTayangan(q)).find((x) => x.audi === f.audi && bertabrakan(p.jam, f.durasi, x));
        if (c) throw E(409, pesanBentrok(f.audi, f.judul, f.durasi, c));
        await q('INSERT INTO tayangan (film_id, jam) VALUES ($1, $2)', [f.id, p.jam]);
      });
      return balasStaf(ctx);
    },
  },

  show_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('DELETE FROM tayangan WHERE id = $1', [int(p.id)]);
      return balasStaf(ctx);
    },
  },

  // ======================= ADMIN: makanan, paket =======================
  menu_add: {
    role: 'admin',
    run: async (ctx, p) => {
      const nama = bersih(p.nama, 40), harga = int(p.harga);
      if (!nama || !(harga >= 0)) throw E(400, 'Isi nama item dan harga.');
      await db.query('INSERT INTO menu (nama, harga) VALUES ($1, $2)', [nama, harga]).catch(dup('Item sudah ada.'));
      return balasStaf(ctx);
    },
  },

  menu_harga: {
    role: 'admin',
    run: async (ctx, p) => {
      const v = int(p.harga);
      if (!(v >= 0)) throw E(400, 'Harga tidak valid.');
      await db.query('UPDATE menu SET harga = $2 WHERE id = $1', [int(p.id), v]);
      return balasStaf(ctx);
    },
  },

  menu_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('DELETE FROM menu WHERE id = $1', [int(p.id)]);
      return balasStaf(ctx);
    },
  },

  paket_add: {
    role: 'admin',
    run: async (ctx, p) => {
      const nama = bersih(p.nama, 40);
      if (!nama) throw E(400, 'Isi nama paket.');
      if (nama.toLowerCase() === 'tiket saja') throw E(409, 'Nama paket sudah ada.');
      await db.query('INSERT INTO paket (nama) VALUES ($1)', [nama]).catch(dup('Nama paket sudah ada.'));
      return balasStaf(ctx);
    },
  },

  paket_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('DELETE FROM paket WHERE id = $1', [int(p.id)]);
      return balasStaf(ctx);
    },
  },

  paket_toggle: {
    role: 'admin',
    run: async (ctx, p) => {
      const a = int(p.paket), b = int(p.menu);
      await db.tx(async (q) => {
        const del = await q('DELETE FROM paket_isi WHERE paket_id = $1 AND menu_id = $2 RETURNING 1', [a, b]);
        if (!del.length) await q('INSERT INTO paket_isi (paket_id, menu_id) VALUES ($1, $2)', [a, b]);
      });
      return balasStaf(ctx);
    },
  },

  food_sell: {
    role: 'admin',
    run: async (ctx, p) => {
      if (!Array.isArray(p.items)) throw E(400, 'Pilih minimal satu item.');
      if (!METODE.includes(p.metode)) throw E(400, 'Metode pembayaran tidak valid.');
      const hasil = await db.tx(async (q) => {
        const { tiers, menu } = await muatHarga(q);
        const it = [];
        for (const x of p.items) {
          const qty = int(x && x.q);
          if (!(qty > 0)) continue;
          if (qty > 99) throw E(400, 'Jumlah per item maksimal 99.');
          const m = menu.find((z) => z.n === x.n);
          if (!m) throw E(400, 'Item "' + teks(x.n, 40) + '" tidak ada di menu. Muat ulang halaman.');
          it.push({ n: m.n, q: qty, h: m.h });
        }
        if (!it.length) throw E(400, 'Pilih minimal satu item.');
        const sb = it.reduce((t, x) => t + x.h * x.q, 0);
        const qtot = it.reduce((t, x) => t + x.q, 0);
        const pr = tarifPpn(tiers, sb / qtot);
        const px = Math.round(sb * pr);
        const amt = sb + px;
        const by = tentukanBayar(p.metode, amt, p.bayar);
        const kode = kodeAcak();
        await q(
          `INSERT INTO penjualan_makanan (kode, nama, items, qty, subtotal, ppn_persen, ppn, total, metode, bayar, kembalian)
           VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [kode, bersih(p.nama, 40) || 'Konter', JSON.stringify(it), qtot, sb, pr, px, amt, p.metode, by, by - amt]);
        return { kode, amt, kembali: by - amt };
      });
      return balasStaf(ctx, { penjualan: hasil });
    },
  },

  // ======================= ADMIN: promo, PPN, pengaturan =======================
  promo_add: {
    role: 'admin',
    run: async (ctx, p) => {
      const kode = bersih(p.kode, 30).toUpperCase().replace(/\s+/g, '');
      const tipe = p.tipe === 'n' ? 'n' : 'p', v = num(p.nilai), h = int(p.hari);
      if (!kode || !(v > 0) || (tipe === 'p' && v > 100) || !(h >= -1 && h <= 6)) {
        throw E(400, 'Isi kode dan nilai diskon yang valid (persen maksimal 100).');
      }
      await db.query('INSERT INTO promo (kode, tipe, nilai, hari, aktif) VALUES ($1, $2, $3, $4, TRUE)', [kode, tipe, v, h])
        .catch(dup('Kode promo sudah ada.'));
      return balasStaf(ctx);
    },
  },

  promo_toggle: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('UPDATE promo SET aktif = NOT aktif WHERE kode = $1', [bersih(p.kode, 30)]);
      return balasStaf(ctx);
    },
  },

  promo_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query('DELETE FROM promo WHERE kode = $1', [bersih(p.kode, 30)]);
      return balasStaf(ctx);
    },
  },

  ppn_set: {
    role: 'admin',
    run: async (ctx, p) => {
      const f = p.field, v = num(p.value);
      if ((f !== 'm' && f !== 'r') || !(v >= 0) || (f === 'r' && v > 100)) throw E(400, 'Nilai tidak valid.');
      await db.tx(async (q) => {
        const [t] = await q('SELECT id, min_harga FROM ppn_tingkat WHERE id = $1', [int(p.id)]);
        if (!t) throw E(404, 'Tingkat PPN tidak ditemukan. Muat ulang halaman.');
        if (f === 'r') {
          await q('UPDATE ppn_tingkat SET persen = $2 WHERE id = $1', [t.id, v]);
        } else {
          const [pertama] = await q('SELECT id FROM ppn_tingkat ORDER BY min_harga LIMIT 1');
          if (pertama.id === t.id) throw E(400, 'Batas awal tingkat pertama tidak bisa diubah.');
          if (!(v > 0) || !Number.isInteger(v)) throw E(400, 'Nilai tidak valid.');
          await q('UPDATE ppn_tingkat SET min_harga = $2 WHERE id = $1', [t.id, v]);
        }
      }).catch(dup('Batas harga itu sudah dipakai tingkat lain.'));
      return balasStaf(ctx);
    },
  },

  ppn_add: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query(
        `INSERT INTO ppn_tingkat (min_harga, persen)
         SELECT min_harga + 25000, persen FROM ppn_tingkat ORDER BY min_harga DESC LIMIT 1`);
      return balasStaf(ctx);
    },
  },

  ppn_del: {
    role: 'admin',
    run: async (ctx, p) => {
      await db.query(
        `DELETE FROM ppn_tingkat WHERE id = $1 AND id <> (SELECT id FROM ppn_tingkat ORDER BY min_harga LIMIT 1)`, [int(p.id)]);
      return balasStaf(ctx);
    },
  },

  cfg_set: {
    role: 'admin',
    run: async (ctx, p) => {
      if (p.field === 'jm') {
        if (!jamValid(p.value)) throw E(400, 'Jam tidak valid.');
        await db.query('UPDATE pengaturan SET jam_malam_mulai = $1 WHERE id = 1', [p.value]);
      } else if (p.field === 'wk' || p.field === 'ml') {
        const v = num(p.value);
        if (!(v >= 0 && v <= 200)) throw E(400, 'Persentase harus 0 sampai 200.');
        const kolom = p.field === 'wk' ? 'akhir_pekan_persen' : 'jam_malam_persen';
        await db.query(`UPDATE pengaturan SET ${kolom} = $1 WHERE id = 1`, [v]);
      } else {
        throw E(400, 'Pengaturan tidak dikenal.');
      }
      return balasStaf(ctx);
    },
  },

  // ======================= ADMIN: refund & reset =======================
  refund: {
    role: 'admin',
    run: async (ctx, p) => {
      const kode = String(p.kode || '').toUpperCase();
      if (!reKode.test(kode)) throw E(400, 'Kode tidak valid.');
      const [r] = await db.query(
        `WITH u AS (UPDATE pesanan SET refund = TRUE, refund_at = now()
                     WHERE kode = $1 AND status = 'lunas' AND NOT refund RETURNING kode, total),
              d AS (DELETE FROM kursi_terisi WHERE kode IN (SELECT kode FROM u))
         SELECT count(*)::int AS n, coalesce(max(total), 0)::int AS total FROM u`, [kode]);
      return balasStaf(ctx, { refund: { ok: r.n > 0, total: r.total } });
    },
  },

  reset: {
    role: 'admin',
    run: async (ctx) => {
      await db.tx(async (q) => {
        await q('DELETE FROM pesanan');            // kursi_terisi ikut terhapus (ON DELETE CASCADE)
        await q('DELETE FROM penjualan_makanan');
      });
      return balasStaf(ctx);
    },
  },
};

module.exports = { ACTIONS, kedaluwarsa };
