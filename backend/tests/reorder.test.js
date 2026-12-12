import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { resetDatabase, startServer } from './helpers.js';
import { computeReorder, roundHalfEven, splitBySize } from '../src/reorder.js';

const PRIA = [
  ['S', 0.04], ['M', 0.10], ['L', 0.17], ['XL', 0.28], ['XXL', 0.23], ['3XL', 0.09],
  ['4XL', 0.04], ['5XL', 0.03], ['6XL', 0.010, true], ['7XL', 0.006, true], ['8XL', 0.004, true],
].map(([size, share, orderOnly = false]) => ({ size_label: size, share, is_order_only: orderOnly }));

describe('rumus', () => {
  test('pembulatan sama dengan round() Python', () => {
    assert.equal(roundHalfEven(2.675, 2), 2.67);
    assert.equal(roundHalfEven(0.125, 2), 0.12);
    assert.equal(roundHalfEven(0.375, 2), 0.38);
    assert.equal(roundHalfEven(105.98, 1), 106);
    assert.equal(roundHalfEven(2.5), 2);
    assert.equal(roundHalfEven(3.5), 4);
  });

  test('supplier dibulatkan ke kelipatan minimal pesanan', () => {
    const r = computeReorder({ dailyAvg: 3, stock: 10, source: 'supplier', leadTimeDays: 14, minOrderQty: 20 });
    // SS = 1,65 x akar(42) = 10,69; ROP = 52,69; target = 63 + 10,69
    assert.equal(r.safety_stock, 10.7);
    assert.equal(r.reorder_point, 52.7);
    assert.equal(r.min_stock, 53);
    assert.equal(r.target_stock, 73.7);
    assert.equal(r.status, 'low');
    assert.equal(r.need_qty, 64);
    assert.equal(r.suggested_qty, 80);
    assert.equal(r.rounded_to_moq, true);
    assert.equal(r.note, 'dibulatkan ke kelipatan minimal pesanan 20 pcs');
  });

  test('produksi sendiri dibatasi kapasitas selama lead time', () => {
    const r = computeReorder({ dailyAvg: 10, stock: 0, source: 'own_production', leadTimeDays: 7, weeklyCapacity: 50 });
    assert.equal(r.min_stock, 84);
    assert.equal(r.need_qty, 154);
    assert.equal(r.suggested_qty, 50);
    assert.equal(r.production_capacity, 50);
    assert.equal(r.carry_over_qty, 104);
    assert.equal(r.note, 'melebihi kapasitas 50 pcs; sisa 104 pcs untuk produksi berikutnya');

    const twoWeeks = computeReorder({ dailyAvg: 10, stock: 0, source: 'own_production', leadTimeDays: 10, weeklyCapacity: 50 });
    assert.equal(twoWeeks.production_capacity, 100);
  });

  test('batas minimum dari pemilik: stok sama dengan batas masih aman', () => {
    const base = { dailyAvg: 1, source: 'supplier', leadTimeDays: 7, minStockOverride: 10 };
    assert.equal(computeReorder({ ...base, stock: 11 }).status, 'safe');
    assert.equal(computeReorder({ ...base, stock: 10 }).status, 'safe');
    const low = computeReorder({ ...base, stock: 9 });
    assert.equal(low.status, 'low');
    assert.ok(low.suggested_qty > 0);
  });

  test('tanpa penjualan tidak ada saran', () => {
    const r = computeReorder({ dailyAvg: 0, stock: 0, source: 'supplier', leadTimeDays: 14, minOrderQty: 20 });
    assert.equal(r.min_stock, 0);
    assert.equal(r.status, 'safe');
    assert.equal(r.suggested_qty, 0);
  });

  test('pembagian per ukuran pas totalnya dan ukuran pesanan 0', () => {
    for (const total of [0, 1, 7, 100, 157]) {
      const split = splitBySize(total, PRIA);
      assert.equal(split.reduce((sum, s) => sum + s.qty, 0), total);
      assert.deepEqual(split.filter((s) => ['6XL', '7XL', '8XL'].includes(s.size_label)).map((s) => s.qty), [0, 0, 0]);
    }
  });
});

describe('endpoint', () => {
  let api;
  let stop;
  let pool;
  let owner;
  let staff;
  const cat = {};
  const hem = {};

  async function createProduct(categoryId, name, source, variants) {
    const res = await api('POST', '/products', owner, { category_id: categoryId, name, source, variants });
    assert.equal(res.status, 201);
    return res.body.data;
  }

  async function sell(reason, variantId, quantity) {
    const res = await api('POST', '/stock-movements', staff, { direction: 'out', reason, items: [{ variant_id: variantId, quantity }] });
    assert.equal(res.status, 201);
    return res.body.data.movements[0].id;
  }

  before(async () => {
    const [ownerUser, staffUser] = await resetDatabase();
    const server = await startServer();
    ({ api, stop, pool } = server);
    owner = server.tokenFor(ownerUser);
    staff = server.tokenFor(staffUser);

    const { body } = await api('GET', '/categories', owner);
    for (const c of body.data) cat[c.code] = c.id;

    // angka rekayasa untuk tes, bukan data toko
    await pool.query(
      `INSERT INTO monthly_sales (category_id, year, month, units_sold, open_days) VALUES ($1, 2025, 7, 300, 30)`,
      [cat.hem_katun],
    );

    const p1 = await createProduct(cat.hem_katun, 'Hem Katun Parang', 'own_production', [
      { size_label: 'M', initial_stock: 10 },
      { size_label: 'XL', initial_stock: 12 },
      { size_label: '2XL', initial_stock: 5 },
    ]);
    const p2 = await createProduct(cat.hem_katun, 'Hem Katun Kawung', 'own_production', [
      { size_label: 'XL', initial_stock: 3 },
    ]);
    Object.assign(hem, { p1, p2 });

    await createProduct(cat.daster, 'Daster Sido Mukti', 'supplier', [{ size_label: 'M', initial_stock: 4 }]);
    const tunik = await createProduct(cat.tunik_katun, 'Tunik Katun Sekar', 'supplier', [{ size_label: 'L', initial_stock: 20 }]);
    await sell('sold_store', tunik.variants[0].id, 6);
    await sell('sold_tiktok', tunik.variants[0].id, 3);
    const reversed = await sell('sold_order', tunik.variants[0].id, 2);
    const rev = await api('POST', `/stock-movements/${reversed}/reverse`, owner, {});
    assert.equal(rev.status, 201);
  });

  after(() => stop());

  test('saran per kategori dari rekap bulan yang sama', async () => {
    assert.equal((await api('GET', '/reorder-suggestions', staff)).status, 403);
    const res = await api('GET', `/reorder-suggestions?month=7&category_id=${cat.hem_katun}`, owner);
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.month, 7);
    assert.match(res.body.meta.data_label, /ASUMSI/);
    const [item] = res.body.data;

    const expected = computeReorder({ dailyAvg: 10, stock: 30, source: 'own_production', leadTimeDays: 7, weeklyCapacity: 100 });
    assert.equal(item.stock, 30);
    assert.equal(item.reference.daily_avg_source, 'sales_recap');
    assert.equal(item.reference.year, 2025);
    assert.equal(item.params.is_assumption, true);
    for (const key of ['daily_avg', 'safety_stock', 'reorder_point', 'min_stock', 'target_stock', 'status', 'need_qty', 'suggested_qty', 'note']) {
      assert.equal(item[key], expected[key], key);
    }
    assert.equal(item.suggested_qty, 100);
    assert.equal(item.carry_over_qty, 24);

    assert.equal(item.per_size.reduce((sum, s) => sum + s.suggested_qty, 0), item.suggested_qty);
    assert.equal(item.per_size.reduce((sum, s) => sum + s.suggested_min_stock, 0), item.min_stock);
    const bySize = Object.fromEntries(item.per_size.map((s) => [s.size_label, s]));
    assert.equal(bySize.XL.stock, 15);
    assert.equal(bySize.XXL.stock, 5);
    assert.equal(bySize['7XL'].suggested_qty, 0);
    assert.equal(item.products.length, 2);
    assert.deepEqual(item.unmatched_sizes, []);
  });

  test('kategori tanpa parameter tidak diberi saran', async () => {
    const res = await api('GET', `/reorder-suggestions?category_id=${cat.daster}`, owner);
    const [item] = res.body.data;
    assert.equal(item.params, null);
    assert.equal(item.suggested_qty, null);
    assert.equal(item.stock, 4);
  });

  test('tanpa rekap pakai riwayat penjualan 30 hari, catatan batal tidak dihitung', async () => {
    const res = await api('GET', `/reorder-suggestions?month=7&category_id=${cat.tunik_katun}`, owner);
    const [item] = res.body.data;
    assert.equal(item.reference.daily_avg_source, 'movement_history');
    assert.equal(item.reference.units_sold, 9);
    assert.equal(item.daily_avg, 0.3);
    assert.equal(item.stock, 11);
  });

  test('filter hanya yang hampir habis', async () => {
    const res = await api('GET', '/reorder-suggestions?month=7&only_low=true', owner);
    assert.equal(res.status, 200);
    assert.ok(res.body.data.length >= 1);
    assert.ok(res.body.data.every((item) => item.status === 'low'));
  });

  test('bulan di luar 1-12 ditolak', async () => {
    const res = await api('GET', '/reorder-suggestions?month=13', owner);
    assert.equal(res.status, 400);
  });

  test('pemilik mengubah parameter, karyawan tidak bisa', async () => {
    const body = { source: 'own_production', lead_time_days: 14, weekly_capacity: 80, min_stock_override: 40 };
    assert.equal((await api('PUT', `/reorder-params/${cat.hem_katun}`, staff, body)).status, 403);

    const bad = await api('PUT', `/reorder-params/${cat.hem_katun}`, owner, { source: 'own_production', lead_time_days: 14 });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.details[0].field, 'weekly_capacity');

    const ok = await api('PUT', `/reorder-params/${cat.hem_katun}`, owner, body);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.is_assumption, false);
    assert.equal(ok.body.data.review_period_days, 7);

    const res = await api('GET', `/reorder-suggestions?month=7&category_id=${cat.hem_katun}`, owner);
    const [item] = res.body.data;
    assert.equal(item.min_stock, 40);
    assert.equal(item.production_capacity, 160);

    // kategori yang belum punya parameter bisa diisi
    const daster = await api('PUT', `/reorder-params/${cat.daster}`, owner, { source: 'supplier', lead_time_days: 10, min_order_qty: 20, weekly_capacity: 99 });
    assert.equal(daster.status, 200);
    assert.equal(daster.body.data.weekly_capacity, null);

    assert.equal((await api('PUT', '/reorder-params/9999', owner, body)).status, 404);
  });

  test('daftar parameter dan proporsi ukuran', async () => {
    assert.equal((await api('GET', '/reorder-params', staff)).status, 403);
    const params = await api('GET', '/reorder-params', owner);
    assert.equal(params.status, 200);
    assert.equal(params.body.data.length, 12);
    assert.equal(params.body.data.find((p) => p.category.code === 'gamis').params, null);

    const props = await api('GET', '/size-proportions', owner);
    assert.equal(props.status, 200);
    for (const group of props.body.data) {
      const sum = group.sizes.reduce((acc, s) => acc + s.share, 0);
      assert.ok(Math.abs(sum - 1) < 1e-9, group.size_group);
    }
  });

  test('dashboard penjualan per bulan per kategori per ukuran', async () => {
    assert.equal((await api('GET', '/dashboard/sales', staff)).status, 403);
    const res = await api('GET', '/dashboard/sales?months=1', owner);
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.total_units, 9);
    assert.equal(res.body.data.length, 1);
    const [row] = res.body.data;
    assert.match(row.month, /^\d{4}-\d{2}$/);
    assert.equal(row.category_code, 'tunik_katun');
    assert.equal(row.units_sold, 9);
    assert.deepEqual(row.by_size, { L: 9 });

    const other = await api('GET', `/dashboard/sales?category_id=${cat.hem_katun}`, owner);
    assert.deepEqual(other.body.data, []);
    assert.equal((await api('GET', '/dashboard/sales?months=0', owner)).status, 400);
  });

  test('perkiraan baseline', async () => {
    assert.equal((await api('GET', '/forecasts', staff)).status, 403);
    const res = await api('GET', '/forecasts?year=2026&month=7', owner);
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.month, '2026-07');
    const by = Object.fromEntries(res.body.data.map((f) => [f.category_code, f]));
    assert.equal(by.hem_katun.predicted_qty, 300);
    assert.equal(by.hem_katun.method, 'same_month_last_year');
    assert.equal(by.tunik_katun.method, 'last_30_days');
    assert.equal(by.tunik_katun.predicted_qty, 9.3);
    assert.equal(by.sprei.predicted_qty, null);

    // hasil model yang tersimpan didahulukan
    await pool.query(
      `INSERT INTO forecasts (category_id, period_month, predicted_qty, source, model_version) VALUES ($1, '2026-07-01', 321.5, 'model', 'v1')`,
      [cat.hem_katun],
    );
    const again = await api('GET', '/forecasts?year=2026&month=7', owner);
    const hemForecast = again.body.data.find((f) => f.category_code === 'hem_katun');
    assert.equal(hemForecast.source, 'model');
    assert.equal(hemForecast.predicted_qty, 321.5);
  });
});
