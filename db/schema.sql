-- =====================================================================
--  Skema database Sistem Tiket Bioskop (PostgreSQL / Neon)
--  Aman dijalankan berulang kali (CREATE ... IF NOT EXISTS).
-- =====================================================================

-- ---------- Master data (dikelola admin) -----------------------------

CREATE TABLE IF NOT EXISTS film (
  id              SERIAL PRIMARY KEY,
  judul           TEXT        NOT NULL,
  genre           TEXT        NOT NULL,
  durasi          INTEGER     NOT NULL CHECK (durasi > 0),          -- menit
  audi            INTEGER     NOT NULL DEFAULT 0 CHECK (audi BETWEEN 0 AND 4), -- 0 = Audi 1 ... 4 = Audi 5
  harga           INTEGER     NOT NULL CHECK (harga > 0),           -- harga dasar tiket (Rp)
  tgl_mulai       DATE        NOT NULL,
  tgl_selesai     DATE        NOT NULL,
  poster          TEXT,                                             -- data URL JPEG (opsional)
  poster_diubah   TIMESTAMPTZ,
  dibuat          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (tgl_selesai >= tgl_mulai)
);
CREATE UNIQUE INDEX IF NOT EXISTS film_judul_uq ON film (lower(judul));

CREATE TABLE IF NOT EXISTS tayangan (          -- jam tayang per film (audi mengikuti film)
  id        SERIAL PRIMARY KEY,
  film_id   INTEGER NOT NULL REFERENCES film(id) ON DELETE CASCADE,
  jam       TEXT    NOT NULL CHECK (jam ~ '^[0-2][0-9]:[0-5][0-9]$'),
  UNIQUE (film_id, jam)
);

CREATE TABLE IF NOT EXISTS menu (              -- makanan & minuman
  id     SERIAL PRIMARY KEY,
  nama   TEXT    NOT NULL,
  harga  INTEGER NOT NULL CHECK (harga >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS menu_nama_uq ON menu (lower(nama));

CREATE TABLE IF NOT EXISTS paket (             -- paket bundling ("Tiket Saja" selalu ada di aplikasi)
  id    SERIAL PRIMARY KEY,
  nama  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS paket_nama_uq ON paket (lower(nama));

CREATE TABLE IF NOT EXISTS paket_isi (         -- isi paket
  paket_id INTEGER NOT NULL REFERENCES paket(id) ON DELETE CASCADE,
  menu_id  INTEGER NOT NULL REFERENCES menu(id)  ON DELETE CASCADE,
  PRIMARY KEY (paket_id, menu_id)
);

CREATE TABLE IF NOT EXISTS promo (
  kode   TEXT PRIMARY KEY,                     -- huruf besar, tanpa spasi
  tipe   TEXT NOT NULL CHECK (tipe IN ('p','n')),  -- p = persen, n = potongan rupiah
  nilai  DOUBLE PRECISION NOT NULL CHECK (nilai > 0),
  hari   INTEGER NOT NULL DEFAULT -1 CHECK (hari BETWEEN -1 AND 6), -- -1 = setiap hari, 0 = Minggu ... 6 = Sabtu
  aktif  BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS ppn_tingkat (       -- tarif PPN bertingkat menurut harga per kursi
  id          SERIAL PRIMARY KEY,
  min_harga   INTEGER NOT NULL UNIQUE CHECK (min_harga >= 0),
  persen      DOUBLE PRECISION NOT NULL CHECK (persen BETWEEN 0 AND 100)
);

CREATE TABLE IF NOT EXISTS pengaturan (        -- satu baris saja
  id                    INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  akhir_pekan_persen    DOUBLE PRECISION NOT NULL DEFAULT 20 CHECK (akhir_pekan_persen BETWEEN 0 AND 200),
  jam_malam_persen      DOUBLE PRECISION NOT NULL DEFAULT 10 CHECK (jam_malam_persen BETWEEN 0 AND 200),
  jam_malam_mulai       TEXT NOT NULL DEFAULT '18:00' CHECK (jam_malam_mulai ~ '^[0-2][0-9]:[0-5][0-9]$')
);

-- ---------- Transaksi ------------------------------------------------

CREATE TABLE IF NOT EXISTS pesanan (           -- satu baris per pesanan; status 'lunas' = penjualan
  kode            TEXT PRIMARY KEY,            -- kode 8 karakter yang dilihat pelanggan
  status          TEXT NOT NULL DEFAULT 'menunggu' CHECK (status IN ('menunggu','lunas','batal')),
  alasan          TEXT NOT NULL DEFAULT '',    -- alasan batal: kedaluwarsa | pelanggan | staf
  nama            TEXT NOT NULL,
  film            TEXT NOT NULL,               -- salinan judul (riwayat tetap utuh walau film dihapus)
  show_id         INTEGER NOT NULL,            -- id tayangan saat dipesan
  tgl_tayang      DATE    NOT NULL,
  jam             TEXT    NOT NULL,
  audi            INTEGER NOT NULL CHECK (audi BETWEEN 0 AND 4),
  kursi           TEXT[]  NOT NULL,
  qty             INTEGER NOT NULL CHECK (qty > 0),
  paket           TEXT    NOT NULL,
  isi             TEXT[]  NOT NULL DEFAULT '{}',   -- isi paket saat dipesan
  kanal           TEXT    NOT NULL DEFAULT 'Kasir' CHECK (kanal IN ('Kasir','Aplikasi')),
  metode          TEXT    NOT NULL,            -- metode yang dipilih pelanggan
  subtotal        INTEGER NOT NULL,
  diskon          INTEGER NOT NULL DEFAULT 0,
  kode_promo      TEXT    NOT NULL DEFAULT '',
  ppn_persen      DOUBLE PRECISION NOT NULL DEFAULT 0,   -- 0.03 = 3%
  ppn             INTEGER NOT NULL DEFAULT 0,
  total           INTEGER NOT NULL,
  harga_tiket     INTEGER NOT NULL DEFAULT 0,  -- porsi tiket dalam subtotal (setelah diskon)
  harga_makanan   INTEGER NOT NULL DEFAULT 0,  -- porsi makanan/minuman dalam subtotal
  dibuat          TIMESTAMPTZ NOT NULL DEFAULT now(),
  antri_ts        TIMESTAMPTZ,                 -- diisi saat kasir "tunda ke belakang"
  paid_at         TIMESTAMPTZ,
  metode_bayar    TEXT,                        -- metode yang benar-benar dipakai saat lunas
  bayar           INTEGER,
  kembalian       INTEGER,
  refund          BOOLEAN NOT NULL DEFAULT FALSE,
  refund_at       TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS pesanan_status_idx ON pesanan (status);
CREATE INDEX IF NOT EXISTS pesanan_paid_idx   ON pesanan (paid_at);

CREATE TABLE IF NOT EXISTS kursi_terisi (      -- kunci kursi; UNIQUE mencegah dobel booking
  show_id  INTEGER NOT NULL,
  tanggal  DATE    NOT NULL,
  kursi    TEXT    NOT NULL,
  kode     TEXT    NOT NULL REFERENCES pesanan(kode) ON DELETE CASCADE,
  PRIMARY KEY (show_id, tanggal, kursi)
);

CREATE TABLE IF NOT EXISTS penjualan_makanan ( -- jual makanan di konter tanpa tiket
  kode        TEXT PRIMARY KEY,
  nama        TEXT NOT NULL DEFAULT 'Konter',
  waktu       TIMESTAMPTZ NOT NULL DEFAULT now(),
  items       JSONB   NOT NULL,                -- [{n, q, h}]
  qty         INTEGER NOT NULL,
  subtotal    INTEGER NOT NULL,
  ppn_persen  DOUBLE PRECISION NOT NULL DEFAULT 0,
  ppn         INTEGER NOT NULL DEFAULT 0,
  total       INTEGER NOT NULL,
  metode      TEXT NOT NULL,
  bayar       INTEGER NOT NULL,
  kembalian   INTEGER NOT NULL DEFAULT 0
);

-- ---------- Keamanan -------------------------------------------------

CREATE TABLE IF NOT EXISTS login_gagal (       -- pembatasan percobaan PIN
  id     BIGSERIAL PRIMARY KEY,
  ip     TEXT NOT NULL,
  peran  TEXT NOT NULL,
  waktu  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_gagal_ip_idx ON login_gagal (ip, waktu);
