-- Stok per Ukuran, skema PostgreSQL (Neon)
-- Jalankan lewat direct connection, bukan pooled.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- users
CREATE TABLE users (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_.]{3,30}$'),
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 60),
  role          TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- login_attempts: percobaan login yang gagal, untuk membatasi tebak password
CREATE TABLE login_attempts (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ip         TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_ip_time ON login_attempts (ip, created_at DESC);

-- categories
CREATE TABLE categories (
  id           INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         TEXT NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  name         TEXT NOT NULL UNIQUE,
  has_forecast BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order   INTEGER NOT NULL DEFAULT 0
);

-- suppliers
CREATE TABLE suppliers (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  phone      TEXT CHECK (phone IS NULL OR phone ~ '^\+?[0-9]{8,15}$'),
  notes      TEXT,
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER suppliers_updated_at BEFORE UPDATE ON suppliers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- products
CREATE TABLE products (
  id             INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id    INTEGER NOT NULL REFERENCES categories (id),
  name           TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  source         TEXT NOT NULL CHECK (source IN ('own_production', 'supplier')),
  supplier_id    INTEGER REFERENCES suppliers (id),
  lead_time_days INTEGER NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 180),
  photo_url      TEXT,
  notes          TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT products_supplier_matches_source
    CHECK (source = 'supplier' OR supplier_id IS NULL)
);
CREATE UNIQUE INDEX products_name_unique ON products (lower(name)) WHERE is_active;
CREATE INDEX products_name_trgm ON products USING gin (lower(name) gin_trgm_ops);
CREATE INDEX products_category ON products (category_id) WHERE is_active;
CREATE TRIGGER products_updated_at BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- variants: satu baris per produk per ukuran
CREATE TABLE variants (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products (id),
  size_label TEXT NOT NULL CHECK (length(trim(size_label)) BETWEEN 1 AND 20),
  sort_order INTEGER NOT NULL DEFAULT 0,
  stock      INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  min_stock  INTEGER NOT NULL DEFAULT 2 CHECK (min_stock >= 0),
  location   TEXT CHECK (location IS NULL OR length(location) <= 60),
  is_active  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX variants_product_size_unique ON variants (product_id, upper(size_label)) WHERE is_active;
CREATE INDEX variants_low_stock ON variants (product_id) WHERE is_active AND stock <= min_stock;
CREATE TRIGGER variants_updated_at BEFORE UPDATE ON variants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- stock_opnames
CREATE TABLE stock_opnames (
  id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  note       TEXT,
  item_count INTEGER NOT NULL CHECK (item_count > 0),
  diff_count INTEGER NOT NULL CHECK (diff_count >= 0),
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- stock_movements: buku besar stok, tidak pernah diubah atau dihapus
CREATE TABLE stock_movements (
  id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id      INTEGER NOT NULL REFERENCES variants (id),
  type            TEXT NOT NULL CHECK (type IN ('initial', 'in', 'out', 'opname', 'reversal')),
  reason          TEXT NOT NULL CHECK (reason IN (
                    'initial_stock',
                    'from_supplier', 'from_production', 'customer_return', 'other_in',
                    'sold_store', 'sold_tiktok', 'sold_order', 'damaged', 'other_out',
                    'opname_adjustment', 'input_error')),
  quantity_change INTEGER NOT NULL CHECK (quantity_change <> 0),
  stock_before    INTEGER NOT NULL CHECK (stock_before >= 0),
  stock_after     INTEGER NOT NULL CHECK (stock_after >= 0),
  batch_id        UUID NOT NULL,
  opname_id       INTEGER REFERENCES stock_opnames (id),
  reverses_id     INTEGER UNIQUE REFERENCES stock_movements (id),
  note            TEXT CHECK (note IS NULL OR length(note) <= 200),
  created_by      INTEGER NOT NULL REFERENCES users (id),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT movements_balance CHECK (stock_after = stock_before + quantity_change),
  CONSTRAINT movements_type_reason CHECK (
       (type = 'initial'  AND reason = 'initial_stock' AND quantity_change > 0)
    OR (type = 'in'       AND reason IN ('from_supplier', 'from_production', 'customer_return', 'other_in') AND quantity_change > 0)
    OR (type = 'out'      AND reason IN ('sold_store', 'sold_tiktok', 'sold_order', 'damaged', 'other_out') AND quantity_change < 0)
    OR (type = 'opname'   AND reason = 'opname_adjustment' AND opname_id IS NOT NULL)
    OR (type = 'reversal' AND reason = 'input_error' AND reverses_id IS NOT NULL)
  )
);
CREATE INDEX movements_variant_time ON stock_movements (variant_id, created_at DESC);
CREATE INDEX movements_time ON stock_movements (created_at DESC);
CREATE INDEX movements_batch ON stock_movements (batch_id);
CREATE INDEX movements_sales ON stock_movements (created_at) WHERE type = 'out' AND reason LIKE 'sold_%';

-- ai_logs: riwayat inferensi layanan AI (Side Quest FS)
CREATE TABLE ai_logs (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('forecast', 'message_draft')),
  status        TEXT NOT NULL CHECK (status IN ('success', 'failed', 'fallback')),
  request       JSONB NOT NULL,
  response      JSONB,
  error_message TEXT,
  duration_ms   INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  created_by    INTEGER REFERENCES users (id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ai_logs_kind_time ON ai_logs (kind, created_at DESC);

-- forecasts: cache hasil perkiraan per kategori per bulan
CREATE TABLE forecasts (
  id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  category_id   INTEGER NOT NULL REFERENCES categories (id),
  period_month  DATE NOT NULL CHECK (period_month = date_trunc('month', period_month)::date),
  predicted_qty NUMERIC(10, 2) NOT NULL CHECK (predicted_qty >= 0),
  source        TEXT NOT NULL CHECK (source IN ('model', 'baseline')),
  model_version TEXT,
  ai_log_id     INTEGER REFERENCES ai_logs (id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX forecasts_latest ON forecasts (category_id, period_month, created_at DESC);

-- message_drafts
CREATE TABLE message_drafts (
  id          INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target      TEXT NOT NULL CHECK (target IN ('supplier', 'production')),
  supplier_id INTEGER REFERENCES suppliers (id),
  items       JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
  content     TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('gemini', 'template')),
  ai_log_id   INTEGER REFERENCES ai_logs (id),
  created_by  INTEGER NOT NULL REFERENCES users (id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT drafts_supplier_matches_target CHECK (target = 'supplier' OR supplier_id IS NULL)
);
CREATE INDEX message_drafts_time ON message_drafts (created_at DESC);

COMMIT;
