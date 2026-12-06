import { AppError } from '../errors.js';

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Alamat API tidak ditemukan.' },
  });
}

// pg error code -> response
const PG_ERRORS = {
  '23505': [409, 'CONFLICT', 'Data yang sama sudah ada.'],
  '23503': [400, 'VALIDATION_ERROR', 'Data yang dirujuk tidak ada.'],
  '23514': [400, 'VALIDATION_ERROR', 'Ada isian yang tidak sesuai aturan.'],
  '22P02': [400, 'VALIDATION_ERROR', 'Format isian tidak valid.'],
};

// nama constraint -> response yang lebih jelas
const CONSTRAINT_ERRORS = {
  users_username_key: [409, 'CONFLICT', 'Username sudah dipakai.'],
  products_name_unique: [409, 'CONFLICT', 'Produk dengan nama ini sudah ada.'],
  variants_product_size_unique: [409, 'CONFLICT', 'Ukuran ini sudah ada di produk ini.'],
  stock_movements_reverses_id_key: [409, 'NOT_REVERSIBLE', 'Catatan ini sudah pernah dibatalkan.'],
};

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof AppError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details && { details: err.details }) },
    });
  }

  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Format JSON tidak valid.' },
    });
  }

  // error lain dari express.json, misalnya isi terlalu besar
  if (err.expose && err.status >= 400 && err.status < 500) {
    const message = err.status === 413 ? 'Isi request terlalu besar.' : 'Isi request tidak bisa dibaca.';
    return res.status(err.status).json({ error: { code: 'VALIDATION_ERROR', message } });
  }

  const pgError = CONSTRAINT_ERRORS[err.constraint] || PG_ERRORS[err.code];
  if (pgError) {
    const [status, code, message] = pgError;
    return res.status(status).json({ error: { code, message } });
  }

  console.error(err);
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Terjadi kesalahan di server. Coba lagi beberapa saat.' },
  });
}
