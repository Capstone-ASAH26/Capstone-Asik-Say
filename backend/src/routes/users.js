import { Router } from 'express';
import bcrypt from 'bcrypt';
import Joi from 'joi';
import { query } from '../db.js';
import { conflict, notFound } from '../errors.js';
import { check, idParam } from '../validate.js';

const router = Router();

const HASH_ROUNDS = 10;
const COLUMNS = 'id, username, full_name, role, is_active';

const password = Joi.string().min(8).max(72).label('Password');
const fullName = Joi.string().trim().min(1).max(60).label('Nama');
const role = Joi.string().valid('owner', 'staff').label('Peran');

const createSchema = Joi.object({
  username: Joi.string().trim().lowercase().pattern(/^[a-z0-9_.]{3,30}$/).required().label('Username'),
  full_name: fullName.required(),
  password: password.required(),
  role: role.required(),
});

const updateSchema = Joi.object({
  full_name: fullName,
  password,
  role,
  is_active: Joi.boolean().label('Status aktif'),
}).min(1);

router.get('/', async (req, res) => {
  const { rows } = await query(`SELECT ${COLUMNS} FROM users ORDER BY id`);
  res.json({ data: rows });
});

router.post('/', async (req, res) => {
  const body = check(createSchema, req.body);
  const hash = await bcrypt.hash(body.password, HASH_ROUNDS);
  const { rows } = await query(
    `INSERT INTO users (username, full_name, password_hash, role)
     VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
    [body.username, body.full_name, hash, body.role],
  );
  res.status(201).json({ data: rows[0] });
});

router.patch('/:id', async (req, res) => {
  const id = idParam(req);
  const body = check(updateSchema, req.body);

  if (id === req.user.id && (body.is_active === false || (body.role && body.role !== 'owner'))) {
    throw conflict('Akun sendiri tidak bisa dinonaktifkan atau diubah perannya.');
  }

  const hash = body.password ? await bcrypt.hash(body.password, HASH_ROUNDS) : null;
  const { rows } = await query(
    `UPDATE users SET
       full_name = COALESCE($2, full_name),
       password_hash = COALESCE($3, password_hash),
       role = COALESCE($4, role),
       is_active = COALESCE($5, is_active)
     WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, body.full_name ?? null, hash, body.role ?? null, body.is_active ?? null],
  );
  if (!rows.length) throw notFound('Akun tidak ditemukan.');
  res.json({ data: rows[0] });
});

export default router;
