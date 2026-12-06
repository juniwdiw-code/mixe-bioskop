-- =====================================================================
--  Data awal (sama dengan data bawaan SistemBioskop.html)
--  Aman dijalankan berulang kali: baris yang sudah ada tidak digandakan.
--  Setelah itu semua bisa ditambah / dihapus lewat panel admin.
-- =====================================================================

-- Film (masa tayang: mulai hari ini, 14 hari)
INSERT INTO film (judul, genre, durasi, audi, harga, tgl_mulai, tgl_selesai) VALUES
  ('Avengers',      'Action',    180, 3, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13),
  ('The Conjuring', 'Horror',    112, 1, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13),
  ('Toy Story',     'Animation', 100, 4, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13),
  ('Inception',     'Sci-Fi',    148, 2, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13),
  ('The Lion King', 'Animation',  88, 1, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13),
  ('Joker',         'Crime',     122, 4, 50000, (now() AT TIME ZONE 'Asia/Makassar')::date, (now() AT TIME ZONE 'Asia/Makassar')::date + 13)
ON CONFLICT DO NOTHING;

-- Jam tayang (audi mengikuti film)
INSERT INTO tayangan (film_id, jam)
SELECT f.id, t.jam FROM (VALUES
  ('Avengers',      '13:00'),
  ('Avengers',      '19:00'),
  ('The Conjuring', '16:00'),
  ('Toy Story',     '13:00'),
  ('Inception',     '19:00'),
  ('The Lion King', '13:00'),
  ('Joker',         '19:00')
) AS t(judul, jam) JOIN film f ON f.judul = t.judul
ON CONFLICT DO NOTHING;

-- Menu makanan & minuman
INSERT INTO menu (nama, harga) VALUES
  ('Popcorn', 20000),
  ('Minuman', 15000),
  ('Hotdog',  25000)
ON CONFLICT DO NOTHING;

-- Paket bundling
INSERT INTO paket (nama) VALUES
  ('Paket Popcorn'), ('Paket Minuman'), ('Paket Combo'), ('Paket Lengkap')
ON CONFLICT DO NOTHING;

INSERT INTO paket_isi (paket_id, menu_id)
SELECT p.id, m.id FROM (VALUES
  ('Paket Popcorn', 'Popcorn'),
  ('Paket Minuman', 'Minuman'),
  ('Paket Combo',   'Popcorn'),
  ('Paket Combo',   'Minuman'),
  ('Paket Lengkap', 'Popcorn'),
  ('Paket Lengkap', 'Hotdog'),
  ('Paket Lengkap', 'Minuman')
) AS x(paket, item) JOIN paket p ON p.nama = x.paket JOIN menu m ON m.nama = x.item
ON CONFLICT DO NOTHING;

-- Kode promo
INSERT INTO promo (kode, tipe, nilai, hari, aktif) VALUES
  ('PELAJAR', 'p', 10, -1, TRUE),
  ('SELASA',  'p', 15,  2, TRUE)
ON CONFLICT DO NOTHING;

-- Tarif PPN bertingkat (menurut harga per kursi)
INSERT INTO ppn_tingkat (min_harga, persen) VALUES
  (0, 2), (50000, 3), (75000, 4), (100000, 5)
ON CONFLICT DO NOTHING;

-- Pengaturan harga akhir pekan & jam malam
INSERT INTO pengaturan (id, akhir_pekan_persen, jam_malam_persen, jam_malam_mulai)
VALUES (1, 20, 10, '18:00')
ON CONFLICT DO NOTHING;
