import pg from 'pg';
import { randomUUID } from 'node:crypto';

const url = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL belum diisi di .env');
  process.exit(1);
}

const NOTE = 'Data simulasi untuk uji coba';
const SIZES = ['S', 'M', 'L', 'XL'];

// [kategori, nama, sumber, lead time, stok per ukuran]
const PRODUCTS = [
  ['kemeja_katun', 'Simulasi Kemeja Katun Parang', 'own_production', 10, { S: 6, M: 1, L: 8, XL: 0 }],
  ['kemeja_furing', 'Simulasi Kemeja Furing Kawung', 'own_production', 14, { S: 3, M: 5, L: 2, XL: 4 }],
  ['hem_katun', 'Simulasi Hem Katun Truntum', 'supplier', 7, { S: 0, M: 7, L: 9, XL: 1 }],
  ['tunik_katun', 'Simulasi Tunik Katun Sekar Jagad', 'supplier', 7, { S: 4, M: 1, L: 6, XL: 3 }],
  ['blus', 'Simulasi Blus Mega Mendung', 'own_production', 10, { S: 2, M: 8, L: 5, XL: 0 }],
  ['daster', 'Simulasi Daster Sido Mukti', 'supplier', 5, { M: 12, L: 1, XL: 6 }],
  ['sarung', 'Simulasi Sarung Lereng', 'own_production', 14, { 'All size': 9 }],
  ['udeng', 'Simulasi Udeng Poleng', 'supplier', 5, { 'All size': 1 }],
  ['sprei', 'Simulasi Sprei Batik Cap', 'supplier', 7, { '160x200': 3, '180x200': 0 }],
];

const client = new pg.Client({ connectionString: url });

try {
  await client.connect();

  const { rows: existing } = await client.query("SELECT count(*)::int AS total FROM products WHERE name LIKE 'Simulasi %'");
  if (existing[0].total > 0) {
    console.log(`Data simulasi sudah ada (${existing[0].total} produk), dilewati.`);
    process.exit(0);
  }

  const { rows: owners } = await client.query("SELECT id FROM users WHERE role = 'owner' AND is_active ORDER BY id LIMIT 1");
  if (!owners.length) throw new Error('Belum ada akun owner aktif.');
  const userId = owners[0].id;

  const { rows: categories } = await client.query('SELECT id, code FROM categories');
  const categoryId = new Map(categories.map((row) => [row.code, row.id]));

  await client.query('BEGIN');

  const { rows: supplierRows } = await client.query(
    'INSERT INTO suppliers (name, notes) VALUES ($1, $2) RETURNING id',
    ['Supplier Simulasi', NOTE],
  );
  const supplierId = supplierRows[0].id;

  let variantCount = 0;
  for (const [code, name, source, leadTime, stock] of PRODUCTS) {
    if (!categoryId.has(code)) throw new Error(`Kategori ${code} tidak ada, jalankan db:migrate dulu.`);

    const { rows: productRows } = await client.query(
      `INSERT INTO products (category_id, name, source, supplier_id, lead_time_days, notes)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [categoryId.get(code), name, source, source === 'supplier' ? supplierId : null, leadTime, NOTE],
    );
    const productId = productRows[0].id;

    const sizes = Object.keys(stock).sort((a, b) => SIZES.indexOf(a) - SIZES.indexOf(b));
    for (const [index, size] of sizes.entries()) {
      const qty = stock[size];
      const { rows: variantRows } = await client.query(
        `INSERT INTO variants (product_id, size_label, sort_order, stock, min_stock)
         VALUES ($1, $2, $3, $4, 2) RETURNING id`,
        [productId, size, index, qty],
      );
      if (qty > 0) {
        await client.query(
          `INSERT INTO stock_movements
             (variant_id, type, reason, quantity_change, stock_before, stock_after, batch_id, note, created_by)
           VALUES ($1, 'initial', 'initial_stock', $2, 0, $2, $3, $4, $5)`,
          [variantRows[0].id, qty, randomUUID(), NOTE, userId],
        );
      }
      variantCount += 1;
    }
  }

  await client.query('COMMIT');
  console.log(`Data simulasi dibuat: 1 supplier, ${PRODUCTS.length} produk, ${variantCount} ukuran.`);
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Seed simulasi gagal:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
