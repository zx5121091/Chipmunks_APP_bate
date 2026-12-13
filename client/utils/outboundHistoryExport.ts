import { getOutboundExportRows, reserveExportSequence, type Warehouse } from '@/utils/database';
import { syncExcelToComputer } from '@/utils/excel';
import { buildOutboundExportFileName, buildOutboundSheets } from '@/utils/outboundExport';
import { loadStoredSyncConfig } from '@/utils/syncConfig';
import { scanQueue } from '@/utils/scanQueue';

// Serialize history exports even if the page is reopened while a request is running.
let exportInProgress = false;

export async function exportOutboundHistoryToComputer(warehouse: Pick<Warehouse, 'id' | 'name'>) {
  if (!warehouse.id?.trim()) throw new Error('请先选择仓库');
  if (exportInProgress) throw new Error('历史记录正在导出，请稍候');
  exportInProgress = true;
  try {
    const saved = await loadStoredSyncConfig();
    if (saved.status === 'missing' || (saved.status === 'invalid' && saved.reason === 'format')) {
      throw new Error('请先在设置中配置电脑同步助手');
    }
    if (saved.status === 'invalid') throw new Error(saved.message);

    const reviewItems = await scanQueue.restoreForReview();
    const pendingCount = reviewItems.filter(item => {
      const id = item.parsed.warehouseId.trim();
      return !id || id === warehouse.id.trim();
    }).length;
    if (pendingCount > 0) {
      throw new Error(`仍有 ${pendingCount} 条本仓库或仓库不明的历史出库扫码待核对，请回到扫码出库页处理后再导出`);
    }
    // Deliberately independent of the order page's date, search and expanded-order filters.
    const records = await getOutboundExportRows(warehouse.id);
    if (records.length === 0) throw new Error(`「${warehouse.name}」暂无历史出库记录可导出`);
    const date = new Date();
    const sequence = await reserveExportSequence('outbound', date);
    const fileName = buildOutboundExportFileName(warehouse.name, sequence, date);
    const result = await syncExcelToComputer(
      buildOutboundSheets(records), '/outbound', saved.config,
      undefined, undefined, undefined, fileName, { warehouse },
    );
    if (!result.success) throw new Error(result.message || '导出失败，请检查电脑同步助手');
    return { fileName: result.fileName || fileName, recordCount: records.length };
  } finally {
    exportInProgress = false;
  }
}
