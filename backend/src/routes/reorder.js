import { Router } from 'express';
import Joi from 'joi';
import { query } from '../db.js';
import { notFound, validationError } from '../errors.js';
import { requireOwner } from '../middleware/auth.js';
import { computeReorder, normalizeSize, splitBySize } from '../reorder.js';
import { check, idParam } from '../validate.js';
import { currentMonthWib, SOLD_NOT_REVERSED } from '../sales.js';

const router = Router();

const DATA_LABEL = 'Parameter ASUMSI; proporsi ukuran SINTETIS';
const HISTORY_DAYS = 30;

const PARAM_COLUMNS = `rp.source, rp.lead_time_days, rp.review_period_days, rp.service_z::float AS service_z,
  rp.min_order_qty, rp.weekly_capacity, rp.min_stock_override, rp.is_assumption, rp.updated_at`;

const suggestionQuery = Joi.object({
  month: Joi.number().integer().min(1).max(12).label('Bulan'),
  category_id: Joi.number().integer().min(1).label('Kategori'),
  only_low: Joi.boolean().default(false).label('Hanya yang hampir habis'),
});

const paramsBody = Joi.object({
  source: Joi.string().valid('own_production', 'supplier').required().label('Sumber produk'),
  lead_time_days: Joi.number().integer().min(1).max(180).required().label('Lead time'),
  review_period_days: Joi.number().integer().min(1).max(90).default(7).label('Periode tinjau'),
  service_z: Joi.number().min(0).max(4).precision(2).default(1.65).label('Faktor z'),
  min_order_qty: Joi.number().integer().min(0).max(10000).default(0).label('Minimal pesanan'),
  weekly_capacity: Joi.number().integer().min(1).max(100000).allow(null).default(null).label('Kapasitas produksi'),
  min_stock_override: Joi.number().integer().min(0).max(100000).allow(null).default(null).label('Batas minimum'),
});

async function loadProportions() {
  const { rows } = await query(
    `SELECT size_group, size_label, share::float AS share, is_order_only
     FROM size_proportions ORDER BY size_group, sort_order`,
  );
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.size_group)) groups.set(row.size_group, []);
    groups.get(row.size_group).push(row);
  }
  return groups;
}

router.get('/reorder-suggestions', requireOwner, async (req, res) => {
  const filter = check(suggestionQuery, req.query);
  const month = filter.month ?? currentMonthWib();

  const { rows: categories } = await query(
    `SELECT c.id, c.code, c.name, c.size_group, rp.category_id IS NOT NULL AS has_params, ${PARAM_COLUMNS}
     FROM categories c
     LEFT JOIN reorder_params rp ON rp.category_id = c.id
     WHERE $1::int IS NULL OR c.id = $1
     ORDER BY c.sort_order, c.id`,
    [filter.category_id ?? null],
  );
  if (filter.category_id && !categories.length) throw notFound('Kategori tidak ditemukan.');

  // rekap bulan yang sama dari tahun terbaru yang ada
  const { rows: recap } = await query(
    `SELECT DISTINCT ON (category_id) category_id, year, units_sold, open_days
     FROM monthly_sales WHERE month = $1
     ORDER BY category_id, year DESC`,
    [month],
  );
  const recapBy = new Map(recap.map((row) => [row.category_id, row]));

  const { rows: history } = await query(
    `SELECT p.category_id, (-sum(m.quantity_change))::int AS units_sold
     FROM stock_movements m
     JOIN variants v ON v.id = m.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE ${SOLD_NOT_REVERSED}
       AND m.created_at >= now() - make_interval(days => $1)
     GROUP BY p.category_id`,
    [HISTORY_DAYS],
  );
  const historyBy = new Map(history.map((row) => [row.category_id, row.units_sold]));

  const { rows: stockRows } = await query(
    `SELECT p.category_id, p.id AS product_id, p.name AS product_name, v.size_label, v.stock
     FROM variants v
     JOIN products p ON p.id = v.product_id
     WHERE v.is_active AND p.is_active
     ORDER BY lower(p.name), v.sort_order, v.id`,
  );

  const proportions = await loadProportions();
  const data = [];

  for (const cat of categories) {
    const rows = stockRows.filter((row) => row.category_id === cat.id);
    const stock = rows.reduce((sum, row) => sum + row.stock, 0);
    const products = [...new Map(rows.map((row) => [row.product_id, { id: row.product_id, name: row.product_name, total_stock: 0 }])).values()];
    for (const row of rows) products.find((p) => p.id === row.product_id).total_stock += row.stock;

    const stockBySize = new Map();
    for (const row of rows) {
      const key = normalizeSize(row.size_label);
      stockBySize.set(key, (stockBySize.get(key) ?? 0) + row.stock);
    }

    const base = {
      category: { id: cat.id, code: cat.code, name: cat.name, size_group: cat.size_group },
      products,
    };

    if (!cat.has_params) {
      if (filter.only_low) continue;
      data.push({
        ...base,
        params: null,
        reference: null,
        stock,
        status: null,
        suggested_qty: null,
        note: 'Belum ada parameter dan data penjualan. Pakai batas minimum per ukuran.',
        per_size: [...stockBySize].map(([size, qty]) => ({ size_label: size, stock: qty })),
      });
      continue;
    }

    let dailyAvg = 0;
    let reference = { month, year: null, daily_avg_source: 'none', units_sold: 0, days: null };
    const fromRecap = recapBy.get(cat.id);
    if (fromRecap) {
      dailyAvg = fromRecap.units_sold / fromRecap.open_days;
      reference = { month, year: fromRecap.year, daily_avg_source: 'sales_recap', units_sold: fromRecap.units_sold, days: fromRecap.open_days };
    } else if (historyBy.get(cat.id) > 0) {
      dailyAvg = historyBy.get(cat.id) / HISTORY_DAYS;
      reference = { month, year: null, daily_avg_source: 'movement_history', units_sold: historyBy.get(cat.id), days: HISTORY_DAYS };
    }

    const params = {
      source: cat.source,
      lead_time_days: cat.lead_time_days,
      review_period_days: cat.review_period_days,
      service_z: cat.service_z,
      min_order_qty: cat.min_order_qty,
      weekly_capacity: cat.weekly_capacity,
      min_stock_override: cat.min_stock_override,
      is_assumption: cat.is_assumption,
    };

    const result = computeReorder({
      dailyAvg,
      stock,
      source: params.source,
      leadTimeDays: params.lead_time_days,
      reviewPeriodDays: params.review_period_days,
      serviceZ: params.service_z,
      minOrderQty: params.min_order_qty,
      weeklyCapacity: params.weekly_capacity,
      minStockOverride: params.min_stock_override,
    });
    if (filter.only_low && result.status !== 'low') continue;

    const props = proportions.get(cat.size_group);
    let perSize;
    if (props) {
      const suggested = splitBySize(result.suggested_qty, props);
      const minimum = splitBySize(result.min_stock, props);
      perSize = props.map((p, i) => ({
        size_label: p.size_label,
        is_order_only: p.is_order_only,
        stock: stockBySize.get(normalizeSize(p.size_label)) ?? 0,
        suggested_qty: suggested[i].qty,
        suggested_min_stock: minimum[i].qty,
      }));
    } else {
      perSize = [{ size_label: 'All Size', is_order_only: false, stock, suggested_qty: result.suggested_qty, suggested_min_stock: result.min_stock }];
    }

    // ukuran di stok yang tidak ada di tabel proporsi, misalnya ukuran sprei
    const known = new Set(perSize.map((p) => normalizeSize(p.size_label)));
    const unmatched = [...stockBySize]
      .filter(([size]) => !known.has(size))
      .map(([size, qty]) => ({ size_label: size, stock: qty }));

    data.push({ ...base, params, reference, ...result, per_size: perSize, unmatched_sizes: unmatched });
  }

  res.json({ data, meta: { month, data_label: DATA_LABEL } });
});

router.get('/reorder-params', requireOwner, async (req, res) => {
  const { rows } = await query(
    `SELECT c.id AS category_id, c.code, c.name, c.size_group, rp.category_id IS NOT NULL AS has_params, ${PARAM_COLUMNS}
     FROM categories c
     LEFT JOIN reorder_params rp ON rp.category_id = c.id
     ORDER BY c.sort_order, c.id`,
  );
  res.json({
    data: rows.map(({ has_params: hasParams, category_id: id, code, name, size_group: group, ...params }) => ({
      category: { id, code, name, size_group: group },
      params: hasParams ? params : null,
    })),
  });
});

router.put('/reorder-params/:categoryId', requireOwner, async (req, res) => {
  const categoryId = idParam(req, 'categoryId');
  const body = check(paramsBody, req.body);
  if (body.source === 'own_production' && body.weekly_capacity == null) {
    throw validationError([{ field: 'weekly_capacity', message: 'Kapasitas produksi wajib diisi untuk produksi sendiri.' }]);
  }
  if (body.source === 'supplier') body.weekly_capacity = null;

  const { rows: found } = await query('SELECT 1 FROM categories WHERE id = $1', [categoryId]);
  if (!found.length) throw notFound('Kategori tidak ditemukan.');

  // diubah pemilik berarti angkanya bukan asumsi lagi
  await query(
    `INSERT INTO reorder_params AS rp
       (category_id, source, lead_time_days, review_period_days, service_z, min_order_qty,
        weekly_capacity, min_stock_override, is_assumption, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9)
     ON CONFLICT (category_id) DO UPDATE SET
       source = EXCLUDED.source, lead_time_days = EXCLUDED.lead_time_days,
       review_period_days = EXCLUDED.review_period_days, service_z = EXCLUDED.service_z,
       min_order_qty = EXCLUDED.min_order_qty, weekly_capacity = EXCLUDED.weekly_capacity,
       min_stock_override = EXCLUDED.min_stock_override, is_assumption = FALSE, updated_by = EXCLUDED.updated_by`,
    [
      categoryId, body.source, body.lead_time_days, body.review_period_days, body.service_z,
      body.min_order_qty, body.weekly_capacity, body.min_stock_override, req.user.id,
    ],
  );
  const { rows } = await query(`SELECT ${PARAM_COLUMNS} FROM reorder_params rp WHERE rp.category_id = $1`, [categoryId]);
  res.json({ data: { category_id: categoryId, ...rows[0] } });
});

router.get('/size-proportions', requireOwner, async (req, res) => {
  const groups = await loadProportions();
  res.json({
    data: [...groups].map(([group, sizes]) => ({
      size_group: group,
      sizes: sizes.map(({ size_label: label, share, is_order_only: orderOnly }) => ({ size_label: label, share, is_order_only: orderOnly })),
    })),
    meta: { data_label: 'Proporsi ukuran SINTETIS' },
  });
});

export default router;
