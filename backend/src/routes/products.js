import { Router } from 'express';
import Joi from 'joi';
import { query, withTransaction } from '../db.js';
import { conflict, notFound, validationError } from '../errors.js';
import { requireOwner } from '../middleware/auth.js';
import { applyMovement, newBatchId, statusSql } from '../stock.js';
import { check, idParam, pageMeta, pageQuery } from '../validate.js';

const router = Router();

const PRODUCT_FROM = `
  FROM products p
  JOIN categories c ON c.id = p.category_id
  LEFT JOIN suppliers s ON s.id = p.supplier_id
  LEFT JOIN LATERAL (
    SELECT sum(v.stock)::int AS total_stock,
           bool_or(v.stock = 0) AS has_out,
           bool_or(v.stock > 0 AND v.stock < v.min_stock) AS has_low,
           bool_or(v.stock > 0 AND v.stock >= v.min_stock) AS has_safe,
           max(v.updated_at) AS updated_at,
           json_agg(json_build_object(
             'id', v.id, 'size_label', v.size_label, 'stock', v.stock, 'min_stock', v.min_stock,
             'status', ${statusSql('v')}, 'location', v.location
           ) ORDER BY v.sort_order, v.id) AS variants
    FROM variants v
    WHERE v.product_id = p.id AND v.is_active
  ) agg ON TRUE`;

const PRODUCT_SELECT = `
  SELECT p.id, p.name,
         json_build_object('id', c.id, 'code', c.code, 'name', c.name) AS category,
         p.source,
         CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id', s.id, 'name', s.name) END AS supplier,
         p.lead_time_days, p.photo_url, p.notes,
         COALESCE(agg.total_stock, 0) AS total_stock,
         CASE WHEN COALESCE(agg.has_out, TRUE) THEN 'out' WHEN agg.has_low THEN 'low' ELSE 'safe' END AS stock_status,
         COALESCE(agg.variants, '[]'::json) AS variants,
         GREATEST(p.updated_at, agg.updated_at) AS updated_at
  ${PRODUCT_FROM}`;

const VARIANT_COLUMNS = `id, size_label, stock, min_stock, ${statusSql('variants')} AS status, location`;

const variantCreate = Joi.object({
  size_label: Joi.string().trim().min(1).max(20).required().label('Ukuran'),
  initial_stock: Joi.number().integer().min(0).max(99999).default(0).label('Stok awal'),
  min_stock: Joi.number().integer().min(0).max(99999).default(2).label('Batas minimum'),
  location: Joi.string().trim().max(60).allow(null, '').label('Lokasi'),
});

const productFields = {
  category_id: Joi.number().integer().min(1).label('Kategori'),
  name: Joi.string().trim().min(1).max(100).label('Nama produk'),
  source: Joi.string().valid('own_production', 'supplier').label('Sumber produk'),
  supplier_id: Joi.number().integer().min(1).allow(null).label('Supplier'),
  lead_time_days: Joi.number().integer().min(0).max(180).label('Lead time'),
  photo_url: Joi.string().trim().uri({ scheme: ['http', 'https'] }).max(500).allow(null, '').label('Foto'),
  notes: Joi.string().trim().max(500).allow(null, '').label('Catatan'),
};

const productCreate = Joi.object({
  ...productFields,
  category_id: productFields.category_id.required(),
  name: productFields.name.required(),
  source: productFields.source.required(),
  variants: Joi.array()
    .items(variantCreate)
    .min(1)
    .max(20)
    .unique((a, b) => a.size_label.toUpperCase() === b.size_label.toUpperCase())
    .required()
    .label('Ukuran')
    .messages({ 'array.unique': 'Ukuran yang sama ditulis dua kali.' }),
});

const productUpdate = Joi.object(productFields).min(1);

const variantUpdate = Joi.object({
  min_stock: Joi.number().integer().min(0).max(99999).label('Batas minimum'),
  location: Joi.string().trim().max(60).allow(null, '').label('Lokasi'),
  sort_order: Joi.number().integer().min(0).max(999).label('Urutan'),
}).min(1);

const listQuery = Joi.object({
  q: Joi.string().trim().max(60).allow('').label('Kata pencarian'),
  category_id: Joi.number().integer().min(1).label('Kategori'),
  source: Joi.string().valid('own_production', 'supplier').label('Sumber produk'),
  stock_status: Joi.string().valid('out', 'low', 'safe').label('Status stok'),
  ...pageQuery,
});

const likePattern = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

async function getProduct(id) {
  const { rows } = await query(`${PRODUCT_SELECT} WHERE p.id = $1 AND p.is_active`, [id]);
  if (!rows.length) throw notFound('Produk tidak ditemukan.');

  const { rows: movements } = await query(
    `SELECT m.id, m.variant_id, v.size_label, m.type, m.reason, m.quantity_change, m.stock_after,
            u.full_name AS created_by, m.created_at
     FROM stock_movements m
     JOIN variants v ON v.id = m.variant_id
     JOIN users u ON u.id = m.created_by
     WHERE v.product_id = $1
     ORDER BY m.id DESC
     LIMIT 5`,
    [id],
  );
  const { updated_at: updatedAt, ...product } = rows[0];
  return { ...product, recent_movements: movements, updated_at: updatedAt };
}

async function assertCategory(client, categoryId) {
  const { rows } = await client.query('SELECT 1 FROM categories WHERE id = $1', [categoryId]);
  if (!rows.length) throw validationError([{ field: 'category_id', message: 'Kategori tidak ditemukan.' }]);
}

async function assertSupplier(client, supplierId) {
  const { rows } = await client.query('SELECT 1 FROM suppliers WHERE id = $1 AND is_active', [supplierId]);
  if (!rows.length) throw validationError([{ field: 'supplier_id', message: 'Supplier tidak ditemukan.' }]);
}

async function insertVariant(client, productId, variant, sortOrder, userId, batchId) {
  const { rows } = await client.query(
    `INSERT INTO variants (product_id, size_label, sort_order, min_stock, location)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, stock`,
    [productId, variant.size_label, sortOrder, variant.min_stock, variant.location || null],
  );
  if (variant.initial_stock > 0) {
    await applyMovement(client, rows[0], {
      type: 'initial',
      reason: 'initial_stock',
      quantityChange: variant.initial_stock,
      batchId,
      userId,
    });
  }
  return rows[0].id;
}

router.get('/products', async (req, res) => {
  const filters = check(listQuery, req.query);
  const where = ['p.is_active'];
  const params = [];

  for (const word of (filters.q || '').split(/\s+/).filter(Boolean)) {
    params.push(likePattern(word.toLowerCase()));
    where.push(`(lower(p.name) LIKE $${params.length} OR lower(c.name) LIKE $${params.length})`);
  }
  if (filters.category_id) {
    params.push(filters.category_id);
    where.push(`p.category_id = $${params.length}`);
  }
  if (filters.source) {
    params.push(filters.source);
    where.push(`p.source = $${params.length}`);
  }
  if (filters.stock_status) {
    where.push(`agg.has_${filters.stock_status}`);
  }

  const whereSql = `WHERE ${where.join(' AND ')}`;
  const { rows: count } = await query(`SELECT count(*)::int AS total ${PRODUCT_FROM} ${whereSql}`, params);
  const { rows } = await query(
    `${PRODUCT_SELECT} ${whereSql}
     ORDER BY lower(p.name), p.id
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.limit, (filters.page - 1) * filters.limit],
  );

  res.json({ data: rows, meta: pageMeta(filters, count[0].total) });
});

router.get('/products/:id', async (req, res) => {
  res.json({ data: await getProduct(idParam(req)) });
});

router.post('/products', requireOwner, async (req, res) => {
  const body = check(productCreate, req.body);
  if (body.source === 'own_production' && body.supplier_id) {
    throw validationError([{ field: 'supplier_id', message: 'Supplier dikosongkan untuk produk produksi sendiri.' }]);
  }

  const productId = await withTransaction(async (client) => {
    await assertCategory(client, body.category_id);
    if (body.supplier_id) await assertSupplier(client, body.supplier_id);

    const { rows } = await client.query(
      `INSERT INTO products (category_id, name, source, supplier_id, lead_time_days, photo_url, notes)
       VALUES ($1, $2, $3, $4, COALESCE($5, 7), $6, $7)
       RETURNING id`,
      [
        body.category_id,
        body.name,
        body.source,
        body.supplier_id ?? null,
        body.lead_time_days ?? null,
        body.photo_url || null,
        body.notes || null,
      ],
    );
    const batchId = newBatchId();
    for (const [index, variant] of body.variants.entries()) {
      await insertVariant(client, rows[0].id, variant, index, req.user.id, batchId);
    }
    return rows[0].id;
  });

  res.status(201).json({ data: await getProduct(productId) });
});

router.patch('/products/:id', requireOwner, async (req, res) => {
  const id = idParam(req);
  const body = check(productUpdate, req.body);
  const has = (key) => Object.hasOwn(body, key);

  await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT source, supplier_id FROM products WHERE id = $1 AND is_active FOR UPDATE',
      [id],
    );
    if (!rows.length) throw notFound('Produk tidak ditemukan.');

    const source = body.source ?? rows[0].source;
    let supplierId = has('supplier_id') ? body.supplier_id : rows[0].supplier_id;
    if (source === 'own_production') {
      if (has('supplier_id') && body.supplier_id) {
        throw validationError([{ field: 'supplier_id', message: 'Supplier dikosongkan untuk produk produksi sendiri.' }]);
      }
      supplierId = null;
    }

    if (has('category_id')) await assertCategory(client, body.category_id);
    if (supplierId && supplierId !== rows[0].supplier_id) await assertSupplier(client, supplierId);

    await client.query(
      `UPDATE products SET
         category_id = COALESCE($2, category_id),
         name = COALESCE($3, name),
         source = $4,
         supplier_id = $5,
         lead_time_days = COALESCE($6, lead_time_days),
         photo_url = CASE WHEN $7 THEN $8 ELSE photo_url END,
         notes = CASE WHEN $9 THEN $10 ELSE notes END
       WHERE id = $1`,
      [
        id,
        body.category_id ?? null,
        body.name ?? null,
        source,
        supplierId,
        body.lead_time_days ?? null,
        has('photo_url'),
        body.photo_url || null,
        has('notes'),
        body.notes || null,
      ],
    );
  });

  res.json({ data: await getProduct(id) });
});

router.delete('/products/:id', requireOwner, async (req, res) => {
  const id = idParam(req);

  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM products WHERE id = $1 AND is_active FOR UPDATE', [id]);
    if (!rows.length) throw notFound('Produk tidak ditemukan.');

    const { rows: variants } = await client.query(
      'SELECT stock FROM variants WHERE product_id = $1 AND is_active FOR UPDATE',
      [id],
    );
    if (variants.some((variant) => variant.stock > 0)) {
      throw conflict(
        'Produk masih punya stok. Kosongkan dulu lewat catatan stok atau stock opname.',
        'HAS_STOCK',
      );
    }
    await client.query('UPDATE variants SET is_active = FALSE WHERE product_id = $1 AND is_active', [id]);
    await client.query('UPDATE products SET is_active = FALSE WHERE id = $1', [id]);
  });

  res.status(204).end();
});

router.post('/products/:id/variants', requireOwner, async (req, res) => {
  const productId = idParam(req);
  const body = check(variantCreate, req.body);

  const variantId = await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT 1 FROM products WHERE id = $1 AND is_active FOR UPDATE', [productId]);
    if (!rows.length) throw notFound('Produk tidak ditemukan.');

    const { rows: existing } = await client.query(
      `SELECT max(sort_order) AS last_order,
              bool_or(upper(size_label) = upper($2)) AS duplicate
       FROM variants WHERE product_id = $1 AND is_active`,
      [productId, body.size_label],
    );
    if (existing[0].duplicate) throw conflict(`Ukuran ${body.size_label} sudah ada di produk ini.`);

    return insertVariant(client, productId, body, (existing[0].last_order ?? -1) + 1, req.user.id, newBatchId());
  });

  const { rows } = await query(`SELECT ${VARIANT_COLUMNS} FROM variants WHERE id = $1`, [variantId]);
  res.status(201).json({ data: rows[0] });
});

router.patch('/variants/:id', requireOwner, async (req, res) => {
  const id = idParam(req);
  const body = check(variantUpdate, req.body);

  const { rows } = await query(
    `UPDATE variants SET
       min_stock = COALESCE($2, min_stock),
       location = CASE WHEN $3 THEN $4 ELSE location END,
       sort_order = COALESCE($5, sort_order)
     WHERE id = $1 AND is_active
     RETURNING ${VARIANT_COLUMNS}`,
    [id, body.min_stock ?? null, Object.hasOwn(body, 'location'), body.location || null, body.sort_order ?? null],
  );
  if (!rows.length) throw notFound('Ukuran tidak ditemukan.');
  res.json({ data: rows[0] });
});

router.delete('/variants/:id', requireOwner, async (req, res) => {
  const id = idParam(req);

  await withTransaction(async (client) => {
    const { rows } = await client.query('SELECT stock FROM variants WHERE id = $1 AND is_active FOR UPDATE', [id]);
    if (!rows.length) throw notFound('Ukuran tidak ditemukan.');
    if (rows[0].stock > 0) {
      throw conflict(
        'Ukuran ini masih punya stok. Kosongkan dulu lewat catatan stok atau stock opname.',
        'HAS_STOCK',
      );
    }
    await client.query('UPDATE variants SET is_active = FALSE WHERE id = $1', [id]);
  });

  res.status(204).end();
});

export default router;
