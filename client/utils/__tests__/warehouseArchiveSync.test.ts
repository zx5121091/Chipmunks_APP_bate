import { getAllWarehouses } from '../database';
import { syncExcelToComputer } from '../excel';
import { invalidateSuccessfulHealthCheck, testConnection } from '../heartbeat';
import { syncWarehouseDirectories } from '../syncWarehouseDirectories';
import { lockForOtaApply } from '../otaSafety';
import { InteractionManager } from 'react-native';
import * as XLSX from 'xlsx';

jest.mock('../database', () => ({ getAllWarehouses: jest.fn() }));
jest.mock('../syncConnection', () => ({ reportSyncConnectionResult: jest.fn() }));

const config = { ip: '192.0.2.71', port: '8080', pairingKey: 'example-key' };
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const health = { status: 'ok', serviceId: 'palm-warehouse-sync', pairingAuthenticated: true };
const sheets = [{ name: '明细', headers: ['版本号'], rows: [['V2']] }];
const warehouse = { id: 'erp-account:shanghai-chipmunk', name: '无锡总仓' };

const reply = (payload: unknown) => ({
  ok: true,
  json: async () => payload,
  text: async () => JSON.stringify(payload),
} as Response);

beforeEach(() => {
  invalidateSuccessfulHealthCheck(config);
  fetchMock.mockReset();
  global.fetch = fetchMock;
  jest.mocked(getAllWarehouses).mockResolvedValue([warehouse]);
});

afterEach(() => { global.fetch = originalFetch; });

it.each([true, false])('sends a stable inventory identity end to end for archive support %s', async supported => {
  const expected = supported ? '盘点.xlsx' : '盘点_example123.xlsx';
  fetchMock.mockResolvedValueOnce(reply({ ...health, inventoryArchiveApiVersion: supported ? 1 : undefined }))
    .mockResolvedValueOnce(reply({ success: true, fileName: expected }));
  await expect(syncExcelToComputer(sheets, '/inventory', config, undefined, undefined, undefined,
    '盘点.xlsx', { warehouse, inventoryArchiveId: 'example123', inventoryArchiveRevision: 3 })).resolves.toMatchObject({ success: true, fileName: expected });
  const [rawUrl, init] = fetchMock.mock.calls[1];
  expect(init.headers).toEqual({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'X-Sync-Pairing-Key': 'example-key',
  });
  expect(new URL(rawUrl).searchParams.get('file_name')).toBe(expected);
  const workbook = XLSX.read(new Uint8Array(init.body), { type: 'array' });
  expect(workbook.Props?.Subject).toBe('palm-inventory:example123');
  expect(workbook.Props?.Keywords).toBe('palm-inventory-revision:3');
});

it.each([true, false])('sends identity and revision for inbound sync with archive support %s', async supported => {
  const name = '入库单_' + '仓'.repeat(103) + '.xlsx';
  const archiveId = 'f'.repeat(32);
  for (const revision of [2, 1]) {
    invalidateSuccessfulHealthCheck(config);
    const suffix = `_${archiveId}_v${revision}.xlsx`;
    const expected = supported ? name : name.slice(0, 120 - suffix.length) + suffix;
    fetchMock.mockResolvedValueOnce(reply({ ...health, warehouseArchiveApiVersion: 1, inboundArchiveApiVersion: supported ? 1 : undefined }))
      .mockResolvedValueOnce(reply({ success: true, fileName: expected }));
    await expect(syncExcelToComputer(sheets, '/inbound', config, undefined, undefined, undefined, name,
      { warehouse, accountKey: 'A', inboundArchiveId: archiveId, inboundArchiveRevision: revision }))
      .resolves.toMatchObject({ success: true, fileName: expected });
    const [rawUrl, init] = fetchMock.mock.calls.at(-1)!;
    expect(new URL(rawUrl).searchParams.get('file_name')).toBe(expected);
    expect(new URL(rawUrl).searchParams.get('erp_account_key')).toBe('A');
    const workbook = XLSX.read(new Uint8Array(init.body), { type: 'array' });
    expect(workbook.Props?.Subject).toBe(`palm-inbound:${archiveId}`);
    expect(workbook.Props?.Keywords).toBe(`palm-inbound-revision:${revision}`);
  }
});

it.each([true, false])('passes the warehouse only to helpers supporting archives: %s', async supported => {
  fetchMock.mockResolvedValueOnce(reply({ ...health, warehouseArchiveApiVersion: supported ? 1 : undefined }))
    .mockResolvedValueOnce(reply({ success: true, fileName: '盘点.xlsx' }));
  await expect(syncExcelToComputer(sheets, '/inventory', config,
    undefined, undefined, undefined, '盘点.xlsx', { warehouse, accountKey: 'shanghai-chipmunk' })).resolves.toMatchObject({ success: true });
  const url = new URL(fetchMock.mock.calls[1][0]);
  expect(url.pathname).toBe('/inventory');
  expect(url.searchParams.get('file_name')).toBe('盘点.xlsx');
  expect(url.searchParams.get('warehouse_name')).toBe(supported ? warehouse.name : null);
  expect(url.searchParams.get('erp_account_key')).toBe(supported ? 'shanghai-chipmunk' : null);
  expect(url.searchParams.get('warehouse_id')).toBe(supported ? warehouse.id : null);
});

it('releases the OTA lock and ignores a late print receipt once an upload times out', async () => {
  jest.useFakeTimers();
  const idle = jest.spyOn(InteractionManager, 'runAfterInteractions');
  idle.mockImplementation(callback => { if (typeof callback === 'function') callback(); return { cancel: jest.fn() } as ReturnType<typeof InteractionManager.runAfterInteractions>; });
  try {
    let finish!: (body: string) => void;
    fetchMock.mockResolvedValueOnce(reply(health)).mockResolvedValueOnce({
      ok: true, text: () => new Promise(resolve => { finish = resolve; }),
    });
    const accepted = jest.fn(), failed = jest.fn();
    const request = syncExcelToComputer(sheets, '/labels', config, undefined, accepted, failed, undefined, { requireNativePrint: true });
    await jest.advanceTimersByTimeAsync(0);
    expect(() => lockForOtaApply()).toThrow();
    await jest.advanceTimersByTimeAsync(30_001);
    expect(failed).toHaveBeenCalledWith(expect.stringContaining('核对是否出纸'));
    expect(await request).toMatchObject({ success: false });
    lockForOtaApply()();
    finish(JSON.stringify({ success: true, nativePrint: true }));
    await jest.advanceTimersByTimeAsync(0);
    expect(accepted).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally { idle.mockRestore(); jest.useRealTimers(); }
});

it('precreates the changed roster and resends it after a helper restart', async () => {
  const loadHealth = (labelReprintSessionId: string) => {
    fetchMock.mockResolvedValueOnce(reply({ ...health, warehouseArchiveApiVersion: 1, labelReprintSessionId }));
    return testConnection(config, { force: true });
  };
  const publish = () => syncWarehouseDirectories(config, () => true);
  await loadHealth('first');
  fetchMock.mockResolvedValue(reply({ success: true }));
  await publish();
  await publish();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toBe('http://192.0.2.71:8080/warehouses');
  expect(fetchMock.mock.calls[1][1].headers['X-Sync-Pairing-Key']).toBe('example-key');
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ warehouses: [warehouse] });

  const renamed = { ...warehouse, name: '新仓库' };
  jest.mocked(getAllWarehouses).mockResolvedValue([renamed]);
  await publish();
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ warehouses: [renamed] });

  await loadHealth('restarted');
  await publish();
  expect(fetchMock).toHaveBeenCalledTimes(5);
  expect(JSON.parse(fetchMock.mock.calls[4][1].body)).toEqual({ warehouses: [renamed] });
});
