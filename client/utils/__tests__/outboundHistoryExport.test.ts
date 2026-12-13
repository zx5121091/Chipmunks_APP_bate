import AsyncStorage from '@react-native-async-storage/async-storage';
import { exportOutboundHistoryToComputer } from '../outboundHistoryExport';
import { getOutboundExportRows, reserveExportSequence } from '../database';
import { syncExcelToComputer } from '../excel';
import { QueueItemStatus, scanQueue } from '../scanQueue';
import { STORAGE_KEYS } from '@/constants/config';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../database', () => ({
  getOutboundExportRows: jest.fn(),
  getSystemConfigValue: (key: string) => require('@react-native-async-storage/async-storage').getItem(key),
  reserveExportSequence: jest.fn(),
}));
jest.mock('../scanQueue', () => ({ ...jest.requireActual('../scanQueue'), scanQueue: { restoreForReview: jest.fn() } }));
jest.mock('../excel', () => ({ syncExcelToComputer: jest.fn() }));
const warehouse = { id: 'A', name: 'A仓库' };
const rows = [
  { order_no: 'OLD', model: 'OLD-MODEL', warehouse_name: 'A仓库', quantity: 5, scanned_at: '2025-01-03' },
  { order_no: 'NEW', model: 'NEW-MODEL', warehouse_name: 'A仓库', quantity: 7, scanned_at: '2026-10-31' },
] as Awaited<ReturnType<typeof getOutboundExportRows>>;
beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080', pairingKey: 'fixture-key' }));
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([]);
  jest.mocked(getOutboundExportRows).mockResolvedValue(rows);
  jest.mocked(reserveExportSequence).mockResolvedValue(4);
  jest.mocked(syncExcelToComputer).mockResolvedValue({ success: true });
});
it('exports all months for exactly the requested warehouse and preserves pairing', async () => {
  const result = await exportOutboundHistoryToComputer(warehouse);
  expect(getOutboundExportRows).toHaveBeenCalledWith('A');
  expect(result.recordCount).toBe(2);
  expect(result.fileName).toContain('A仓库');
  const call = jest.mocked(syncExcelToComputer).mock.calls[0];
  expect(call[0].map(sheet => sheet.name)).toEqual(['2025-01月', '2026-10月']);
  expect(call[1]).toBe('/outbound');
  expect(call[2]).toEqual({ ip: '127.0.0.1', port: '8080', pairingKey: 'fixture-key' });
  expect(call[6]).toBe(result.fileName);
  expect(call[7]).toEqual({ warehouse });
  expect(reserveExportSequence).toHaveBeenCalledWith('outbound', expect.any(Date));
  expect(jest.mocked(reserveExportSequence).mock.invocationCallOrder[0]).toBeLessThan(
    jest.mocked(syncExcelToComputer).mock.invocationCallOrder[0],
  );
  await exportOutboundHistoryToComputer({ id: 'B', name: 'B仓库' });
  expect(getOutboundExportRows).toHaveBeenLastCalledWith('B');
});
it('never falls back to exporting all warehouses when none is selected', async () => {
  await expect(exportOutboundHistoryToComputer({ id: '', name: '' })).rejects.toThrow('选择仓库');
  expect(getOutboundExportRows).not.toHaveBeenCalled();
  expect(syncExcelToComputer).not.toHaveBeenCalled();
});
it('rejects missing settings and allows a later retry', async () => {
  await AsyncStorage.removeItem(STORAGE_KEYS.SYNC_CONFIG);
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('配置电脑同步助手');
  expect(getOutboundExportRows).not.toHaveBeenCalled();
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  await expect(exportOutboundHistoryToComputer(warehouse)).resolves.toMatchObject({ recordCount: 2 });
});
it('rejects invalid helper settings before reading warehouse data or reserving a file name', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '65536' }));
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('端口');
  expect(getOutboundExportRows).not.toHaveBeenCalled();
  expect(reserveExportSequence).not.toHaveBeenCalled();
  expect(syncExcelToComputer).not.toHaveBeenCalled();
});
it('does not send empty data', async () => {
  jest.mocked(getOutboundExportRows).mockResolvedValueOnce([]);
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('暂无历史出库记录');
  expect(syncExcelToComputer).not.toHaveBeenCalled();
});
const reviewItem = (warehouseId: string, status: QueueItemStatus) => ({
  id: 'legacy-1', scanData: 'MODEL', status, timestamp: 1,
  parsed: { orderNo: 'ORDER', model: 'MODEL', batch: 'B', quantity: '1', warehouseId, warehouseName: '' },
});
it.each([
  ['A', QueueItemStatus.PENDING],
  ['A', QueueItemStatus.WRITING],
  [' ', QueueItemStatus.FAILED],
] as const)('blocks unresolved scans with warehouse "%s" and status %s', async (id, status) => {
  jest.mocked(scanQueue.restoreForReview).mockResolvedValueOnce([reviewItem(id, status), reviewItem('B', status)]);
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('1 条本仓库或仓库不明');
  expect(getOutboundExportRows).not.toHaveBeenCalled();
  expect(reserveExportSequence).not.toHaveBeenCalled();
  expect(syncExcelToComputer).not.toHaveBeenCalled();
});
it('allows exporting A while B has a pending review, and still blocks exporting B', async () => {
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([reviewItem('B', QueueItemStatus.FAILED)]);
  await expect(exportOutboundHistoryToComputer(warehouse)).resolves.toMatchObject({ recordCount: 2 });
  await expect(exportOutboundHistoryToComputer({ id: 'B', name: 'B仓库' })).rejects.toThrow('待核对');
  expect(getOutboundExportRows).toHaveBeenCalledTimes(1);
  expect(getOutboundExportRows).toHaveBeenCalledWith('A');
  expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
});
it('uses a new reserved filename for a later export after an unknown transfer outcome', async () => {
  jest.mocked(reserveExportSequence).mockResolvedValueOnce(4).mockResolvedValueOnce(5);
  jest.mocked(syncExcelToComputer).mockResolvedValueOnce({ success: false, message: 'offline' });
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('offline');
  await exportOutboundHistoryToComputer(warehouse);
  expect(jest.mocked(syncExcelToComputer).mock.calls.map(call => call[6])).toEqual([
    expect.stringMatching(/_04\.xlsx$/),
    expect.stringMatching(/_05\.xlsx$/),
  ]);
});
it('serializes exports until the current transfer settles', async () => {
  let finish!: (result: { success: boolean }) => void;
  jest.mocked(syncExcelToComputer).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const first = exportOutboundHistoryToComputer(warehouse);
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('正在导出');
  // Wait until the first call reaches the mocked network transfer.
  for (let i = 0; i < 20 && !finish; i++) await Promise.resolve();
  finish({ success: true });
  await first;
  await expect(exportOutboundHistoryToComputer(warehouse)).resolves.toMatchObject({ recordCount: 2 });
});
it('never uploads with a recycled sequence when the local reservation fails', async () => {
  jest.mocked(reserveExportSequence).mockRejectedValueOnce(new Error('无法保存导出序号'));
  await expect(exportOutboundHistoryToComputer(warehouse)).rejects.toThrow('无法保存导出序号');
  expect(syncExcelToComputer).not.toHaveBeenCalled();
  await expect(exportOutboundHistoryToComputer(warehouse)).resolves.toMatchObject({ recordCount: 2 });
});
