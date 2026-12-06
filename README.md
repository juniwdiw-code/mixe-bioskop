# Sistem Tiket Bioskop (Vercel + Neon)

Aplikasi pemesanan tiket bioskop: pelanggan memesan, kasir melunasi, admin mengelola film, jadwal, menu, promo, PPN, dan laporan.
Data disimpan di PostgreSQL (Neon); backend berupa satu fungsi serverless Vercel.

## Struktur

```
.
├─ api/rpc.js          satu-satunya endpoint (POST /api/rpc, GET /api/rpc?poster=ID)
├─ lib/                logika server: db, auth (PIN + token), harga, aksi, state
├─ db/
│  ├─ schema.sql       semua tabel
│  ├─ seed.sql         data awal (sama dengan data bawaan sistem lama)
│  └─ migrate.js       menjalankan schema/seed dari terminal
├─ public/index.html   tampilan (satu file)
├─ scripts/dev.js      server lokal
├─ test/smoke.js       uji otomatis API (tanpa database sungguhan)
├─ .env.example
└─ vercel.json
```

## Langkah deploy

1. **Neon**: buat project di neon.tech (pilih region Singapore). Buka **SQL Editor**, jalankan isi
   `db/schema.sql`, lalu `db/seed.sql`. Salin *connection string* (yang berakhiran `-pooler`).
   (Alternatif dari terminal: isi `.env`, lalu `npm install && npm run db:setup`.)
2. **GitHub**: upload seluruh folder ini (file `.env` tidak ikut karena ada di `.gitignore`).
3. **Vercel**: *Add New Project* → pilih repo → Framework "Other" → isi **Environment Variables**:
   `DATABASE_URL`, `ADMIN_PIN`, `KASIR_PIN`, `AUTH_SECRET`, `APP_TIMEZONE` (lihat `.env.example`) → Deploy.
4. Buka alamat Vercel. Panel kasir: `/#kasir`, panel admin: `/#admin` (atau tombol kecil "Tiket" / "Bioskop" di bawah halaman utama).

Mengganti PIN: ubah variabel di Vercel lalu **Redeploy**.

## Mencoba di komputer sendiri

```
npm install
cp .env.example .env     # isi DATABASE_URL dan PIN
npm run db:setup
npm run dev              # http://localhost:3000
npm test                 # uji API memakai Postgres in-memory
```

## Catatan

- Total harga, PPN, diskon, dan kursi dihitung/dikunci di server (kursi tidak bisa dobel booking).
- Pesanan yang tidak dibayar 15 menit otomatis batal dan kursinya dilepas.
- Layar kasir dan layar tunggu pelanggan memperbarui data tiap 3 detik (`POLL_MS` di `public/index.html`).
- Zona waktu seed.sql memakai `Asia/Makassar`; ubah jika bioskop di zona lain.
- `npm run db:reset` menghapus semua data lalu mengisi ulang seed.
