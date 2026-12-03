# Backend Stok per Ukuran

REST API untuk aplikasi pencatatan stok batik per ukuran. Pemilik dan karyawan toko mencatat barang masuk, barang keluar, dan hitung fisik. Backend menjaga supaya angka stok selalu cocok dengan riwayatnya.

Capstone Asah 2026, tim A26-CS231, learning path AI Full-Stack.

| Bagian | Pilihan |
|---|---|
| Runtime | Node.js 22, Express 5, ES modules |
| Database | PostgreSQL di Neon, driver `pg` |
| Validasi | Joi, pesan error dalam Bahasa Indonesia |
| Auth | JWT HS256 dan bcrypt |
| Deploy | Vercel Functions |
| Dokumentasi | OpenAPI 3.1, tampil sebagai Swagger UI di `/api/docs` |
| Tes | `node:test` dengan PostgreSQL lokal |

## Prinsip desain

**Stok tidak pernah diubah langsung.** Setiap perubahan angka stok lewat satu fungsi, `applyMovement` di `src/stock.js`. Fungsi ini mengubah stok dan menulis baris di `stock_movements` dalam transaksi yang sama. Hasilnya, stok sekarang selalu bisa ditelusuri dari riwayat.

**Riwayat tidak bisa dihapus.** Catatan yang salah input dibatalkan dengan catatan pembalik. Catatan lamanya tetap ada, jadi jejaknya utuh.

**Semua atau tidak sama sekali.** Satu kiriman bisa berisi banyak ukuran. Kalau satu ukuran stoknya kurang, tidak ada yang tersimpan, dan respons menyebut ukuran mana yang kurang.

**Aman dari dua request bersamaan.** Baris ukuran dikunci dengan `SELECT ... FOR UPDATE` urut id, jadi dua karyawan yang mencatat ukuran sama di waktu yang sama tidak membuat stok minus.

**Tombol simpan yang tertekan dua kali tidak tercatat dua kali.** Frontend boleh mengirim `batch_id`. Kiriman kedua dengan `batch_id` yang sama dibalas dengan hasil kiriman pertama.

## Aturan status stok

Status dihitung per ukuran:

| Status | Kapan |
|---|---|
| `out` | Stok 0 |
| `low` | Stok di bawah batas minimum ukuran itu |
| `safe` | Stok sama dengan atau di atas batas minimum |

Status produk mengikuti ukuran yang paling parah. Batas minimum diatur per ukuran, bawaannya 2.

## Mulai cepat

Butuh Node.js 22 atau lebih baru.

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run user:create -- owner "Pemilik Toko" owner
npm run dev
```

Isi `.env` sebelum `db:migrate`:

| Variabel | Isi |
|---|---|
| `DATABASE_URL` | Connection string Neon versi pooled |
| `DATABASE_URL_DIRECT` | Connection string Neon versi direct, dipakai migrasi |
| `JWT_SECRET` | Teks acak minimal 32 karakter |
| `CORS_ORIGIN` | Alamat frontend, boleh lebih dari satu dipisah koma |
| `PORT` | Bawaannya 4000 |

`JWT_SECRET` bisa dibuat dengan:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

`db:migrate` membuat tabel dan kategori awal, aman dijalankan ulang. `user:create` meminta password saat dijalankan.

Setelah server jalan, buka `http://localhost:4000/api/v1/health` untuk cek koneksi database dan `http://localhost:4000/api/docs` untuk mencoba endpoint.

## Endpoint

Semua endpoint ada di bawah `/api/v1`. Selain login dan health, request wajib membawa header `Authorization: Bearer <token>`.

| Fitur | Endpoint | Akses |
|---|---|---|
| Login | `POST /auth/login`, `GET /auth/me` | Semua |
| Pengguna | `GET /users`, `POST /users`, `PATCH /users/:id` | Pemilik |
| Kategori | `GET /categories` | Pemilik, karyawan |
| Supplier | `GET /suppliers` | Pemilik, karyawan |
| | `POST /suppliers`, `PATCH /suppliers/:id` | Pemilik |
| Produk | `GET /products`, `GET /products/:id` | Pemilik, karyawan |
| | `POST /products`, `PATCH /products/:id`, `DELETE /products/:id` | Pemilik |
| Ukuran | `POST /products/:id/variants`, `PATCH /variants/:id`, `DELETE /variants/:id` | Pemilik |
| Barang masuk dan keluar | `POST /stock-movements`, `GET /stock-movements` | Pemilik, karyawan |
| Batalkan catatan | `POST /stock-movements/:id/reverse` | Pemilik |
| Stock opname | `POST /stock-opnames`, `GET /stock-opnames` | Pemilik |
| Dashboard | `GET /dashboard/summary`, `GET /dashboard/low-stock` | Pemilik, karyawan |
| Sistem | `GET /health` | Publik |

Belum dibuat: `/dashboard/sales`, saran pesan ulang, perkiraan permintaan, draf pesan, dan `/ai/status`. Rincian request dan response ada di [`docs/openapi.yaml`](../docs/openapi.yaml).

## Format respons

Sukses:

```json
{
  "data": { "id": 12, "name": "Kemeja Katun Parang Biru" },
  "meta": { "page": 1, "limit": 20, "total": 48 }
}
```

`meta` hanya ada di daftar yang memakai halaman.

Gagal:

```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Stok tidak cukup untuk 1 ukuran. Tidak ada yang disimpan.",
    "details": [
      { "variant_id": 42, "size_label": "XL", "product_name": "Kemeja Katun Parang Biru", "requested": 3, "available": 1 }
    ]
  }
}
```

`message` siap ditampilkan langsung ke pengguna. `code` dipakai frontend untuk menentukan tindakan.

## Tes

Tes berjalan ke PostgreSQL lokal yang dikosongkan setiap kali jalan. Helper tes menolak alamat selain localhost, jadi database Neon tidak bisa tersentuh.

```bash
docker run -d --name stok-test -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=stok_test -p 127.0.0.1:5433:5432 postgres:17-alpine
TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/stok_test npm test
```

Di PowerShell:

```powershell
$env:TEST_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5433/stok_test"
npm test
```

| File | Yang dites |
|---|---|
| `tests/opnames.test.js` | Hitung fisik, selisih jadi catatan stok, akses pemilik saja |
| `tests/dashboard.test.js` | Ringkasan stok, gerak hari ini dalam WIB, urutan stok menipis |
| `tests/security.test.js` | Token palsu dan kedaluwarsa, akses per peran, input di luar kontrak, header, batas login |

## Deploy ke Vercel

Project Vercel `asiksay-stok-api`, URL production `https://asiksay-stok-api.vercel.app`. Deploy dari folder `backend`:

```powershell
powershell -ExecutionPolicy Bypass -File deploy-vercel.ps1
```

Script ini membuat `src/openapi-spec.js` dari `../docs/openapi.yaml` supaya `/api/docs` jalan di Vercel, mengisi env dari `.env` tanpa menampilkan nilainya, lalu deploy production. `src/openapi-spec.js` tidak masuk repo.

Env di Vercel: `DATABASE_URL` versi pooled, `JWT_SECRET`, dan `CORS_ORIGIN` berisi domain frontend.

## Keamanan

- Password disimpan sebagai hash bcrypt dan tidak pernah dikirim balik lewat API.
- Token JWT berlaku 7 hari. Akun yang dinonaktifkan langsung tertolak, dan token lama tidak berlaku lagi setelah password diganti.
- Login ditolak sementara setelah 10 kali gagal dalam 15 menit dari IP yang sama.
- Semua query memakai parameter, dan field di luar kontrak API ditolak.
- Error tidak membocorkan stack trace atau detail database.
- Respons membawa header `X-Content-Type-Options`, `X-Frame-Options`, dan `Referrer-Policy`. Data yang butuh login dikirim dengan `Cache-Control: no-store`.

## Struktur folder

```
backend/
  local.js               server untuk laptop
  vercel.json            konfigurasi Vercel
  deploy-vercel.ps1      script deploy production
  db/
    schema.sql           tabel, constraint, dan index
    seed.sql             kategori awal
  scripts/
    migrate.js           menjalankan skema dan seed
    create-user.js       membuat akun atau mengganti password
  src/
    app.js               aplikasi Express, entry untuk Vercel
    config.js            membaca dan mengecek env
    db.js                pool koneksi dan helper transaksi
    stock.js             aturan status dan pencatatan stok
    validate.js          validasi Joi dan pesan Bahasa Indonesia
    errors.js            jenis error aplikasi
    middleware/          cek token, peran, dan format error
    routes/              endpoint per fitur
  tests/                 tes endpoint
```

File `.env` dan data UMKM tidak masuk repo.
