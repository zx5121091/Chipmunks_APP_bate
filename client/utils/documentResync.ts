import type { ExcelSheet, SyncExcelOptions } from '@/utils/excel';
import {
  getInboundArchiveSnapshot, getInventoryCheckRecordsByNo, getInventoryCheckArchiveSnapshot,
  getInternalLabelSpecifications, updateInboundDocumentSyncStatus, updateInventoryCheckDocumentSyncStatus,
  type InboundDocumentSummary, type InventoryCheckDocumentSummary,
} from '@/utils/database';
import { buildInboundExportFileNameFromNo, buildInboundSheets, inboundSyncContentVersion } from '@/utils/inboundExport';
import { buildInventoryExportFileNameFromNo, buildInventorySheets } from '@/utils/inventoryExport';
import { isInternalLabelPackageKey } from '@/utils/internalLabelCode';
import type { DocumentScope } from '@/utils/documentSyncReceipt';

type ExportFile = { fileName: string; sheets: ExcelSheet[]; options: SyncExcelOptions };

// 先固定本次单据明细。只补记回执时不准备表格，也不连接电脑。
export type ResyncSnapshot = {
  scope: DocumentScope;
  ids: string[];
  contentVersion?: string;
  prepareFile: (ownsPage: () => boolean) => Promise<ExportFile | null>;
  markFailure: (message?: string) => Promise<void>;
};

export async function readInboundResync(item: InboundDocumentSummary): Promise<ResyncSnapshot | null> {
  const { inbound_no: no, warehouse_id: warehouseId } = item;
  const accountKey = item.erp_account_key ?? '';
  const snapshot = await getInboundArchiveSnapshot(no, warehouseId, accountKey);
  if (!snapshot) return null;
  const { records, archive, sharedFileName } = snapshot;
  const ids = records.map(record => record.id);
  const contentVersion = inboundSyncContentVersion(records, archive);
  return {
    scope: { type: 'inbound', no, warehouseId, accountKey }, ids, contentVersion,
    prepareFile: async () => ({
      fileName: buildInboundExportFileNameFromNo(item.warehouse_name, no, sharedFileName ? accountKey || '历史账套' : undefined),
      sheets: buildInboundSheets(records),
      options: { warehouse: { id: warehouseId, name: item.warehouse_name }, accountKey: item.erp_account_key, ...archive },
    }),
    markFailure: message => updateInboundDocumentSyncStatus(
      no, warehouseId, 'failed', undefined, message, accountKey, ids, contentVersion,
    ),
  };
}

export async function readInventoryResync(item: InventoryCheckDocumentSummary): Promise<ResyncSnapshot | null> {
  const { check_no: no, warehouse_id: warehouseId } = item;
  const records = await getInventoryCheckRecordsByNo(no, warehouseId);
  if (!records.length) return null;
  const ids = records.map(record => record.id);
  return {
    scope: { type: 'inventory', no, warehouseId }, ids,
    prepareFile: async ownsPage => {
      const packageKeys = records.map(record => record.package_key).filter(isInternalLabelPackageKey);
      const specifications = packageKeys.length ? await getInternalLabelSpecifications(packageKeys) : undefined;
      if (!ownsPage()) return null;
      const archive = await getInventoryCheckArchiveSnapshot(no, warehouseId, ids);
      if (!ownsPage()) return null;
      return {
        fileName: buildInventoryExportFileNameFromNo(item.warehouse_name, 'complete', no),
        sheets: buildInventorySheets(records.map(record => ({
          ...record,
          internalSpecification: record.package_key ? specifications?.get(record.package_key) : undefined,
          account_name: record.erp_account_name || item.erp_account_name || '',
        }))),
        options: { warehouse: { id: warehouseId, name: item.warehouse_name }, accountKey: item.erp_account_key, ...archive },
      };
    },
    markFailure: message => updateInventoryCheckDocumentSyncStatus(no, warehouseId, 'failed', undefined, message, ids),
  };
}
