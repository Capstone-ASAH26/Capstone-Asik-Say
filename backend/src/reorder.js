// Rumus saran pesan ulang, padanan fungsi hitung_reorder dan bagi_ke_ukuran di notebook Data Science.

// pembulatan setara round() Python: angka tepat di tengah dibulatkan ke genap
export function roundHalfEven(value, digits = 0) {
  // nilai biner persis lewat toFixed panjang, supaya 2.675 tetap 2.67 seperti Python
  const exact = Math.abs(value).toFixed(digits + 40);
  const [whole, frac] = exact.split('.');
  const kept = BigInt(whole + frac.slice(0, digits));
  const rest = frac.slice(digits);
  const half = rest[0] === '5' && /^0*$/.test(rest.slice(1));
  const up = rest[0] > '5' || (rest[0] === '5' && !half) || (half && kept % 2n === 1n);
  const result = Number(kept + (up ? 1n : 0n)) / 10 ** digits;
  return value < 0 ? -result : result;
}

export function computeReorder({
  dailyAvg,
  stock,
  source,
  leadTimeDays,
  reviewPeriodDays = 7,
  serviceZ = 1.65,
  minOrderQty = 0,
  weeklyCapacity = null,
  minStockOverride = null,
}) {
  const safetyStock = serviceZ * Math.sqrt(dailyAvg * leadTimeDays);
  const reorderPoint = dailyAvg * leadTimeDays + safetyStock;
  const minStock = minStockOverride ?? Math.ceil(reorderPoint);
  const targetStock = Math.max(dailyAvg * (leadTimeDays + reviewPeriodDays) + safetyStock, minStock);
  const isLow = stock < minStock;
  const need = isLow ? Math.max(Math.ceil(targetStock - stock), 0) : 0;

  let suggested = need;
  let roundedToMoq = false;
  let carryOver = 0;
  let capacity = null;
  const notes = [];

  if (source === 'supplier' && suggested > 0 && minOrderQty > 0) {
    suggested = Math.ceil(suggested / minOrderQty) * minOrderQty;
    if (suggested !== need) {
      roundedToMoq = true;
      notes.push(`dibulatkan ke kelipatan minimal pesanan ${minOrderQty} pcs`);
    }
  }
  if (source === 'own_production' && suggested > 0) {
    // kapasitas selama lead time, dibulatkan ke minggu penuh
    capacity = Math.trunc(weeklyCapacity * Math.ceil(leadTimeDays / 7));
    if (suggested > capacity) {
      carryOver = suggested - capacity;
      notes.push(`melebihi kapasitas ${capacity} pcs; sisa ${carryOver} pcs untuk produksi berikutnya`);
      suggested = capacity;
    }
  }

  return {
    daily_avg: roundHalfEven(dailyAvg, 2),
    safety_stock: roundHalfEven(safetyStock, 1),
    reorder_point: roundHalfEven(reorderPoint, 1),
    min_stock: minStock,
    target_stock: roundHalfEven(targetStock, 1),
    stock,
    status: isLow ? 'low' : 'safe',
    need_qty: need,
    suggested_qty: suggested,
    rounded_to_moq: roundedToMoq,
    production_capacity: capacity,
    carry_over_qty: carryOver,
    note: notes.join('; '),
  };
}

// bagi jumlah ke ukuran stok dengan metode sisa terbesar, ukuran pesanan selalu 0
export function splitBySize(total, proportions) {
  const stocked = proportions.filter((p) => !p.is_order_only);
  const sum = stocked.reduce((acc, p) => acc + p.share, 0);
  const raw = stocked.map((p) => ({ size: p.size_label, value: sum > 0 ? (p.share / sum) * total : 0 }));
  const result = new Map(raw.map((r) => [r.size, Math.floor(r.value)]));
  let rest = total - [...result.values()].reduce((a, b) => a + b, 0);

  // urutan stabil seperti pandas sort_values: sisa terbesar dulu, seri ikut urutan ukuran
  const order = raw
    .map((r, index) => ({ ...r, frac: r.value - Math.floor(r.value), index }))
    .sort((a, b) => b.frac - a.frac || a.index - b.index);
  for (const r of order) {
    if (rest <= 0) break;
    result.set(r.size, result.get(r.size) + 1);
    rest -= 1;
  }

  return proportions.map((p) => ({ size_label: p.size_label, qty: p.is_order_only ? 0 : result.get(p.size_label) }));
}

// samakan penulisan ukuran: "2XL" dianggap XXL, "all size" jadi ALL SIZE
export function normalizeSize(label) {
  const upper = String(label).trim().toUpperCase().replace(/\s+/g, ' ');
  if (upper === '2XL') return 'XXL';
  if (upper === 'ALLSIZE') return 'ALL SIZE';
  return upper;
}
