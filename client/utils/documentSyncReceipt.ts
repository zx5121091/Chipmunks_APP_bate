import AsyncStorage from '@react-native-async-storage/async-storage';
import { updateInboundDocumentSyncStatus, updateInventoryCheckDocumentSyncStatus } from './database';
import { DocumentSyncSnapshotChangedError } from './inboundExport';

export type DocumentScope = { type: 'inbound' | 'inventory'; no: string; warehouseId: string; accountKey?: string };
type Receipt = { ids: string[]; fileName?: string; contentVersion?: string };
type ReceiptResult = 'none' | 'saved' | 'pending' | 'volatile' | 'stale';

const volatileReceipts = new Map<string, Receipt[]>();
const locks = new Map<string, Promise<unknown>>();

function withReceipt<T>(scope: DocumentScope, action: (key: string) => Promise<T>): Promise<T> {
  const key = 'accepted-document-sync:' + JSON.stringify([scope.type, scope.no, scope.warehouseId, scope.accountKey?.trim() || '']);
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => action(key));
  locks.set(key, next);
  return next.finally(() => { if (locks.get(key) === next) locks.delete(key); });
}

async function readReceipts(key: string): Promise<Receipt[]> {
  const cached = volatileReceipts.get(key);
  if (cached) return cached;
  const raw = await AsyncStorage.getItem(key);
  if (!raw) return [];
  const data = JSON.parse(raw) as Receipt | Receipt[];
  const receipts = Array.isArray(data) ? data : [data];
  if (!receipts.every(receipt => receipt && Array.isArray(receipt.ids) && receipt.ids.every(id => typeof id === 'string'))) {
    throw new Error('同步回执无法读取');
  }
  return receipts;
}

async function storeReceipts(key: string, receipts: Receipt[]): Promise<boolean> {
  volatileReceipts.set(key, receipts);
  try {
    if (receipts.length) await AsyncStorage.setItem(key, JSON.stringify(receipts.length === 1 ? receipts[0] : receipts));
    else await AsyncStorage.removeItem(key);
    volatileReceipts.delete(key);
    return true;
  } catch {
    return false;
  }
}

function sameSnapshot(first: Receipt, second: Receipt) {
  return first.contentVersion === second.contentVersion && JSON.stringify(first.ids) === JSON.stringify(second.ids);
}

async function applyReceipt(scope: DocumentScope, receipt: Receipt) {
  if (scope.type === 'inbound') {
    await updateInboundDocumentSyncStatus(scope.no, scope.warehouseId, 'success', receipt.fileName, undefined,
      scope.accountKey, receipt.ids, receipt.contentVersion);
  } else {
    await updateInventoryCheckDocumentSyncStatus(scope.no, scope.warehouseId, 'success', receipt.fileName, undefined, receipt.ids);
  }
}

/** Called only after the computer has acknowledged the file. No network requests during repair. */
export function recordAcceptedDocument(scope: DocumentScope, ids: string[], fileName?: string, contentVersion?: string): Promise<ReceiptResult> {
  return withReceipt(scope, async key => {
    if (scope.type === 'inbound' && !contentVersion) return 'stale';
    const receipt = { ids: [...ids].sort(), fileName, contentVersion };
    // A delayed response must not replace a different snapshot's recoverable receipt.
    const remaining = (await readReceipts(key).catch(() => [])).filter(previous => !sameSnapshot(previous, receipt));
    const durable = await storeReceipts(key, [...remaining, receipt]);
    try {
      await applyReceipt(scope, receipt);
      await storeReceipts(key, []);
      return 'saved';
    } catch (error) {
      if (error instanceof DocumentSyncSnapshotChangedError) {
        await storeReceipts(key, remaining);
        return 'stale';
      }
      return durable ? 'pending' : 'volatile';
    }
  });
}

export function repairAcceptedDocument(scope: DocumentScope, ids: string[], contentVersion?: string): Promise<ReceiptResult> {
  return withReceipt(scope, async key => {
    let receipts: Receipt[] = [];
    let receipt: Receipt | undefined;
    try {
      if (scope.type === 'inbound' && !contentVersion) return 'none';
      receipts = await readReceipts(key);
      const snapshot = { ids: [...ids].sort(), contentVersion };
      receipt = receipts.find(previous => sameSnapshot(previous, snapshot));
      if (!receipt) return 'none';
      await applyReceipt(scope, receipt);
      await storeReceipts(key, []);
      return 'saved';
    } catch (error) {
      if (error instanceof DocumentSyncSnapshotChangedError && receipt) {
        await storeReceipts(key, receipts.filter(previous => previous !== receipt));
        return 'stale';
      }
      return 'pending';
    }
  });
}

export function receiptWarning(result: ReceiptResult) {
  if (result === 'stale') return '电脑已接收旧明细，本机单据已有变化。请在记录页核对并同步当前明细。';
  return result === 'volatile'
    ? '电脑已接收文件，本机未保存同步回执。请在退出应用前到记录页补记状态。'
    : '电脑已接收文件，本机同步状态未更新。请到记录页点同步，补记状态即可。';
}
