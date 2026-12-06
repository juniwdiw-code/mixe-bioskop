// Menjalankan schema.sql / seed.sql ke database Neon.
//   npm run db:setup   -> buat tabel + isi data awal (aman diulang)
//   npm run db:schema  -> hanya buat tabel
//   npm run db:seed    -> hanya isi data awal
//   npm run db:reset   -> HAPUS SEMUA tabel lalu buat ulang + seed (data hilang!)
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const baca = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const DROP = `DROP TABLE IF EXISTS login_gagal, penjualan_makanan, kursi_terisi, pesanan, pengaturan,
  ppn_tingkat, promo, paket_isi, paket, menu, tayangan, film CASCADE;`;

(async () => {
  const mode = process.argv[2] || 'setup';
  if (!process.env.DATABASE_URL) { console.error('DATABASE_URL belum diatur (isi file .env).'); process.exit(1); }
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    if (mode === 'reset') { await c.query(DROP); console.log('Semua tabel dihapus.'); }
    if (['setup', 'schema', 'reset'].includes(mode)) { await c.query(baca('schema.sql')); console.log('Skema siap.'); }
    if (['setup', 'seed', 'reset'].includes(mode)) { await c.query(baca('seed.sql')); console.log('Data awal terisi.'); }
    if (!['setup', 'schema', 'seed', 'reset'].includes(mode)) console.error('Mode tidak dikenal:', mode);
  } finally { await c.end(); }
})().catch((e) => { console.error(e.message); process.exit(1); });
