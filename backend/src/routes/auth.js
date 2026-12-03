import { Router } from 'express';
import bcrypt from 'bcrypt';
import Joi from 'joi';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db.js';
import { AppError } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { check } from '../validate.js';

const router = Router();

const MAX_FAILED = 10;
const WINDOW_MINUTES = 15;

// dipakai saat username tidak ada, supaya lama respons tetap sama
const DUMMY_HASH = '$2b$10$4H4FYhLtCgiKwnuiTlZdUeYGeH.XdkTPgIbuzoszBikle50QQPct2';

const loginSchema = Joi.object({
  username: Joi.string().trim().lowercase().max(30).required().label('Username'),
  password: Joi.string().max(72).required().label('Password'),
});

router.post('/auth/login', async (req, res) => {
  const { username, password } = check(loginSchema, req.body);
  const ip = req.ip || 'unknown';

  const { rows: failed } = await query(
    `SELECT count(*)::int AS total FROM login_attempts
     WHERE ip = $1 AND created_at > now() - make_interval(mins => $2)`,
    [ip, WINDOW_MINUTES],
  );
  if (failed[0].total >= MAX_FAILED) {
    throw new AppError(429, 'RATE_LIMITED', `Terlalu banyak percobaan. Coba lagi ${WINDOW_MINUTES} menit lagi.`);
  }

  const { rows } = await query(
    'SELECT id, username, full_name, role, password_hash FROM users WHERE username = $1 AND is_active',
    [username],
  );
  const user = rows[0];
  const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);

  if (!user || !match) {
    await query('INSERT INTO login_attempts (ip) VALUES ($1)', [ip]);
    await query("DELETE FROM login_attempts WHERE created_at < now() - interval '1 day'");
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Username atau password salah.');
  }

  const expiresAt = new Date(Date.now() + config.jwtExpiresDays * 24 * 60 * 60 * 1000);
  const token = jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.jwtExpiresDays}d`,
  });

  res.json({
    data: {
      token,
      expires_at: expiresAt.toISOString(),
      user: { id: user.id, username: user.username, full_name: user.full_name, role: user.role },
    },
  });
});

router.get('/auth/me', requireAuth, (req, res) => {
  res.json({ data: req.user });
});

export default router;
