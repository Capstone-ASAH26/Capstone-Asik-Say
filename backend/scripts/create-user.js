import bcrypt from 'bcrypt';
import pg from 'pg';
import { createInterface } from 'node:readline/promises';

const [username, fullName, role = 'owner'] = process.argv.slice(2);
const url = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;

if (!username || !fullName || !['owner', 'staff'].includes(role)) {
  console.error('Pakai: npm run user:create -- <username> "<nama lengkap>" <owner|staff>');
  process.exit(1);
}
if (!url) {
  console.error('DATABASE_URL belum diisi di .env');
  process.exit(1);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const password = process.env.NEW_PASSWORD || (await prompt.question('Password (minimal 8 karakter): '));
prompt.close();

if (password.length < 8 || password.length > 72) {
  console.error('Password harus 8 sampai 72 karakter.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
  const { rows } = await client.query(
    `INSERT INTO users (username, full_name, password_hash, role)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash, is_active = TRUE
     RETURNING id, username, role`,
    [username.toLowerCase(), fullName, await bcrypt.hash(password, 10), role],
  );
  console.log(`Akun siap: ${rows[0].username} (${rows[0].role}), id ${rows[0].id}`);
} catch (err) {
  console.error('Gagal membuat akun:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
