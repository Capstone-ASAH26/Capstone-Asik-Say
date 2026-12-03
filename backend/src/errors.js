export class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (message = 'Data tidak ditemukan.') =>
  new AppError(404, 'NOT_FOUND', message);

export const conflict = (message, code = 'CONFLICT', details) =>
  new AppError(409, code, message, details);

export const validationError = (details) =>
  new AppError(400, 'VALIDATION_ERROR', 'Ada isian yang belum benar.', details);

export const unauthorized = (message = 'Sesi berakhir. Silakan masuk lagi.') =>
  new AppError(401, 'UNAUTHORIZED', message);

export const forbidden = (message = 'Fitur ini hanya untuk pemilik.') =>
  new AppError(403, 'FORBIDDEN', message);
