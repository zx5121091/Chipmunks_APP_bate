import { parseLabelCorrectionQuantity } from '@/utils/labelReprint';

// A missing count is one manually entered pack. A blank count is an unfinished batch.
export type PackageRow = { id: number; quantity: string; count?: string };
const MAX_GROUP_SIZE = 99;

function positiveInteger(value: string) {
  if (!value) return 0;
  try { return parseLabelCorrectionQuantity(value); }
  catch { return 0; }
}

export function calculateAllocation(rows: PackageRow[], stockQuantity: number) {
  let error = '';
  let total = 0;
  let packCount = 0;
  let complete = rows.length > 0;
  const groups = rows.map(row => {
    const firstPack = packCount + 1;
    const quantity = positiveInteger(row.quantity);
    const count = row.count === undefined ? 1 : positiveInteger(row.count);
    const subtotal = quantity * count;
    if (!quantity || !count) complete = false;
    if (row.quantity && !quantity) error ||= '每包数量须为大于 0 的整数';
    if (row.count && !count) error ||= '包数须为大于 0 的整数';
    if (count > MAX_GROUP_SIZE) error ||= `每组最多 ${MAX_GROUP_SIZE} 包，可分组添加`;
    if (!Number.isSafeInteger(total + subtotal)) error ||= '数量过大，请核对每包数量和包数';
    total += subtotal;
    packCount += count;
    return { firstPack, quantity, count, subtotal };
  });
  if (total > stockQuantity) error ||= `超出 ERP 现存量 ${total - stockQuantity} PCS`;
  const ready = complete && !error && Number.isSafeInteger(stockQuantity) && stockQuantity > 0;
  return {
    groups, total, packCount, error, ready,
    // Expand only a checked allocation at print time, never while typing a package count.
    quantities: () => ready ? groups.flatMap(group => Array<number>(group.count).fill(group.quantity)) : [],
  };
}
