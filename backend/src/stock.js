import { randomUUID } from 'node:crypto';

export const statusOf = (stock, minStock) => (stock === 0 ? 'out' : stock < minStock ? 'low' : 'safe');

export const statusSql = (alias) =>
  `CASE WHEN ${alias}.stock = 0 THEN 'out' WHEN ${alias}.stock < ${alias}.min_stock THEN 'low' ELSE 'safe' END`;

export const newBatchId = () => randomUUID();

// kunci baris ukuran, urut id supaya dua request bersamaan tidak saling mengunci
export async function lockVariants(client, variantIds) {
  const { rows } = await client.query(
    `SELECT v.id, v.size_label, v.stock, v.min_stock, v.product_id, p.name AS product_name
     FROM variants v
     JOIN products p ON p.id = v.product_id
     WHERE v.id = ANY($1::int[]) AND v.is_active AND p.is_active
     ORDER BY v.id
     FOR UPDATE OF v`,
    [variantIds],
  );
  return new Map(rows.map((row) => [row.id, row]));
}

// ubah stok satu ukuran dan catat di stock_movements dalam transaksi yang sama
export async function applyMovement(client, variant, movement) {
  const stockBefore = variant.stock;
  const stockAfter = stockBefore + movement.quantityChange;

  await client.query('UPDATE variants SET stock = $1 WHERE id = $2', [stockAfter, variant.id]);
  const { rows } = await client.query(
    `INSERT INTO stock_movements
       (variant_id, type, reason, quantity_change, stock_before, stock_after, batch_id, opname_id, reverses_id, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING id, created_at`,
    [
      variant.id,
      movement.type,
      movement.reason,
      movement.quantityChange,
      stockBefore,
      stockAfter,
      movement.batchId,
      movement.opnameId ?? null,
      movement.reversesId ?? null,
      movement.note ?? null,
      movement.userId,
    ],
  );

  variant.stock = stockAfter;
  return { id: rows[0].id, created_at: rows[0].created_at, stock_before: stockBefore, stock_after: stockAfter };
}
