-- Kategori awal. Kode kategori harus sama dengan kode yang dipakai model.
-- has_forecast TRUE untuk 9 kategori yang ada di rekap 2025.

INSERT INTO categories (code, name, has_forecast, sort_order) VALUES
  ('kemeja_katun',  'Kemeja Katun',  TRUE,  1),
  ('kemeja_furing', 'Kemeja Furing', TRUE,  2),
  ('hem_katun',     'Hem Katun',     TRUE,  3),
  ('hem_furing',    'Hem Furing',    TRUE,  4),
  ('tunik_katun',   'Tunik Katun',   TRUE,  5),
  ('tunik_furing',  'Tunik Furing',  TRUE,  6),
  ('blus',          'Blus',          TRUE,  7),
  ('sarung',        'Sarung',        TRUE,  8),
  ('udeng',         'Udeng',         TRUE,  9),
  ('daster',        'Daster',        FALSE, 10),
  ('gamis',         'Gamis',         FALSE, 11),
  ('sprei',         'Sprei',         FALSE, 12)
ON CONFLICT (code) DO NOTHING;
