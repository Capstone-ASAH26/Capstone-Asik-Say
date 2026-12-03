# Backend

REST API Express untuk aplikasi Stok per Ukuran, Capstone A26-CS231. Database PostgreSQL di Neon, deploy di Vercel.

## Menjalankan di laptop

Butuh Node.js 22 atau lebih baru.

1. Salin `.env.example` jadi `.env`, lalu isi:
   - `DATABASE_URL` (pooled) dan `DATABASE_URL_DIRECT` (direct) dari dashboard Neon.
   - `JWT_SECRET` dengan teks acak, bisa dibuat lewat `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
2. `npm install`
3. `npm run db:migrate` untuk membuat tabel dan kategori awal. Aman dijalankan ulang.
4. `npm run user:create -- owner "Pemilik Toko" owner` untuk membuat akun pemilik pertama. Password diketik saat diminta.
5. `npm run dev`
6. Buka `http://localhost:4000/api/v1/health` dan `http://localhost:4000/api/docs`.

File `.env` tidak boleh masuk repo.

## Deploy ke Vercel

Deploy lewat Vercel CLI dari folder `backend`, project `asiksay-stok-api`, URL production `https://asiksay-stok-api.vercel.app`. Env di Vercel: `DATABASE_URL` (pooled), `JWT_SECRET`, `CORS_ORIGIN`.

```powershell
powershell -ExecutionPolicy Bypass -File deploy-vercel.ps1
```

Script membuat `src/openapi-spec.js` dari `../docs/openapi.yaml` supaya `/api/docs` jalan di Vercel (file itu tidak masuk repo), mengisi env dari `.env` tanpa menampilkan nilainya, lalu deploy production.

## Yang sudah jalan

| Bagian | Endpoint |
|---|---|
| Auth | `POST /auth/login`, `GET /auth/me` |
| Pengguna | `GET /users`, `POST /users`, `PATCH /users/:id` |
| Master | `GET /categories`, `GET /suppliers`, `POST /suppliers`, `PATCH /suppliers/:id` |
| Produk | `GET /products`, `POST /products`, `GET /products/:id`, `PATCH /products/:id`, `DELETE /products/:id`, `POST /products/:id/variants`, `PATCH /variants/:id`, `DELETE /variants/:id` |
| Stok | `POST /stock-movements`, `GET /stock-movements`, `POST /stock-movements/:id/reverse` |
| Stock opname | `POST /stock-opnames`, `GET /stock-opnames` |
| Dashboard | `GET /dashboard/summary`, `GET /dashboard/low-stock` |
| Sistem | `GET /health` |

Belum dibuat: `/dashboard/sales`, saran pesan ulang, perkiraan, draf pesan, dan `/ai/status`. Rincian request dan response ada di `/api/docs`.

## Tes

Tes memakai database PostgreSQL lokal yang dikosongkan setiap kali jalan, jadi jangan diarahkan ke Neon. Tes menolak alamat selain localhost.

```bash
docker run -d --name stok-test -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=stok_test -p 127.0.0.1:5433:5432 postgres:17-alpine
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/stok_test npm test
```

Di PowerShell, isi dulu `$env:TEST_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5433/stok_test"` lalu `npm test`.

## Struktur

| Lokasi | Isi |
|---|---|
| `src/app.js` | Aplikasi Express, dipakai Vercel sebagai entry |
| `local.js` | Menjalankan server di laptop |
| `src/routes/` | Endpoint per fitur |
| `src/middleware/auth.js` | Cek token dan peran |
| `src/middleware/error.js` | Format error `{ error: { code, message, details } }` |
| `src/validate.js` | Validasi input dengan Joi, pesan Bahasa Indonesia |
| `src/stock.js` | Ubah stok dan catat ke `stock_movements` dalam satu transaksi |
| `tests/` | Tes endpoint dengan `node:test` |
| `db/schema.sql`, `db/seed.sql` | Skema dan data awal |
| `scripts/migrate.js` | Menjalankan skema dan seed ke Neon |
| `scripts/create-user.js` | Membuat akun atau mengganti password dari terminal |
| `../docs/openapi.yaml` | Kontrak API, tampil di `/api/docs` |

## Catatan keamanan

- Password disimpan sebagai hash bcrypt, tidak pernah dikirim balik lewat API.
- Token JWT berlaku 7 hari. Akun yang dinonaktifkan langsung tertolak walaupun tokennya masih berlaku, dan token lama tidak berlaku lagi setelah password diganti.
- Respons API membawa header `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, dan data yang butuh login dikirim dengan `Cache-Control: no-store`.
- Login ditolak sementara setelah 10 kali gagal dalam 15 menit dari IP yang sama.
- Stok hanya berubah lewat catatan stok. Catatan tidak pernah diubah atau dihapus, salah input dibatalkan dengan catatan pembalik.
