const required = ['DATABASE_URL', 'JWT_SECRET'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  throw new Error(`Environment variable belum diisi: ${missing.join(', ')}`);
}
if (process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET minimal 32 karakter.');
}

export const config = {
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresDays: 7,
  port: Number(process.env.PORT) || 4000,
  corsOrigins: parseOrigins(process.env.CORS_ORIGIN || 'http://localhost:5173'),
  isProduction: process.env.NODE_ENV === 'production',
};

// "*" berarti semua origin boleh
function parseOrigins(value) {
  const list = value.split(',').map((origin) => origin.trim()).filter(Boolean);
  return list.includes('*') ? '*' : list;
}
