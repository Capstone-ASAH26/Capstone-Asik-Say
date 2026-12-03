import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { resetDatabase, startServer } from './helpers.js';

let api;
let stop;
let pool;
let owner;
let staff;
let ownerId;
const a = {};
const b = {};

async function createProduct(name, variants) {
  const res = await api('POST', '/products', owner, { category_id: 1, name, source: 'own_production', variants });
  assert.equal(res.status, 201);
  return res.body.data;
}

async function move(direction, reason, variantId, quantity) {
  const res = await api('POST', '/stock-movements', staff, {
    direction,
    reason,
    items: [{ variant_id: variantId, quantity }],
  });
  assert.equal(res.status, 201);
  return res.body.data.movements[0].id;
}

// catatan lama ditulis langsung supaya tanggalnya bisa diatur
async function oldMovement(variantId, type, reason, change, daysAgo) {
  await pool.query(
    `INSERT INTO stock_movements
       (variant_id, type, reason, quantity_change, stock_before, stock_after, batch_id, created_by, created_at)
     VALUES ($1, $2, $3, $4, 20, 20 + $4, $5, $6, now() - make_interval(days => $7))`,
    [variantId, type, reason, change, randomUUID(), ownerId, daysAgo],
  );
}

before(async () => {
  const [ownerUser, staffUser] = await resetDatabase();
  ownerId = ownerUser.id;
  const server = await startServer();
  ({ api, stop, pool } = server);
  owner = server.tokenFor(ownerUser);
  staff = server.tokenFor(staffUser);

  const productA = await createProduct('Kemeja Katun Parang Biru', [
    { size_label: 'M', initial_stock: 5, min_stock: 2 },
    { size_label: 'L', initial_stock: 1, min_stock: 2 },
    { size_label: 'XL', initial_stock: 0, min_stock: 2 },
    { size_label: 'XXL', initial_stock: 2, min_stock: 2 },
  ]);
  Object.assign(a, Object.fromEntries(productA.variants.map((v) => [v.size_label, v.id])), { id: productA.id });

  const productB = await createProduct('Blus Sogan', [
    { size_label: 'S', initial_stock: 1, min_stock: 4 },
    { size_label: 'M', initial_stock: 0, min_stock: 0 },
  ]);
  Object.assign(b, Object.fromEntries(productB.variants.map((v) => [v.size_label, v.id])), { id: productB.id });

  const productC = await createProduct('Sarung Lama', [{ size_label: 'ALL', initial_stock: 0, min_stock: 3 }]);
  assert.equal((await api('DELETE', `/products/${productC.id}`, owner)).status, 204);

  // hari ini: masuk 4, keluar 3 + 1, sisanya dibatalkan
  await move('in', 'from_supplier', a.M, 4);
  await move('out', 'sold_store', a.M, 3);
  await move('out', 'damaged', a.M, 1);
  const reversedOut = await move('out', 'sold_tiktok', a.M, 2);
  const reversedIn = await move('in', 'other_in', a.XXL, 1);
  for (const id of [reversedOut, reversedIn]) {
    assert.equal((await api('POST', `/stock-movements/${id}/reverse`, owner, {})).status, 201);
  }

  await oldMovement(a.M, 'in', 'from_production', 6, 2);
  await oldMovement(a.M, 'out', 'sold_order', -2, 10);
  await oldMovement(a.M, 'out', 'sold_store', -7, 40);
});

after(async () => {
  await stop();
});

describe('GET /dashboard/summary', () => {
  test('tanpa token ditolak', async () => {
    assert.equal((await api('GET', '/dashboard/summary')).status, 401);
  });

  test('ringkasan stok, gerak hari ini, dan penjualan 30 hari', async () => {
    const res = await api('GET', '/dashboard/summary', staff);
    assert.equal(res.status, 200);
    const { last_movement_at: lastMovementAt, ...rest } = res.body.data;
    assert.deepEqual(rest, {
      product_count: 2,
      variant_count: 6,
      total_units: 9,
      out_of_stock_count: 2,
      low_stock_count: 2,
      today: { units_in: 4, units_out: 4 },
      units_sold_last_30_days: 5,
    });
    assert.ok(Math.abs(Date.parse(lastMovementAt) - Date.now()) < 60_000);
  });
});

describe('GET /dashboard/low-stock', () => {
  test('habis dulu, lalu sisa paling sedikit dibanding batas minimum', async () => {
    const res = await api('GET', '/dashboard/low-stock', staff);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.map((row) => [row.variant_id, row.status]),
      [
        [a.XL, 'out'],
        [b.M, 'out'],
        [b.S, 'low'],
        [a.L, 'low'],
      ],
    );
    assert.deepEqual(res.body.data[3], {
      variant_id: a.L,
      product_id: a.id,
      product_name: 'Kemeja Katun Parang Biru',
      size_label: 'L',
      stock: 1,
      min_stock: 2,
      status: 'low',
      location: null,
    });
  });

  test('stok sama dengan batas minimum tidak masuk daftar', async () => {
    const res = await api('GET', '/dashboard/low-stock', owner);
    assert.ok(!res.body.data.some((row) => row.variant_id === a.XXL || row.variant_id === a.M));
  });

  test('limit dipakai dan divalidasi', async () => {
    const res = await api('GET', '/dashboard/low-stock?limit=2', staff);
    assert.equal(res.body.data.length, 2);
    assert.equal((await api('GET', '/dashboard/low-stock?limit=0', staff)).status, 400);
    assert.equal((await api('GET', '/dashboard/low-stock?limit=101', staff)).status, 400);
  });
});
