import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { applyMigrations } from '../scripts/migrations.js';

// tes mengosongkan database, jadi hanya boleh ke database lokal
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL belum diisi. Contoh: postgresql://postgres:postgres@localhost:5433/stok_test');
const host = new URL(url).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) {
  throw new Error(`Tes hanya boleh ke database lokal, bukan ${host}.`);
}

process.env.DATABASE_URL = url;
process.env.JWT_SECRET = randomBytes(48).toString('base64url');
delete process.env.VERCEL;

const read = (name) => readFileSync(fileURLToPath(new URL(`../db/${name}`, import.meta.url)), 'utf8');

export async function resetDatabase() {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await client.query(read('schema.sql'));
    await client.query(read('seed.sql'));
    await applyMigrations(client);
    const { rows } = await client.query(
      `INSERT INTO users (username, password_hash, full_name, role) VALUES
         ('pemilik', 'x', 'Pemilik Toko', 'owner'),
         ('karyawan', 'x', 'Karyawan Satu', 'staff')
       RETURNING id, role, password_hash`,
    );
    return rows;
  } finally {
    await client.end();
  }
}

export async function startServer() {
  const { default: app } = await import('../src/app.js');
  const { pool } = await import('../src/db.js');
  const { signToken } = await import('../src/middleware/auth.js');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/v1`;

  const tokenFor = (user) => signToken(user);

  async function api(method, path, token, body) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token && { authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }

  return { api, base, tokenFor, pool, stop };
}
