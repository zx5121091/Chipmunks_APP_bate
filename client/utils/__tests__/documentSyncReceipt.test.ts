const mockStorage = new Map<string, string>();
const mockSetItem = jest.fn(async (key: string, value: string) => { mockStorage.set(key, value); });
const mockWriteStatus = jest.fn<Promise<void>, unknown[]>().mockResolvedValue(undefined);
jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: mockSetItem,
  getItem: async (key: string) => mockStorage.get(key) ?? null,
  removeItem: async (key: string) => { mockStorage.delete(key); },
}));
jest.mock('../database', () => ({ updateInboundDocumentSyncStatus: mockWriteStatus }));

const scope = { type: 'inbound' as const, no: 'II1', warehouseId: 'W1', accountKey: 'A' };
const loadReceiptModule = (): typeof import('../documentSyncReceipt') => {
  jest.resetModules();
  return require('../documentSyncReceipt');
};

beforeEach(() => {
  mockStorage.clear();
  jest.clearAllMocks();
});

it('restores an acknowledged file after a process restart only for the original account and rows', async () => {
  const first = loadReceiptModule();
  mockWriteStatus.mockRejectedValueOnce(new Error('database busy'));
  expect(await first.recordAcceptedDocument(scope, ['b', 'a'], 'accepted.xlsx', 'source-content')).toBe('pending');
  const restarted = loadReceiptModule();
  expect(await restarted.repairAcceptedDocument({ ...scope, accountKey: 'B' }, ['a', 'b'], 'source-content')).toBe('none');
  expect(await restarted.repairAcceptedDocument(scope, ['a'], 'source-content')).toBe('none');
  expect(await restarted.repairAcceptedDocument(scope, ['a', 'b'], 'edited-content')).toBe('none');
  expect(mockWriteStatus).toHaveBeenCalledTimes(1);
  expect(await restarted.repairAcceptedDocument(scope, ['a', 'b'], 'source-content')).toBe('saved');
  expect(mockWriteStatus).toHaveBeenLastCalledWith('II1', 'W1', 'success', 'accepted.xlsx', undefined, 'A', ['a', 'b'], 'source-content');
  expect(await restarted.repairAcceptedDocument(scope, ['a', 'b'], 'source-content')).toBe('none');
});

it('can repair in the same session if both receipt stores failed', async () => {
  const receipts = loadReceiptModule();
  mockSetItem.mockRejectedValueOnce(new Error('storage full'));
  mockWriteStatus.mockRejectedValueOnce(new Error('database full'));
  expect(await receipts.recordAcceptedDocument(scope, ['a'], undefined, 'source-content')).toBe('volatile');
  expect(await receipts.repairAcceptedDocument(scope, ['a'], 'source-content')).toBe('saved');
});

it('requires a new upload for an older inbound receipt without a content version', async () => {
  mockStorage.set('accepted-document-sync:' + JSON.stringify(['inbound', 'II1', 'W1', 'A']),
    JSON.stringify({ ids: ['a'], fileName: 'accepted.xlsx' }));
  const receipts = loadReceiptModule();
  expect(await receipts.repairAcceptedDocument(scope, ['a'], 'current-content')).toBe('none');
  expect(mockWriteStatus).not.toHaveBeenCalled();
});

it('keeps the current accepted receipt when a delayed success for edited rows arrives', async () => {
  const receipts = loadReceiptModule();
  const { DocumentSyncSnapshotChangedError } = require('../inboundExport') as typeof import('../inboundExport');
  mockWriteStatus.mockRejectedValueOnce(new Error('database busy')).mockRejectedValueOnce(new DocumentSyncSnapshotChangedError());
  expect(await receipts.recordAcceptedDocument(scope, ['a'], 'current.xlsx', 'current-content')).toBe('pending');
  expect(await receipts.recordAcceptedDocument(scope, ['a'], 'old.xlsx', 'old-content')).toBe('stale');
  const restarted = loadReceiptModule();
  expect(await restarted.repairAcceptedDocument(scope, ['a'], 'current-content')).toBe('saved');
  expect(mockWriteStatus).toHaveBeenLastCalledWith('II1', 'W1', 'success', 'current.xlsx', undefined, 'A', ['a'], 'current-content');
});
