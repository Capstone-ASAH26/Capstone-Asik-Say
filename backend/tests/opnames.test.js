import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { resetDatabase, startServer } from './helpers.js';

let api;
let stop;
let pool;
let owner;
let staff;
let sizes;
let productId;

before(async () => {
  const [ownerUser, staffUser] = await resetDatabase();
  const server = await startServer();
  ({ api, stop, pool } = server);
  owner = server.tokenFor(ownerUser);
  staff = server.tokenFor(staffUser);

  const created = await api('POST', '/products', owner, {
    category_id: 1,
    name: 'Kemeja Katun Parang Biru',
    source: 'own_production',
    variants: [
      { size_label: 'M', initial_stock: 5, min_stock: 2 },
      { size_label: 'L', initial_stock: 3, min_stock: 2 },
      { size_label: 'XL', initial_stock: 0, min_stock: 2 },
    ],
  });
  assert.equal(created.status, 201);
  productId = created.body.data.id;
  sizes = Object.fromEntries(created.body.data.variants.map((v) => [v.size_label, v.id]));
});

after(async () => {
  await stop();
});

const stockOf = async (variantId) =>
  (await pool.query('SELECT stock FROM variants WHERE id = $1', [variantId])).rows[0].stock;

describe('POST /stock-opnames', () => {
  test('karyawan tidak boleh', async () => {
    const res = await api('POST', '/stock-opnames', staff, { items: [{ variant_id: sizes.M, counted_stock: 5 }] });
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  test('tanpa token ditolak', async () => {
    const res = await api('POST', '/stock-opnames', null, { items: [] });
    assert.equal(res.status, 401);
  });

  test('isian salah ditolak', async () => {
    const empty = await api('POST', '/stock-opnames', owner, { items: [] });
    assert.equal(empty.status, 400);
    assert.equal(empty.body.error.code, 'VALIDATION_ERROR');

    const twice = await api('POST', '/stock-opnames', owner, {
      items: [
        { variant_id: sizes.M, counted_stock: 1 },
        { variant_id: sizes.M, counted_stock: 2 },
      ],
    });
    assert.equal(twice.status, 400);

    const negative = await api('POST', '/stock-opnames', owner, { items: [{ variant_id: sizes.M, counted_stock: -1 }] });
    assert.equal(negative.status, 400);
    assert.equal(negative.body.error.details[0].field, 'items[0].counted_stock');
  });

  test('ukuran tidak dikenal membatalkan semuanya', async () => {
    const res = await api('POST', '/stock-opnames', owner, {
      items: [
        { variant_id: sizes.L, counted_stock: 0 },
        { variant_id: 999999, counted_stock: 1 },
      ],
    });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.error.details, [{ field: 'items[1].variant_id', message: 'Ukuran tidak ditemukan.' }]);
    assert.equal(await stockOf(sizes.L), 3);
    const { rows } = await pool.query('SELECT count(*)::int AS total FROM stock_opnames');
    assert.equal(rows[0].total, 0);
  });

  test('selisih jadi catatan opname, yang sama tidak dicatat', async () => {
    const res = await api('POST', '/stock-opnames', owner, {
      note: 'Hitung rak kemeja',
      items: [
        { variant_id: sizes.M, counted_stock: 5 },
        { variant_id: sizes.L, counted_stock: 1 },
        { variant_id: sizes.XL, counted_stock: 2 },
      ],
    });
    assert.equal(res.status, 201);
    const data = res.body.data;
    assert.equal(data.item_count, 3);
    assert.equal(data.diff_count, 2);
    assert.equal(data.note, 'Hitung rak kemeja');
    assert.deepEqual(data.adjustments, [
      { variant_id: sizes.L, size_label: 'L', product_name: 'Kemeja Katun Parang Biru', stock_before: 3, counted_stock: 1, quantity_change: -2 },
      { variant_id: sizes.XL, size_label: 'XL', product_name: 'Kemeja Katun Parang Biru', stock_before: 0, counted_stock: 2, quantity_change: 2 },
    ]);

    assert.equal(await stockOf(sizes.M), 5);
    assert.equal(await stockOf(sizes.L), 1);
    assert.equal(await stockOf(sizes.XL), 2);

    const { rows } = await pool.query(
      `SELECT variant_id, type, reason, quantity_change, stock_before, stock_after, opname_id, batch_id, note
       FROM stock_movements WHERE type = 'opname' ORDER BY id`,
    );
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.opname_id === data.id && row.reason === 'opname_adjustment'));
    assert.equal(rows[0].batch_id, rows[1].batch_id);
    assert.equal(rows[0].note, 'Hitung rak kemeja');
    assert.deepEqual(
      rows.map((row) => [row.variant_id, row.quantity_change, row.stock_before, row.stock_after]),
      [
        [sizes.L, -2, 3, 1],
        [sizes.XL, 2, 0, 2],
      ],
    );
  });

  test('riwayat stok menampilkan catatan opname', async () => {
    const res = await api('GET', `/stock-movements?type=opname&variant_id=${sizes.L}`, staff);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].stock_after, 1);
  });

  test('catatan opname tidak bisa dibatalkan', async () => {
    const { rows } = await pool.query("SELECT id FROM stock_movements WHERE type = 'opname' LIMIT 1");
    const res = await api('POST', `/stock-movements/${rows[0].id}/reverse`, owner, {});
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'NOT_REVERSIBLE');
  });

  test('semua cocok tetap tersimpan tanpa catatan stok', async () => {
    const before = (await pool.query('SELECT count(*)::int AS total FROM stock_movements')).rows[0].total;
    const res = await api('POST', '/stock-opnames', owner, {
      note: '',
      items: [{ variant_id: sizes.M, counted_stock: 5 }],
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.diff_count, 0);
    assert.equal(res.body.data.note, null);
    assert.deepEqual(res.body.data.adjustments, []);
    const afterCount = (await pool.query('SELECT count(*)::int AS total FROM stock_movements')).rows[0].total;
    assert.equal(afterCount, before);
  });

  test('ukuran yang sudah dinonaktifkan tidak bisa dihitung', async () => {
    const added = await api('POST', `/products/${productId}/variants`, owner, { size_label: 'XXL' });
    assert.equal(added.status, 201);
    const removed = await api('DELETE', `/variants/${added.body.data.id}`, owner);
    assert.equal(removed.status, 204);

    const res = await api('POST', '/stock-opnames', owner, { items: [{ variant_id: added.body.data.id, counted_stock: 1 }] });
    assert.equal(res.status, 400);
  });
});

describe('GET /stock-opnames', () => {
  test('karyawan tidak boleh', async () => {
    const res = await api('GET', '/stock-opnames', staff);
    assert.equal(res.status, 403);
  });

  test('urut dari yang terbaru dengan halaman', async () => {
    const res = await api('GET', '/stock-opnames?limit=1', owner);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.meta, { page: 1, limit: 1, total: 2 });
    assert.equal(res.body.data.length, 1);
    const [latest] = res.body.data;
    assert.deepEqual(Object.keys(latest).sort(), ['created_at', 'created_by', 'diff_count', 'id', 'item_count', 'note']);
    assert.equal(latest.diff_count, 0);
    assert.equal(latest.created_by, 'Pemilik Toko');

    const second = await api('GET', '/stock-opnames?limit=1&page=2', owner);
    assert.equal(second.body.data[0].note, 'Hitung rak kemeja');
    assert.ok(second.body.data[0].id < latest.id);
  });

  test('halaman tidak valid ditolak', async () => {
    const res = await api('GET', '/stock-opnames?limit=500', owner);
    assert.equal(res.status, 400);
  });
});
