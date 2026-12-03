import { Router } from 'express';
import Joi from 'joi';
import { query } from '../db.js';
import { notFound } from '../errors.js';
import { requireOwner } from '../middleware/auth.js';
import { check, idParam } from '../validate.js';

const router = Router();

const SUPPLIER_COLUMNS = 'id, name, phone, notes, is_active';

const supplierFields = {
  name: Joi.string().trim().min(1).max(80).label('Nama supplier'),
  phone: Joi.string().trim().pattern(/^\+?[0-9]{8,15}$/).allow(null).label('Nomor telepon'),
  notes: Joi.string().trim().max(500).allow(null, '').label('Catatan'),
};

const supplierCreate = Joi.object({ ...supplierFields, name: supplierFields.name.required() });
const supplierUpdate = Joi.object({ ...supplierFields, is_active: Joi.boolean().label('Status aktif') }).min(1);

router.get('/categories', async (req, res) => {
  const { rows } = await query('SELECT id, code, name, has_forecast FROM categories ORDER BY sort_order, id');
  res.json({ data: rows });
});

router.get('/suppliers', async (req, res) => {
  const { rows } = await query(`SELECT ${SUPPLIER_COLUMNS} FROM suppliers WHERE is_active ORDER BY lower(name)`);
  res.json({ data: rows });
});

router.post('/suppliers', requireOwner, async (req, res) => {
  const body = check(supplierCreate, req.body);
  const { rows } = await query(
    `INSERT INTO suppliers (name, phone, notes) VALUES ($1, $2, $3) RETURNING ${SUPPLIER_COLUMNS}`,
    [body.name, body.phone ?? null, body.notes || null],
  );
  res.status(201).json({ data: rows[0] });
});

router.patch('/suppliers/:id', requireOwner, async (req, res) => {
  const id = idParam(req);
  const body = check(supplierUpdate, req.body);
  const has = (key) => Object.hasOwn(body, key);

  const { rows } = await query(
    `UPDATE suppliers SET
       name = COALESCE($2, name),
       phone = CASE WHEN $3 THEN $4 ELSE phone END,
       notes = CASE WHEN $5 THEN $6 ELSE notes END,
       is_active = COALESCE($7, is_active)
     WHERE id = $1 RETURNING ${SUPPLIER_COLUMNS}`,
    [id, body.name ?? null, has('phone'), body.phone ?? null, has('notes'), body.notes || null, body.is_active ?? null],
  );
  if (!rows.length) throw notFound('Supplier tidak ditemukan.');
  res.json({ data: rows[0] });
});

export default router;
