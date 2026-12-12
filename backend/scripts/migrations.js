import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// urutan tetap, file baru ditambah di akhir
export const MIGRATIONS = ['reorder'];

const read = (name) => readFileSync(fileURLToPath(new URL(`../db/migrations/${name}.sql`, import.meta.url)), 'utf8');

export async function applyMigrations(client, log = () => {}) {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name       TEXT PRIMARY KEY,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  );
  const { rows } = await client.query('SELECT name FROM schema_migrations');
  const done = new Set(rows.map((row) => row.name));

  for (const name of MIGRATIONS) {
    if (done.has(name)) continue;
    // file migrasi punya BEGIN/COMMIT sendiri, pencatatan dibuat setelahnya
    await client.query(read(name));
    await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    log(`Migrasi ${name} dijalankan.`);
  }
}
