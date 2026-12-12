import pg from 'pg';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { importSales, parseSalesCsv } from './sales-csv.js';

// Pemakaian: npm run sales:import -- "<path>/penjualan_bulanan_asli.csv" [tahun]
// File data UMKM disimpan di luar repo.
const [file, yearArg = '2025'] = process.argv.slice(2);
const year = Number(yearArg);
if (!file || !Number.isInteger(year)) {
  console.error('Pemakaian: npm run sales:import -- <path penjualan_bulanan_asli.csv> [tahun]');
  process.exit(1);
}

const url = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL belum diisi di .env');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });

try {
  const rows = parseSalesCsv(readFileSync(resolve(file), 'utf8'));
  await client.connect();
  await client.query('BEGIN');
  const total = await importSales(client, rows, year);
  await client.query('COMMIT');
  console.log(`Rekap penjualan ${year} masuk: ${total} baris.`);
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Import gagal:', err.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
