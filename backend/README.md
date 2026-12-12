# Backend Stok per Ukuran

REST API untuk aplikasi pencatatan stok batik per ukuran. Pemilik dan karyawan toko mencatat barang masuk, barang keluar, dan hitung fisik. Backend menjaga angka stok selalu cocok dengan riwayatnya, lalu memberi saran kapan dan berapa banyak harus pesan atau produksi ulang.

Capstone Asah 2026, tim A26-CS231, learning path AI Full-Stack.

- Production: `https://asiksay-stok-api.vercel.app/api/v1`
- Dokumentasi interaktif: `https://asiksay-stok-api.vercel.app/api/docs`
- Kontrak API: [`docs/openapi.yaml`](../docs/openapi.yaml)

## Daftar isi

1. [Teknologi](#teknologi)
2. [Prinsip desain](#prinsip-desain)
3. [Status stok](#status-stok)
4. [Saran pesan ulang](#saran-pesan-ulang)
5. [Mulai cepat](#mulai-cepat)
6. [Endpoint](#endpoint)
7. [Format respons](#format-respons)
8. [Tes](#tes)
9. [Deploy](#deploy)
10. [Keamanan](#keamanan)
11. [Struktur folder](#struktur-folder)

## Teknologi

| Bagian | Pilihan |
|---|---|
| Runtime | Node.js 22, Express 5, ES modules |
| Database | PostgreSQL di Neon, driver `pg` |
| Validasi | Joi, pesan error dalam Bahasa Indonesia |
| Auth | JWT HS256 dan bcrypt |
| Deploy | Vercel Functions |
| Dokumentasi | OpenAPI 3.1, ditampilkan dengan Swagger UI |
| Tes | `node:test` dengan PostgreSQL lokal |

## Prinsip desain

**Stok tidak pernah diubah langsung.** Setiap perubahan stok lewat satu fungsi, `applyMovement` di `src/stock.js`, yang mengubah stok dan menulis baris di `stock_movements` dalam satu transaksi. Stok sekarang selalu bisa ditelusuri dari riwayat.

**Riwayat tidak bisa dihapus.** Catatan yang salah input dibatalkan dengan catatan pembalik, catatan lama tetap ada.

**Semua atau tidak sama sekali.** Satu kiriman bisa berisi banyak ukuran. Kalau satu ukuran stoknya kurang, tidak ada yang tersimpan dan respons menyebut ukuran mana yang kurang.

**Aman dari request bersamaan.** Baris ukuran dikunci dengan `SELECT ... FOR UPDATE` urut id, jadi dua karyawan yang mencatat ukuran sama di waktu yang sama tidak membuat stok minus.

**Kiriman ganda tidak tercatat dua kali.** Frontend boleh mengirim `batch_id`. Kiriman kedua dengan `batch_id` yang sama dibalas dengan hasil kiriman pertama.

**Angka bisnis disimpan di database, bukan di kode.** Parameter rumus pesan ulang dan proporsi ukuran bisa diubah tanpa deploy ulang.

## Status stok

Status dihitung per ukuran. Status produk mengikuti ukuran yang paling parah.

| Status | Kapan |
|---|---|
| `out` | Stok 0 |
| `low` | Stok di bawah batas minimum ukuran itu |
| `safe` | Stok sama dengan atau di atas batas minimum |

Batas minimum per ukuran bawaannya 2 dan bisa diubah pemilik lewat `PATCH /variants/:id`.

## Saran pesan ulang

Rumus mengikuti notebook Data Science tim (4 Des 2026). Saran dihitung per kategori, lalu dibagi ke tiap ukuran. Implementasinya di `src/reorder.js`, endpointnya `GET /reorder-suggestions`.

| Simbol | Arti | Sumber |
|---|---|---|
| `d` | Rata rata terjual per hari buka | Rekap penjualan bulan yang sama dibagi hari buka. Kalau tidak ada, penjualan 30 hari terakhir di aplikasi dibagi 30 |
| `L` | Lead time (hari) | `reorder_params` |
| `R` | Periode tinjau (hari), bawaan 7 | `reorder_params` |
| `z` | Faktor tingkat layanan, bawaan 1,65 (sekitar 95%) | `reorder_params` |

Langkah hitung:

1. Safety stock `SS = z × √(d × L)`.
2. Batas stok kritis `ROP = d × L + SS`. Batas minimum kategori = `⌈ROP⌉`, atau angka yang diisi pemilik.
3. Kategori **hampir habis** kalau total stoknya di bawah batas minimum.
4. Target stok `T = max(d × (L + R) + SS, batas minimum)`. Kebutuhan = `⌈T − stok⌉`.
5. Ambil dari supplier: dibulatkan ke atas ke kelipatan minimal pesanan (misalnya 1 kodi = 20 pcs). Produksi sendiri: dibatasi kapasitas mingguan × jumlah minggu lead time, sisanya dicatat untuk produksi berikutnya.
6. Saran dan batas minimum dibagi ke ukuran sesuai proporsi kelompok pria atau wanita dengan metode sisa terbesar. 6XL sampai 8XL adalah ukuran pesanan, jadi tidak diberi saran stok. Aksesoris memakai satu baris All Size.

Data pendukung:

| Tabel | Isi | Status angka |
|---|---|---|
| `reorder_params` | Sumber, lead time, periode tinjau, z, minimal pesanan, kapasitas, dan batas minimum manual per kategori | Asumsi sampai dikonfirmasi owner. Menjadi `is_assumption = false` setelah diubah pemilik |
| `size_proportions` | Proporsi ukuran kelompok pria dan wanita | Sintetis |
| `monthly_sales` | Rekap penjualan bulanan per kategori dan hari buka | Diisi lewat `npm run sales:import` dari file di luar repo |

Kategori daster, gamis, dan sprei belum punya data penjualan dan parameter, jadi tidak diberi saran. Statusnya tetap dari batas minimum per ukuran. Pemilik bisa mengisi parameternya lewat `PUT /reorder-params/:categoryId`.

Hasil backend dicocokkan dengan `contoh_output_reorder.json` dan empat skenario uji dari notebook di `tests/reorder-ds.test.js`.

## Mulai cepat

Butuh Node.js 22 atau lebih baru.

```bash
cp .env.example .env
npm install
npm run db:migrate
npm run user:create -- owner "Pemilik Toko" owner
npm run dev
```

| Variabel | Isi |
|---|---|
| `DATABASE_URL` | Connection string Neon versi pooled |
| `DATABASE_URL_DIRECT` | Connection string Neon versi direct, dipakai migrasi dan script |
| `JWT_SECRET` | Teks acak minimal 32 karakter |
| `CORS_ORIGIN` | Alamat frontend, boleh lebih dari satu dipisah koma |
| `PORT` | Bawaannya 4000 |

`JWT_SECRET` bisa dibuat dengan:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Setelah server jalan, buka `http://localhost:4000/api/v1/health` untuk cek koneksi database dan `http://localhost:4000/api/docs` untuk mencoba endpoint.

### Script

| Perintah | Fungsi |
|---|---|
| `npm run db:migrate` | Membuat tabel dan kategori awal, lalu menjalankan migrasi yang belum jalan. Aman dijalankan ulang |
| `npm run user:create -- <username> "<nama>" <owner\|staff>` | Membuat akun atau mengganti password |
| `npm run sales:import -- <path csv> [tahun]` | Mengisi rekap penjualan bulanan dari `penjualan_bulanan_asli.csv` hasil notebook Data Science. Tahun bawaan 2025. Aman dijalankan ulang |
| `npm run seed:demo` | Mengisi data produk simulasi untuk uji coba |

### Migrasi

Skema awal ada di `db/schema.sql`. Perubahan setelahnya ditulis sebagai file baru di `db/migrations/`, lalu didaftarkan di urutan `MIGRATIONS` pada `scripts/migrations.js`. Migrasi yang sudah jalan dicatat di tabel `schema_migrations`.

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
| | `GET /dashboard/sales` | Pemilik |
| Saran pesan ulang | `GET /reorder-suggestions` | Pemilik |
| Parameter rumus | `GET /reorder-params`, `PUT /reorder-params/:categoryId`, `GET /size-proportions` | Pemilik |
| Perkiraan permintaan | `GET /forecasts` | Pemilik |
| Sistem | `GET /health` | Publik |

Menunggu layanan FastAPI tim AI: `POST /forecasts/refresh`, draf pesan, dan `/ai/status`. Sampai layanan itu tersambung, `GET /forecasts` memakai baseline dari rekap penjualan atau riwayat 30 hari.

## Format respons

Sukses:

```json
{
  "data": { "id": 12, "name": "Kemeja Katun Parang Biru" },
  "meta": { "page": 1, "limit": 20, "total": 48 }
}
```

`meta` berisi info halaman atau keterangan data, dan tidak selalu ada.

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

`message` siap ditampilkan ke pengguna. `code` dipakai frontend untuk menentukan tindakan.

## Tes

Tes berjalan ke PostgreSQL lokal yang dikosongkan setiap kali jalan. Helper tes menolak alamat selain localhost, jadi database production tidak bisa tersentuh.

```powershell
docker run -d --name stok-test -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=stok_test -p 127.0.0.1:5433:5432 postgres:17-alpine
$env:TEST_DATABASE_URL = "postgresql://postgres:postgres@127.0.0.1:5433/stok_test"
npm test
```

Tes kecocokan dengan notebook Data Science butuh folder `output` notebook, karena data penjualan UMKM tidak disimpan di repo. Tanpa variabel ini tes tersebut dilewati.

```powershell
$env:DS_OUTPUT_DIR = "<folder output notebook Data Science>"
npm test
```

| File | Yang dites |
|---|---|
| `tests/opnames.test.js` | Hitung fisik, selisih jadi catatan stok, akses pemilik saja |
| `tests/dashboard.test.js` | Ringkasan stok, gerak hari ini dalam WIB, urutan stok menipis |
| `tests/reorder.test.js` | Rumus pesan ulang, pembagian per ukuran, parameter, dashboard penjualan, perkiraan baseline |
| `tests/reorder-ds.test.js` | Hasil sama persis dengan `contoh_output_reorder.json` dan empat skenario notebook |
| `tests/security.test.js` | Token palsu dan kedaluwarsa, akses per peran, input di luar kontrak, header, batas login |

## Deploy

Project Vercel `asiksay-stok-api`. Deploy dari folder `backend`:

```powershell
powershell -ExecutionPolicy Bypass -File deploy-vercel.ps1
```

Script membuat `src/openapi-spec.js` dari `../docs/openapi.yaml` supaya `/api/docs` jalan di Vercel, mengisi env dari `.env` tanpa menampilkan nilainya, lalu deploy production. `src/openapi-spec.js` tidak masuk repo.

Kalau ada migrasi baru, jalankan `npm run db:migrate` ke database production sebelum deploy.

## Keamanan

- Password disimpan sebagai hash bcrypt dan tidak pernah dikirim balik lewat API.
- Token JWT berlaku 7 hari. Akun yang dinonaktifkan langsung tertolak, dan token lama tidak berlaku setelah password diganti.
- Login ditolak sementara setelah 10 kali gagal dalam 15 menit dari IP yang sama.
- Semua query memakai parameter, dan field di luar kontrak API ditolak.
- Error tidak membocorkan stack trace atau detail database.
- Respons membawa header `X-Content-Type-Options`, `X-Frame-Options`, dan `Referrer-Policy`. Data yang butuh login dikirim dengan `Cache-Control: no-store`.
- File `.env` dan data penjualan UMKM tidak masuk repo.

## Struktur folder

```
backend/
  local.js               server untuk laptop
  vercel.json            konfigurasi Vercel
  deploy-vercel.ps1      script deploy production
  db/
    schema.sql           skema awal: tabel, constraint, index
    seed.sql             kategori awal
    migrations/          perubahan skema setelah skema awal
  scripts/
    migrate.js           skema, seed, dan migrasi
    migrations.js        urutan dan pencatatan migrasi
    create-user.js       membuat akun atau mengganti password
    import-sales.js      mengisi rekap penjualan bulanan
    sales-csv.js         membaca CSV rekap penjualan
    seed-demo.js         data produk simulasi
  src/
    app.js               aplikasi Express, entry untuk Vercel
    config.js            membaca dan mengecek env
    db.js                pool koneksi dan helper transaksi
    stock.js             aturan status dan pencatatan stok
    reorder.js           rumus saran pesan ulang
    sales.js             filter penjualan dan tanggal WIB
    validate.js          validasi Joi dan pesan Bahasa Indonesia
    errors.js            jenis error aplikasi
    middleware/          cek token, peran, dan format error
    routes/              endpoint per fitur
  tests/                 tes endpoint dan rumus
```
