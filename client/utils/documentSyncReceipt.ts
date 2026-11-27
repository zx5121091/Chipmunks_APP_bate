import AsyncStorage from '@react-native-async-storage/async-storage';
import { updateInboundDocumentSyncStatus, updateInventoryCheckDocumentSyncStatus } from './database';

type DocumentScope = { type: 'inbound' | 'inventory'; no: string; warehouseId: string; accountKey?: string };
type Receipt = { ids: string[]; fileName?: string };
type ReceiptResult = 'none' | 'saved' | 'pending' | 'volatile';

const volatileReceipts = new Map<string, Receipt>();
const locks = new Map<string, Promise<unknown>>();

function withReceipt<T>(scope: DocumentScope, action: (key: string) => Promise<T>): Promise<T> {
  const key = 'accepted-document-sync:' + JSON.stringify([scope.type, scope.no, scope.warehouseId, scope.accountKey || '']);
  const next = (locks.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => action(key));
  locks.set(key, next);
  return next.finally(() => { if (locks.get(key) === next) locks.delete(key); });
}

async function applyReceipt(scope: DocumentScope, key: string, receipt: Receipt) {
  if (scope.type === 'inbound') {
    await updateInboundDocumentSyncStatus(scope.no, scope.warehouseId, 'success', receipt.fileName, undefined, scope.accountKey, receipt.ids);
  } else {
    await updateInventoryCheckDocumentSyncStatus(scope.no, scope.warehouseId, 'success', receipt.fileName, undefined, receipt.ids);
  }
  volatileReceipts.delete(key);
  // Reapplying the same receipt is safe if cleanup was interrupted.
  await AsyncStorage.removeItem(key).catch(() => undefined);
}

/** Called only after the computer has acknowledged the file. No network requests during repair. */
export function recordAcceptedDocument(scope: DocumentScope, ids: string[], fileName?: string): Promise<ReceiptResult> {
  return withReceipt(scope, async key => {
    const receipt = { ids: [...ids].sort(), fileName };
    volatileReceipts.set(key, receipt);
    const durable = await AsyncStorage.setItem(key, JSON.stringify(receipt)).then(() => true, () => false);
    try {
      await applyReceipt(scope, key, receipt);
      return 'saved';
    } catch {
      return durable ? 'pending' : 'volatile';
    }
  });
}

export function repairAcceptedDocument(scope: DocumentScope, ids: string[]): Promise<ReceiptResult> {
  return withReceipt(scope, async key => {
    let receipt = volatileReceipts.get(key);
    try {
      if (!receipt) {
        const raw = await AsyncStorage.getItem(key);
        if (!raw) return 'none';
        receipt = JSON.parse(raw) as Receipt;
      }
      if (!receipt || !Array.isArray(receipt.ids) || !receipt.ids.every(id => typeof id === 'string')) return 'pending';
      // Partial receipts and deletions change the snapshot. The new document needs its own export.
      if (JSON.stringify(receipt.ids) !== JSON.stringify([...ids].sort())) return 'none';
      await applyReceipt(scope, key, receipt);
      return 'saved';
    } catch {
      return 'pending';
    }
  });
}

export function receiptWarning(result: ReceiptResult) {
  return result === 'volatile'
    ? '电脑已接收文件，本机未保存同步回执。请在退出应用前到记录页补记状态。'
    : '电脑已接收文件，本机同步状态未更新。请到记录页点同步，补记状态即可。';
}
