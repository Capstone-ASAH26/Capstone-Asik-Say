-- Saran pesan ulang mengikuti notebook Data Science 4 Des 2026.
-- Angka parameter dan proporsi ukuran masih ASUMSI/SINTETIS, bisa diubah tanpa ganti kode.

BEGIN;

-- kelompok ukuran untuk membagi saran per ukuran
ALTER TABLE categories
  ADD COLUMN size_group TEXT CHECK (size_group IN ('pria', 'wanita', 'aksesoris'));

UPDATE categories SET size_group = 'pria'      WHERE code IN ('kemeja_katun', 'kemeja_furing', 'hem_katun', 'hem_furing');
UPDATE categories SET size_group = 'wanita'    WHERE code IN ('tunik_katun', 'tunik_furing', 'blus', 'daster', 'gamis');
UPDATE categories SET size_group = 'aksesoris' WHERE code IN ('sarung', 'udeng');

-- parameter rumus per kategori
CREATE TABLE reorder_params (
  category_id        INTEGER PRIMARY KEY REFERENCES categories (id),
  source             TEXT NOT NULL CHECK (source IN ('own_production', 'supplier')),
  lead_time_days     INTEGER NOT NULL CHECK (lead_time_days BETWEEN 1 AND 180),
  review_period_days INTEGER NOT NULL DEFAULT 7 CHECK (review_period_days BETWEEN 1 AND 90),
  service_z          NUMERIC(4, 2) NOT NULL DEFAULT 1.65 CHECK (service_z BETWEEN 0 AND 4),
  min_order_qty      INTEGER NOT NULL DEFAULT 0 CHECK (min_order_qty BETWEEN 0 AND 10000),
  weekly_capacity    INTEGER CHECK (weekly_capacity IS NULL OR weekly_capacity BETWEEN 1 AND 100000),
  min_stock_override INTEGER CHECK (min_stock_override IS NULL OR min_stock_override BETWEEN 0 AND 100000),
  is_assumption      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by         INTEGER REFERENCES users (id),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT reorder_params_capacity CHECK (source = 'supplier' OR weekly_capacity IS NOT NULL)
);
CREATE TRIGGER reorder_params_updated_at BEFORE UPDATE ON reorder_params
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO reorder_params (category_id, source, lead_time_days, min_order_qty, weekly_capacity)
SELECT c.id, v.source, v.lead_time, v.moq, v.capacity
FROM (VALUES
  ('kemeja_katun',  'own_production', 7,  0,  100),
  ('hem_katun',     'own_production', 7,  0,  100),
  ('kemeja_furing', 'own_production', 7,  0,  100),
  ('hem_furing',    'own_production', 7,  0,  100),
  ('tunik_katun',   'supplier',       14, 20, NULL),
  ('blus',          'supplier',       14, 20, NULL),
  ('tunik_furing',  'supplier',       14, 20, NULL),
  ('sarung',        'supplier',       14, 20, NULL),
  ('udeng',         'supplier',       14, 20, NULL)
) AS v (code, source, lead_time, moq, capacity)
JOIN categories c ON c.code = v.code
ON CONFLICT (category_id) DO NOTHING;

-- proporsi ukuran per kelompok, ukuran pesanan tidak diberi saran stok
CREATE TABLE size_proportions (
  size_group    TEXT NOT NULL CHECK (size_group IN ('pria', 'wanita')),
  size_label    TEXT NOT NULL,
  share         NUMERIC(6, 4) NOT NULL CHECK (share >= 0 AND share <= 1),
  is_order_only BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order    INTEGER NOT NULL,
  PRIMARY KEY (size_group, size_label)
);

INSERT INTO size_proportions (size_group, size_label, share, is_order_only, sort_order) VALUES
  ('pria', 'S',   0.04,  FALSE, 1), ('pria', 'M',   0.10,  FALSE, 2), ('pria', 'L',   0.17,  FALSE, 3),
  ('pria', 'XL',  0.28,  FALSE, 4), ('pria', 'XXL', 0.23,  FALSE, 5), ('pria', '3XL', 0.09,  FALSE, 6),
  ('pria', '4XL', 0.04,  FALSE, 7), ('pria', '5XL', 0.03,  FALSE, 8), ('pria', '6XL', 0.010, TRUE,  9),
  ('pria', '7XL', 0.006, TRUE, 10), ('pria', '8XL', 0.004, TRUE, 11),
  ('wanita', 'S',   0.06,  FALSE, 1), ('wanita', 'M',   0.13,  FALSE, 2), ('wanita', 'L',   0.20,  FALSE, 3),
  ('wanita', 'XL',  0.26,  FALSE, 4), ('wanita', 'XXL', 0.20,  FALSE, 5), ('wanita', '3XL', 0.07,  FALSE, 6),
  ('wanita', '4XL', 0.04,  FALSE, 7), ('wanita', '5XL', 0.02,  FALSE, 8), ('wanita', '6XL', 0.010, TRUE,  9),
  ('wanita', '7XL', 0.006, TRUE, 10), ('wanita', '8XL', 0.004, TRUE, 11)
ON CONFLICT DO NOTHING;

-- rekap penjualan bulanan per kategori, diisi lewat scripts/import-sales.js
CREATE TABLE monthly_sales (
  category_id INTEGER NOT NULL REFERENCES categories (id),
  year        INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  month       INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  units_sold  INTEGER NOT NULL CHECK (units_sold >= 0),
  open_days   INTEGER NOT NULL CHECK (open_days BETWEEN 1 AND 31),
  imported_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (category_id, year, month)
);

COMMIT;
