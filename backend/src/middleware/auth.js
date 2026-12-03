import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';
import { forbidden, unauthorized } from '../errors.js';

export async function requireAuth(req, res, next) {
  const [scheme, token] = (req.get('authorization') || '').split(' ');
  if (scheme !== 'Bearer' || !token) throw unauthorized();

  let payload;
  try {
    payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw unauthorized();
  }

  // cek ke database supaya akun yang dinonaktifkan langsung tertolak
  const { rows } = await query(
    'SELECT id, username, full_name, role FROM users WHERE id = $1 AND is_active',
    [payload.sub],
  );
  if (!rows.length) throw unauthorized();

  req.user = rows[0];
  next();
}

export function requireOwner(req, res, next) {
  if (req.user.role !== 'owner') throw forbidden();
  next();
}
