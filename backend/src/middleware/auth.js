import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';
import { forbidden, unauthorized } from '../errors.js';

// penanda password di token, supaya token lama tidak berlaku setelah password diganti
const passwordStamp = (passwordHash) =>
  createHmac('sha256', config.jwtSecret).update(passwordHash).digest('base64url').slice(0, 16);

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, pwd: passwordStamp(user.password_hash) }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.jwtExpiresDays}d`,
  });
}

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
    'SELECT id, username, full_name, role, password_hash FROM users WHERE id = $1 AND is_active',
    [payload.sub],
  );
  if (!rows.length) throw unauthorized();

  const { password_hash: passwordHash, ...user } = rows[0];
  if (payload.pwd !== passwordStamp(passwordHash)) throw unauthorized();

  req.user = user;
  next();
}

export function requireOwner(req, res, next) {
  if (req.user.role !== 'owner') throw forbidden();
  next();
}
