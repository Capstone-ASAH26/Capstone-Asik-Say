// catatan penjualan yang belum dibatalkan
export const SOLD_NOT_REVERSED = `m.type = 'out'
  AND m.reason IN ('sold_store', 'sold_tiktok', 'sold_order')
  AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reverses_id = m.id)`;

const wibParts = (date = new Date()) =>
  Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: 'numeric', day: 'numeric' })
      .formatToParts(date)
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );

export const currentMonthWib = () => wibParts().month;
export const currentYearWib = () => wibParts().year;
