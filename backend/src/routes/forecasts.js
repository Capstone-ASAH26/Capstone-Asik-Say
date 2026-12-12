import { Router } from 'express';
import Joi from 'joi';
import { query } from '../db.js';
import { requireOwner } from '../middleware/auth.js';
import { currentMonthWib, currentYearWib, SOLD_NOT_REVERSED } from '../sales.js';
import { check } from '../validate.js';

const router = Router();

const forecastQuery = Joi.object({
  year: Joi.number().integer().min(2020).max(2100).label('Tahun'),
  month: Joi.number().integer().min(1).max(12).label('Bulan'),
});

// Perkiraan permintaan per kategori per bulan.
// Hasil model AI dipakai kalau sudah tersimpan di tabel forecasts, kalau belum pakai baseline.
router.get('/forecasts', requireOwner, async (req, res) => {
  const filter = check(forecastQuery, req.query);
  const year = filter.year ?? currentYearWib();
  const month = filter.month ?? currentMonthWib();
  const period = `${year}-${String(month).padStart(2, '0')}-01`;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const { rows } = await query(
    `SELECT c.id, c.code, c.name, c.has_forecast,
            f.predicted_qty::float AS model_qty, f.model_version, f.created_at AS model_created_at,
            ms.units_sold AS last_year_qty, ms.year AS last_year,
            COALESCE(h.units, 0)::int AS last_30_days_qty, h.units IS NOT NULL AS has_history
     FROM categories c
     LEFT JOIN LATERAL (
       SELECT predicted_qty, model_version, created_at FROM forecasts
       WHERE category_id = c.id AND period_month = $1::date AND source = 'model'
       ORDER BY created_at DESC LIMIT 1
     ) f ON TRUE
     LEFT JOIN LATERAL (
       SELECT units_sold, year FROM monthly_sales
       WHERE category_id = c.id AND month = $2 AND year < $3
       ORDER BY year DESC LIMIT 1
     ) ms ON TRUE
     LEFT JOIN LATERAL (
       SELECT -sum(m.quantity_change) AS units
       FROM stock_movements m
       JOIN variants v ON v.id = m.variant_id
       JOIN products p ON p.id = v.product_id
       WHERE p.category_id = c.id AND ${SOLD_NOT_REVERSED}
         AND m.created_at >= now() - interval '30 days'
       HAVING count(*) > 0
     ) h ON TRUE
     ORDER BY c.sort_order, c.id`,
    [period, month, year],
  );

  const data = rows.map((row) => {
    let forecast = { predicted_qty: null, source: null, method: null, model_version: null };
    if (row.model_qty !== null) {
      forecast = { predicted_qty: row.model_qty, source: 'model', method: 'ai_model', model_version: row.model_version };
    } else if (row.last_year_qty !== null) {
      forecast = { predicted_qty: row.last_year_qty, source: 'baseline', method: 'same_month_last_year', model_version: null };
    } else if (row.has_history) {
      const qty = Math.round((row.last_30_days_qty / 30) * daysInMonth * 100) / 100;
      forecast = { predicted_qty: qty, source: 'baseline', method: 'last_30_days', model_version: null };
    }
    return {
      category_id: row.id,
      category_code: row.code,
      category_name: row.name,
      has_forecast: row.has_forecast,
      month: period.slice(0, 7),
      ...forecast,
      created_at: forecast.source === 'model' ? row.model_created_at : null,
      reference: { last_year: row.last_year, last_year_qty: row.last_year_qty, last_30_days_qty: row.last_30_days_qty },
    };
  });

  res.json({ data, meta: { month: period.slice(0, 7) } });
});

export default router;
