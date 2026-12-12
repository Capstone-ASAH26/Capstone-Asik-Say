import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { resetDatabase, startServer } from './helpers.js';
import { computeReorder } from '../src/reorder.js';
import { importSales, parseSalesCsv } from '../scripts/sales-csv.js';

// Mencocokkan hasil backend dengan contoh_output_reorder.json dari notebook Data Science.
// Data penjualan UMKM tidak ada di repo: isi DS_OUTPUT_DIR dengan folder output notebook.
const dir = process.env.DS_OUTPUT_DIR;
const ready = dir && existsSync(join(dir, 'penjualan_bulanan_asli.csv')) && existsSync(join(dir, 'contoh_output_reorder.json'));
const skip = ready ? false : 'DS_OUTPUT_DIR belum diisi folder output notebook Data Science';

const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const SUMBER = { own_production: 'Produksi Sendiri', supplier: 'Ambil dari Supplier' };
const STATUS = { low: 'Hampir habis', safe: 'Aman' };

describe('kecocokan dengan notebook Data Science', { skip }, () => {
  let api;
  let stop;
  let pool;
  let owner;
  let sales;
  let expected;
  const cat = {};

  before(async () => {
    const [ownerUser] = await resetDatabase();
    const server = await startServer();
    ({ api, stop, pool } = server);
    owner = server.tokenFor(ownerUser);

    sales = parseSalesCsv(readFileSync(join(dir, 'penjualan_bulanan_asli.csv'), 'utf8'));
    expected = JSON.parse(readFileSync(join(dir, 'contoh_output_reorder.json'), 'utf8')).hasil;
    const client = await pool.connect();
    try {
      await importSales(client, sales, 2025);
    } finally {
      client.release();
    }

    const { body } = await api('GET', '/categories', owner);
    for (const c of body.data) cat[c.name] = c.id;

    // stok kategori disamakan dengan contoh: satu produk, satu ukuran
    for (const item of expected) {
      const res = await api('POST', '/products', owner, {
        category_id: cat[item.kategori],
        name: `${item.kategori} Uji`,
        source: item.sumber === 'Produksi Sendiri' ? 'own_production' : 'supplier',
        variants: [{ size_label: 'XL', initial_stock: item.stok }],
      });
      assert.equal(res.status, 201);
    }
  });

  after(() => stop());

  test('contoh_output_reorder.json direproduksi persis', async () => {
    for (const ds of expected) {
      const month = BULAN.indexOf(ds.bulan_acuan) + 1;
      const res = await api('GET', `/reorder-suggestions?month=${month}&category_id=${cat[ds.kategori]}`, owner);
      assert.equal(res.status, 200);
      const [item] = res.body.data;

      assert.deepEqual(
        {
          kategori: item.category.name,
          sumber: SUMBER[item.params.source],
          bulan_acuan: BULAN[item.reference.month - 1],
          rata_harian: item.daily_avg,
          safety_stock: item.safety_stock,
          reorder_point: item.reorder_point,
          batas_minimum: item.min_stock,
          target_stok: item.target_stock,
          stok: item.stock,
          status: STATUS[item.status],
          kebutuhan: item.need_qty,
          saran_jumlah: item.suggested_qty,
          catatan: item.note,
          per_ukuran: Object.fromEntries(item.per_size.map((s) => [s.size_label, s.suggested_qty])),
        },
        ds,
      );
    }
  });

  test('empat skenario uji di notebook', () => {
    const daily = (kategori, bulan) => {
      const row = sales.find((r) => r.category === kategori && r.month === BULAN.indexOf(bulan) + 1);
      return row.unitsSold / row.openDays;
    };
    const hem = { source: 'own_production', leadTimeDays: 7, weeklyCapacity: 100 };

    const s1 = computeReorder({ ...hem, dailyAvg: daily('Hem Katun', 'April'), stock: 5 });
    assert.deepEqual([s1.daily_avg, s1.reorder_point, s1.min_stock, s1.need_qty, s1.suggested_qty], [0.85, 10, 10, 11, 11]);

    const s2 = computeReorder({ ...hem, dailyAvg: daily('Hem Katun', 'Juli'), stock: 40 });
    assert.deepEqual([s2.min_stock, s2.need_qty, s2.suggested_qty], [107, 157, 100]);

    const s3 = computeReorder({ source: 'supplier', leadTimeDays: 21, minOrderQty: 20, dailyAvg: daily('Tunik Katun', 'November'), stock: 10 });
    assert.deepEqual([s3.safety_stock, s3.reorder_point, s3.min_stock, s3.need_qty, s3.suggested_qty], [15.6, 105.2, 106, 126, 140]);

    const s4 = computeReorder({ ...hem, weeklyCapacity: 50, dailyAvg: daily('Hem Katun', 'Juli'), stock: 10 });
    assert.deepEqual([s4.need_qty, s4.suggested_qty, s4.carry_over_qty], [187, 50, 137]);
  });
});
