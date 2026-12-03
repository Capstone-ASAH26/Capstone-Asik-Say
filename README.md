# Stok per Ukuran

Aplikasi web pencatatan stok per ukuran untuk UMKM batik, dilengkapi perkiraan permintaan dan saran pesan ulang. Capstone Asah 2026 tim A26-CS231, learning path AI Full-Stack.

## Struktur

| Folder | Isi |
|---|---|
| `frontend/` | Aplikasi web |
| `backend/` | REST API Express, database PostgreSQL di Neon |
| `ml/` | Model perkiraan permintaan |
| `analysis/` | Analisis data |
| `docs/` | Kontrak API (`openapi.yaml`) dan dokumen teknis |

## Menjalankan backend

Butuh Node.js 22 atau lebih baru.

```bash
cd backend
cp .env.example .env   # isi DATABASE_URL, DATABASE_URL_DIRECT, JWT_SECRET
npm install
npm run db:migrate
npm run dev
```

Server jalan di `http://localhost:4000`. Cek `http://localhost:4000/api/v1/health`, dokumentasi API di `http://localhost:4000/api/docs`. Rincian ada di [backend/README.md](backend/README.md).

## Aturan repo

- File `.env` dan data UMKM (`.xlsx`, `.csv`) tidak masuk repo.
- Kontrak API di `docs/openapi.yaml` diperbarui setiap endpoint berubah.
