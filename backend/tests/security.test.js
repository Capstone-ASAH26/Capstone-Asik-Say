import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { resetDatabase, startServer } from './helpers.js';

let api;
let base;
let stop;
let pool;
let tokenFor;
let owner;
let staff;
let ownerUser;

before(async () => {
  const users = await resetDatabase();
  [ownerUser] = users;
  const server = await startServer();
  ({ api, base, stop, pool, tokenFor } = server);
  owner = tokenFor(users[0]);
  staff = tokenFor(users[1]);
});

after(async () => {
  await stop();
});

const raw = (path, body, contentType) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': contentType }, body });

describe('token', () => {
  test('token palsu, alg none, dan kedaluwarsa ditolak', async () => {
    const forged = jwt.sign({ sub: ownerUser.id, role: 'owner' }, 'x'.repeat(48), { algorithm: 'HS256' });
    const none = jwt.sign({ sub: ownerUser.id, role: 'owner' }, null, { algorithm: 'none' });
    const expired = jwt.sign(
      { sub: ownerUser.id, role: 'owner', exp: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET,
      { algorithm: 'HS256' },
    );
    for (const token of [forged, none, expired, 'abc']) {
      assert.equal((await api('GET', '/auth/me', token)).status, 401);
    }
  });

  test('token tanpa penanda password ditolak', async () => {
    const old = jwt.sign({ sub: ownerUser.id, role: 'owner' }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    assert.equal((await api('GET', '/auth/me', old)).status, 401);
  });

  test('ganti password membuat token lama tidak berlaku', async () => {
    const created = await api('POST', '/users', owner, {
      username: 'kasir',
      full_name: 'Kasir Dua',
      password: 'rahasia-lama-1',
      role: 'staff',
    });
    assert.equal(created.status, 201);

    const login = await api('POST', '/auth/login', null, { username: 'kasir', password: 'rahasia-lama-1' });
    assert.equal(login.status, 200);
    const oldToken = login.body.data.token;
    const me = await api('GET', '/auth/me', oldToken);
    assert.equal(me.status, 200);
    assert.equal(me.body.data.password_hash, undefined);

    const changed = await api('PATCH', `/users/${created.body.data.id}`, owner, { password: 'rahasia-baru-2' });
    assert.equal(changed.status, 200);
    assert.equal((await api('GET', '/auth/me', oldToken)).status, 401);

    const relogin = await api('POST', '/auth/login', null, { username: 'kasir', password: 'rahasia-baru-2' });
    assert.equal((await api('GET', '/auth/me', relogin.body.data.token)).status, 200);
  });

  test('akun nonaktif langsung tertolak', async () => {
    const { rows } = await pool.query("SELECT id FROM users WHERE username = 'kasir'");
    const login = await api('POST', '/auth/login', null, { username: 'kasir', password: 'rahasia-baru-2' });
    await api('PATCH', `/users/${rows[0].id}`, owner, { is_active: false });
    assert.equal((await api('GET', '/auth/me', login.body.data.token)).status, 401);
  });
});

describe('peran', () => {
  test('karyawan tidak bisa membuka fitur pemilik', async () => {
    const ownerOnly = [
      ['GET', '/users'],
      ['POST', '/users', {}],
      ['PATCH', '/users/1', { full_name: 'X' }],
      ['POST', '/suppliers', { name: 'X' }],
      ['PATCH', '/suppliers/1', { name: 'X' }],
      ['POST', '/products', {}],
      ['PATCH', '/products/1', { name: 'X' }],
      ['DELETE', '/products/1'],
      ['POST', '/products/1/variants', {}],
      ['PATCH', '/variants/1', { min_stock: 1 }],
      ['DELETE', '/variants/1'],
      ['POST', '/stock-movements/1/reverse', {}],
      ['POST', '/stock-opnames', {}],
      ['GET', '/stock-opnames'],
    ];
    for (const [method, path, body] of ownerOnly) {
      const res = await api(method, path, staff, body);
      assert.equal(res.status, 403, `${method} ${path}`);
    }
  });

  test('karyawan tetap bisa fitur hariannya', async () => {
    for (const path of ['/products', '/stock-movements', '/categories', '/suppliers', '/dashboard/summary', '/dashboard/low-stock']) {
      assert.equal((await api('GET', path, staff)).status, 200, path);
    }
  });
});

describe('input', () => {
  test('field di luar kontrak ditolak', async () => {
    const res = await api('POST', '/products', owner, {
      category_id: 1,
      name: 'Tes',
      source: 'own_production',
      is_active: false,
      variants: [{ size_label: 'M', stock: 99 }],
    });
    assert.equal(res.status, 400);
    const fields = res.body.error.details.map((d) => d.field).sort();
    assert.deepEqual(fields, ['is_active', 'variants[0].stock']);
  });

  test('karyawan tidak bisa menaikkan perannya sendiri', async () => {
    const res = await api('PATCH', '/auth/me', staff, { role: 'owner' });
    assert.equal(res.status, 404);
  });

  test('kata pencarian diperlakukan sebagai teks', async () => {
    const res = await api('GET', `/products?q=${encodeURIComponent("' OR 1=1 -- %_")}`, staff);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, []);
  });

  test('isi terlalu besar dibalas 413, bukan 500', async () => {
    const res = await raw('/auth/login', JSON.stringify({ username: 'x'.repeat(200_000) }), 'application/json');
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error.code, 'VALIDATION_ERROR');
  });

  test('charset aneh dibalas 4xx, bukan 500', async () => {
    const res = await raw('/auth/login', '{}', 'application/json; charset=klingon');
    assert.equal(res.status, 415);
  });

  test('JSON rusak dibalas 400 tanpa detail server', async () => {
    const res = await raw('/auth/login', '{"username":', 'application/json');
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.deepEqual(body, { error: { code: 'VALIDATION_ERROR', message: 'Format JSON tidak valid.' } });
  });
});

describe('header', () => {
  test('header keamanan dan tanpa cache untuk data', async () => {
    const res = await fetch(`${base}/products`, { headers: { authorization: `Bearer ${owner}` } });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-powered-by'), null);
  });
});

describe('login', () => {
  test('dibatasi per IP, header X-Forwarded-For tidak dipercaya di luar Vercel', async () => {
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${i}` },
        body: JSON.stringify({ username: 'pemilik', password: 'salah-salah' }),
      });
      assert.equal(res.status, 401);
    }
    const blocked = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.9.9' },
      body: JSON.stringify({ username: 'pemilik', password: 'salah-salah' }),
    });
    assert.equal(blocked.status, 429);
  });
});
