import { Router } from 'express';
import { query } from '../db.js';

const router = Router();

router.get('/health', async (req, res) => {
  const time = new Date().toISOString();
  try {
    await query('SELECT 1');
    res.json({ data: { status: 'ok', database: 'ok', time } });
  } catch (err) {
    console.error('health check gagal:', err.message);
    res.status(503).json({
      error: { code: 'SERVICE_UNAVAILABLE', message: 'Server sedang bermasalah. Coba lagi beberapa saat.' },
    });
  }
});

export default router;
