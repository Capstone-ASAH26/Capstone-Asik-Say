// baca penjualan_bulanan_asli.csv hasil notebook Data Science
export function parseSalesCsv(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter((line) => line.trim());
  const header = lines[0].split(',').map((h) => h.trim());
  const col = (name) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`Kolom "${name}" tidak ada di CSV.`);
    return index;
  };
  const idx = { category: col('Kategori'), month: col('No Bulan'), sold: col('Terjual'), openDays: col('Hari Buka') };

  return lines.slice(1).map((line, i) => {
    const cells = line.split(',');
    const row = {
      category: cells[idx.category].trim(),
      month: Number(cells[idx.month]),
      unitsSold: Number(cells[idx.sold]),
      openDays: Number(cells[idx.openDays]),
    };
    const valid = Number.isInteger(row.month) && row.month >= 1 && row.month <= 12
      && Number.isInteger(row.unitsSold) && row.unitsSold >= 0
      && Number.isInteger(row.openDays) && row.openDays >= 1 && row.openDays <= 31;
    if (!valid) throw new Error(`Baris ${i + 2} tidak valid: ${line}`);
    return row;
  });
}

export async function importSales(client, rows, year) {
  const { rows: categories } = await client.query('SELECT id, lower(name) AS name FROM categories');
  const idByName = new Map(categories.map((c) => [c.name, c.id]));
  const unknown = [...new Set(rows.map((r) => r.category).filter((name) => !idByName.has(name.toLowerCase())))];
  if (unknown.length) throw new Error(`Kategori tidak dikenal: ${unknown.join(', ')}`);

  for (const r of rows) {
    await client.query(
      `INSERT INTO monthly_sales (category_id, year, month, units_sold, open_days)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (category_id, year, month) DO UPDATE SET
         units_sold = EXCLUDED.units_sold, open_days = EXCLUDED.open_days, imported_at = now()`,
      [idByName.get(r.category.toLowerCase()), year, r.month, r.unitsSold, r.openDays],
    );
  }
  return rows.length;
}
