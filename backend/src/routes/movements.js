import { Router } from 'express';
import Joi from 'joi';
import { query, withTransaction } from '../db.js';
import { conflict, notFound, validationError } from '../errors.js';
import { requireOwner } from '../middleware/auth.js';
import { applyMovement, lockVariants, newBatchId, statusOf } from '../stock.js';
import { check, dateOnly, idParam, pageMeta, pageQuery } from '../validate.js';

const router = Router();

const REASONS = {
  in: ['from_supplier', 'from_production', 'customer_return', 'other_in'],
  out: ['sold_store', 'sold_tiktok', 'sold_order', 'damaged', 'other_out'],
};

const createSchema = Joi.object({
  direction: Joi.string().valid('in', 'out').required().label('Arah'),
  reason: Joi.string().valid(...REASONS.in, ...REASONS.out).required().label('Alasan'),
  note: Joi.string().trim().max(200).allow(null, '').label('Catatan'),
  batch_id: Joi.string().guid({ version: 'uuidv4' }).label('ID kiriman'),
  items: Joi.array()
    .items(
      Joi.object({
        variant_id: Joi.number().integer().min(1).required().label('Ukuran'),
        quantity: Joi.number().integer().min(1).max(9999).required().label('Jumlah'),
      }),
    )
    .min(1)
    .max(50)
    .unique('variant_id')
    .required()
    .label('Daftar ukuran')
    .messages({ 'array.unique': 'Ukuran yang sama ditulis dua kali.' }),
});

const listQuery = Joi.object({
  product_id: Joi.number().integer().min(1).label('Produk'),
  variant_id: Joi.number().integer().min(1).label('Ukuran'),
  type: Joi.string().valid('initial', 'in', 'out', 'opname', 'reversal').label('Jenis catatan'),
  from: dateOnly.label('Tanggal awal'),
  to: dateOnly.label('Tanggal akhir'),
  ...pageQuery,
});

const reverseSchema = Joi.object({
  note: Joi.string().trim().max(200).allow(null, '').label('Catatan'),
});

const batchResult = (batchId, rows) => ({
  batch_id: batchId,
  movements: rows.map((row) => ({
    id: row.id,
    variant_id: row.variant_id,
    size_label: row.size_label,
    product_name: row.product_name,
    quantity_change: row.quantity_change,
    stock_before: row.stock_before,
    stock_after: row.stock_after,
    status: statusOf(row.stock_after, row.min_stock),
  })),
});

router.post('/stock-movements', async (req, res) => {
  const body = check(createSchema, req.body);
  if (!REASONS[body.direction].includes(body.reason)) {
    throw validationError([{ field: 'reason', message: 'Alasan tidak cocok dengan arah barang masuk atau keluar.' }]);
  }

  const sign = body.direction === 'in' ? 1 : -1;
  const batchId = body.batch_id || newBatchId();

  const result = await withTransaction(async (client) => {
    const variants = await lockVariants(client, body.items.map((item) => item.variant_id));

    // kiriman yang sama dikirim dua kali, misalnya tombol simpan ditekan dua kali
    if (body.batch_id) {
      const { rows: saved } = await client.query(
        `SELECT m.id, m.variant_id, v.size_label, p.name AS product_name, m.quantity_change,
                m.stock_before, m.stock_after, v.min_stock
         FROM stock_movements m
         JOIN variants v ON v.id = m.variant_id
         JOIN products p ON p.id = v.product_id
         WHERE m.batch_id = $1
         ORDER BY m.id`,
        [batchId],
      );
      if (saved.length) return { repeated: true, rows: saved };
    }

    const missing = body.items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !variants.has(item.variant_id))
      .map(({ index }) => ({ field: `items[${index}].variant_id`, message: 'Ukuran tidak ditemukan.' }));
    if (missing.length) throw validationError(missing);

    if (sign < 0) {
      const short = body.items
        .filter((item) => variants.get(item.variant_id).stock < item.quantity)
        .map((item) => {
          const variant = variants.get(item.variant_id);
          return {
            variant_id: variant.id,
            size_label: variant.size_label,
            product_name: variant.product_name,
            requested: item.quantity,
            available: variant.stock,
          };
        });
      if (short.length) {
        throw conflict(
          `Stok tidak cukup untuk ${short.length} ukuran. Tidak ada yang disimpan.`,
          'INSUFFICIENT_STOCK',
          short,
        );
      }
    }

    const rows = [];
    for (const item of body.items) {
      const variant = variants.get(item.variant_id);
      const saved = await applyMovement(client, variant, {
        type: body.direction,
        reason: body.reason,
        quantityChange: sign * item.quantity,
        batchId,
        note: body.note || null,
        userId: req.user.id,
      });
      rows.push({
        ...saved,
        variant_id: variant.id,
        size_label: variant.size_label,
        product_name: variant.product_name,
        quantity_change: sign * item.quantity,
        min_stock: variant.min_stock,
      });
    }
    return { repeated: false, rows };
  });

  res.status(result.repeated ? 200 : 201).json({ data: batchResult(batchId, result.rows) });
});

router.get('/stock-movements', async (req, res) => {
  const filters = check(listQuery, req.query);
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace('?', `$${params.length}`));
  };

  if (filters.product_id) add('v.product_id = ?', filters.product_id);
  if (filters.variant_id) add('m.variant_id = ?', filters.variant_id);
  if (filters.type) add('m.type = ?', filters.type);
  // tanggal dihitung dalam WIB
  if (filters.from) add("m.created_at >= (?::date)::timestamp AT TIME ZONE 'Asia/Jakarta'", filters.from);
  if (filters.to) add("m.created_at < (?::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta'", filters.to);

  const fromSql = `
    FROM stock_movements m
    JOIN variants v ON v.id = m.variant_id
    JOIN products p ON p.id = v.product_id
    JOIN users u ON u.id = m.created_by
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;

  const { rows: count } = await query(`SELECT count(*)::int AS total ${fromSql}`, params);
  const { rows } = await query(
    `SELECT m.id, m.batch_id, m.variant_id, v.size_label, p.id AS product_id, p.name AS product_name,
            m.type, m.reason, m.quantity_change, m.stock_before, m.stock_after, m.note,
            EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_id = m.id) AS reversed,
            u.full_name AS created_by, m.created_at
     ${fromSql}
     ORDER BY m.id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.limit, (filters.page - 1) * filters.limit],
  );

  res.json({ data: rows, meta: pageMeta(filters, count[0].total) });
});

router.post('/stock-movements/:id/reverse', requireOwner, async (req, res) => {
  const id = idParam(req);
  const body = check(reverseSchema, req.body);

  const reversal = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT m.id, m.variant_id, m.type, m.quantity_change,
              EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_id = m.id) AS reversed
       FROM stock_movements m WHERE m.id = $1`,
      [id],
    );
    const original = rows[0];
    if (!original) throw notFound('Catatan stok tidak ditemukan.');
    if (!['in', 'out'].includes(original.type)) {
      throw conflict('Catatan stok awal, stock opname, dan pembatalan tidak bisa dibatalkan.', 'NOT_REVERSIBLE');
    }
    if (original.reversed) throw conflict('Catatan ini sudah pernah dibatalkan.', 'NOT_REVERSIBLE');

    const { rows: locked } = await client.query(
      `SELECT v.id, v.stock, (v.is_active AND p.is_active) AS is_active
       FROM variants v JOIN products p ON p.id = v.product_id
       WHERE v.id = $1 FOR UPDATE OF v`,
      [original.variant_id],
    );
    const variant = locked[0];
    if (!variant.is_active) {
      throw conflict('Produk atau ukurannya sudah dinonaktifkan.', 'NOT_REVERSIBLE');
    }
    if (variant.stock - original.quantity_change < 0) {
      throw conflict('Stok sekarang tidak cukup untuk membatalkan catatan ini.', 'NOT_REVERSIBLE');
    }

    const saved = await applyMovement(client, variant, {
      type: 'reversal',
      reason: 'input_error',
      quantityChange: -original.quantity_change,
      batchId: newBatchId(),
      reversesId: original.id,
      note: body.note || null,
      userId: req.user.id,
    });
    return {
      id: saved.id,
      reverses_id: original.id,
      variant_id: variant.id,
      type: 'reversal',
      reason: 'input_error',
      quantity_change: -original.quantity_change,
      stock_before: saved.stock_before,
      stock_after: saved.stock_after,
    };
  });

  res.status(201).json({ data: reversal });
});

export default router;
