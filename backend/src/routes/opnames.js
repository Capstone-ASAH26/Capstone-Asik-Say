import { Router } from 'express';
import Joi from 'joi';
import { query, withTransaction } from '../db.js';
import { validationError } from '../errors.js';
import { requireOwner } from '../middleware/auth.js';
import { applyMovement, lockVariants, newBatchId } from '../stock.js';
import { check, pageMeta, pageQuery } from '../validate.js';

const router = Router();

const createSchema = Joi.object({
  note: Joi.string().trim().max(200).allow(null, '').label('Catatan'),
  items: Joi.array()
    .items(
      Joi.object({
        variant_id: Joi.number().integer().min(1).required().label('Ukuran'),
        counted_stock: Joi.number().integer().min(0).max(99999).required().label('Hasil hitung'),
      }),
    )
    .min(1)
    .max(200)
    .unique('variant_id')
    .required()
    .label('Daftar ukuran')
    .messages({ 'array.unique': 'Ukuran yang sama ditulis dua kali.' }),
});

const listQuery = Joi.object(pageQuery);

router.post('/stock-opnames', requireOwner, async (req, res) => {
  const body = check(createSchema, req.body);
  const note = body.note || null;

  const result = await withTransaction(async (client) => {
    const variants = await lockVariants(client, body.items.map((item) => item.variant_id));

    const missing = body.items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !variants.has(item.variant_id))
      .map(({ index }) => ({ field: `items[${index}].variant_id`, message: 'Ukuran tidak ditemukan.' }));
    if (missing.length) throw validationError(missing);

    const diffs = body.items.filter((item) => variants.get(item.variant_id).stock !== item.counted_stock);

    const { rows } = await client.query(
      `INSERT INTO stock_opnames (note, item_count, diff_count, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, created_at`,
      [note, body.items.length, diffs.length, req.user.id],
    );
    const opname = rows[0];

    // selisih dicatat sebagai movement supaya riwayat stok tetap utuh
    const batchId = newBatchId();
    const adjustments = [];
    for (const item of diffs) {
      const variant = variants.get(item.variant_id);
      const saved = await applyMovement(client, variant, {
        type: 'opname',
        reason: 'opname_adjustment',
        quantityChange: item.counted_stock - variant.stock,
        batchId,
        opnameId: opname.id,
        note,
        userId: req.user.id,
      });
      adjustments.push({
        variant_id: variant.id,
        size_label: variant.size_label,
        product_name: variant.product_name,
        stock_before: saved.stock_before,
        counted_stock: item.counted_stock,
        quantity_change: saved.stock_after - saved.stock_before,
      });
    }

    return {
      id: opname.id,
      note,
      item_count: body.items.length,
      diff_count: diffs.length,
      adjustments,
      created_at: opname.created_at,
    };
  });

  res.status(201).json({ data: result });
});

router.get('/stock-opnames', requireOwner, async (req, res) => {
  const filters = check(listQuery, req.query);

  const { rows: count } = await query('SELECT count(*)::int AS total FROM stock_opnames');
  const { rows } = await query(
    `SELECT o.id, o.note, o.item_count, o.diff_count, u.full_name AS created_by, o.created_at
     FROM stock_opnames o
     JOIN users u ON u.id = o.created_by
     ORDER BY o.id DESC
     LIMIT $1 OFFSET $2`,
    [filters.limit, (filters.page - 1) * filters.limit],
  );

  res.json({ data: rows, meta: pageMeta(filters, count[0].total) });
});

export default router;
