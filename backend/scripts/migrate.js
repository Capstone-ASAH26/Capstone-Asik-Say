import pg from 'pg';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { applyMigrations } from './migrations.js';

const url = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL_DIRECT belum diisi di .env');
  process.exit(1);
}

const read = (name) => readFileSync(fileURLToPath(new URL(`../db/${name}`, import.meta.url)), 'utf8');

const client = new pg.Client({ connectionString: url });

try {
  await client.connect();
  const { rows } = await client.query("SELECT to_regclass('public.users') AS existing");

  if (rows[0].existing) {
    console.log('Skema sudah ada, dilewati.');
  } else {
    await client.query(read('schema.sql'));
    console.log('Skema dibuat.');
  }

  await client.query(read('seed.sql'));
  await applyMigrations(client, console.log);
  const { rows: count } = await client.query('SELECT count(*)::int AS total FROM categories');
  console.log(`Seed selesai. Jumlah kategori: ${count[0].total}`);
} catch (err) {
  console.error('Migrasi gagal:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
