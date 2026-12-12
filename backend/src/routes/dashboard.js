import { Router } from 'express';
import Joi from 'joi';
import { query } from '../db.js';
import { requireOwner } from '../middleware/auth.js';
import { SOLD_NOT_REVERSED } from '../sales.js';
import { statusSql } from '../stock.js';
import { check } from '../validate.js';

const router = Router();

const lowStockQuery = Joi.object({
  limit: Joi.number().integer().min(1).max(100).default(20).label('Jumlah'),
});

const salesQuery = Joi.object({
  months: Joi.number().integer().min(1).max(24).default(6).label('Jumlah bulan'),
  category_id: Joi.number().integer().min(1).label('Kategori'),
});

// awal hari ini dan awal 30 hari terakhir, dihitung dalam WIB
const TODAY_START = "((now() AT TIME ZONE 'Asia/Jakarta')::date::timestamp AT TIME ZONE 'Asia/Jakarta')";
const LAST_30_START = "(((now() AT TIME ZONE 'Asia/Jakarta')::date - 29)::timestamp AT TIME ZONE 'Asia/Jakarta')";

router.get('/dashboard/summary', async (req, res) => {
  const { rows: stock } = await query(
    `SELECT (SELECT count(*)::int FROM products WHERE is_active) AS product_count,
            count(v.id)::int AS variant_count,
            COALESCE(sum(v.stock), 0)::int AS total_units,
            (count(*) FILTER (WHERE v.stock = 0))::int AS out_of_stock_count,
            (count(*) FILTER (WHERE v.stock > 0 AND v.stock < v.min_stock))::int AS low_stock_count
     FROM variants v
     JOIN products p ON p.id = v.product_id
     WHERE v.is_active AND p.is_active`,
  );

  // catatan yang sudah dibatalkan tidak dihitung
  const { rows: flow } = await query(
    `SELECT COALESCE(sum(m.quantity_change) FILTER (
              WHERE m.type = 'in' AND m.created_at >= ${TODAY_START}), 0)::int AS units_in,
            COALESCE(-sum(m.quantity_change) FILTER (
              WHERE m.type = 'out' AND m.created_at >= ${TODAY_START}), 0)::int AS units_out,
            COALESCE(-sum(m.quantity_change) FILTER (
              WHERE m.type = 'out' AND m.reason IN ('sold_store', 'sold_tiktok', 'sold_order')), 0)::int AS units_sold
     FROM stock_movements m
     WHERE m.type IN ('in', 'out')
       AND m.created_at >= ${LAST_30_START}
       AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_id = m.id)`,
  );

  const { rows: last } = await query('SELECT max(created_at) AS last_movement_at FROM stock_movements');

  res.json({
    data: {
      ...stock[0],
      today: { units_in: flow[0].units_in, units_out: flow[0].units_out },
      units_sold_last_30_days: flow[0].units_sold,
      last_movement_at: last[0].last_movement_at,
    },
  });
});

router.get('/dashboard/low-stock', async (req, res) => {
  const { limit } = check(lowStockQuery, req.query);

  // habis dulu, lalu yang sisanya paling sedikit dibanding batas minimum
  const { rows } = await query(
    `SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name, v.size_label,
            v.stock, v.min_stock, ${statusSql('v')} AS status, v.location
     FROM variants v
     JOIN products p ON p.id = v.product_id
     WHERE v.is_active AND p.is_active AND (v.stock = 0 OR v.stock < v.min_stock)
     ORDER BY v.stock > 0,
              v.stock::numeric / NULLIF(v.min_stock, 0),
              v.stock,
              lower(p.name), v.sort_order, v.id
     LIMIT $1`,
    [limit],
  );

  res.json({ data: rows });
});

router.get('/dashboard/sales', requireOwner, async (req, res) => {
  const { months, category_id: categoryId } = check(salesQuery, req.query);

  // per bulan WIB per kategori per ukuran, mulai awal bulan (months - 1) bulan lalu
  const { rows } = await query(
    `WITH sold AS (
       SELECT to_char(m.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM') AS month,
              c.id AS category_id, c.code, c.name, c.sort_order, v.size_label, -m.quantity_change AS units
       FROM stock_movements m
       JOIN variants v ON v.id = m.variant_id
       JOIN products p ON p.id = v.product_id
       JOIN categories c ON c.id = p.category_id
       WHERE ${SOLD_NOT_REVERSED}
         AND m.created_at >= (date_trunc('month', now() AT TIME ZONE 'Asia/Jakarta') - make_interval(months => $1 - 1))
                             AT TIME ZONE 'Asia/Jakarta'
         AND ($2::int IS NULL OR c.id = $2)
     ),
     per_size AS (
       SELECT month, category_id, code, name, sort_order, size_label, sum(units)::int AS units
       FROM sold GROUP BY month, category_id, code, name, sort_order, size_label
     )
     SELECT month, category_id, code AS category_code, name AS category_name,
            sum(units)::int AS units_sold, json_object_agg(size_label, units ORDER BY size_label) AS by_size
     FROM per_size
     GROUP BY month, category_id, code, name, sort_order
     ORDER BY month, sort_order`,
    [months, categoryId ?? null],
  );

  res.json({ data: rows, meta: { months, total_units: rows.reduce((sum, row) => sum + row.units_sold, 0) } });
});

export default router;
