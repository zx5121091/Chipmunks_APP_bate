import type { MaterialRecord, Order } from '@/utils/database';
import type { OrderBatchGroup, OrderMaterialGroup } from '@/utils/orderMaterialGroups';

export type OrderMaterialRow =
  | { kind: 'group'; key: string; group: OrderMaterialGroup }
  | { kind: 'batch'; key: string; batch: OrderBatchGroup; expanded: boolean; lastInGroup: boolean }
  | { kind: 'material'; key: string; material: MaterialRecord; lastInGroup: boolean };

type OrderDetailRow = OrderMaterialRow
  | { kind: 'trace'; key: string; match: NonNullable<Order['traceMatches']>[number] }
  | { kind: 'caption'; key: string; text: string }
  | { kind: 'empty'; key: string; text: string };

export type OrderOverviewRow = { kind: 'order'; key: string; order: Order; expanded: boolean; hasDetails: boolean; loading: boolean };
export type OrderHistoryRow =
  | OrderOverviewRow
  | { kind: 'detail'; key: string; row: OrderDetailRow; first: boolean; last: boolean };

export function buildOrderMaterialRows(groups: OrderMaterialGroup[], expandedBatchKeys: ReadonlySet<string>): OrderMaterialRow[] {
  const rows: OrderMaterialRow[] = [];
  for (const group of groups) {
    rows.push({ kind: 'group', key: `group:${group.key}`, group });
    for (let index = 0; index < group.batches.length; index += 1) {
      const batch = group.batches[index];
      const lastBatch = index === group.batches.length - 1;
      const expanded = expandedBatchKeys.has(batch.key);
      rows.push({ kind: 'batch', key: `batch:${batch.key}`, batch, expanded, lastInGroup: lastBatch && !expanded });
      if (!expanded) continue;
      for (let recordIndex = 0; recordIndex < batch.records.length; recordIndex += 1) {
        const material = batch.records[recordIndex];
        rows.push({ kind: 'material', key: `material:${batch.key}:${material.id}`, material,
          lastInGroup: lastBatch && recordIndex === batch.records.length - 1 });
      }
    }
  }
  return rows;
}

export function buildOrderDetailRows(
  order: Order,
  materialRows: OrderMaterialRow[],
  traceKeyword: string,
  batchCaption: string,
): OrderDetailRow[] {
  const traceMatches = traceKeyword ? order.traceMatches
    ?.filter(match => match.traceNo.toLowerCase().includes(traceKeyword)) : undefined;
  if (traceMatches?.length) return [
    { kind: 'caption', key: 'trace-caption', text: '匹配的追溯码' },
    ...traceMatches.map(match => ({ kind: 'trace' as const,
      key: JSON.stringify(['trace', match.materialId, match.traceNo]), match })),
  ];
  if (!materialRows.length) return [{ kind: 'empty', key: 'empty',
    text: batchCaption ? '该订单暂无匹配批次' : '该订单暂无物料记录' }];
  return batchCaption ? [
    { kind: 'caption', key: 'batch-caption', text: `仅显示批次 ${batchCaption}` }, ...materialRows,
  ] : materialRows;
}
