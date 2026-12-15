import { createRequire } from 'node:module';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';
import type { InternalLabelStock } from '../internalLabelCode';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async () => mockAdapter }));

const { DatabaseSync } = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite');
const sqlite = new DatabaseSync(':memory:');
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
let mockFailJobInsert = false;
const mockAdapter = {
  closeAsync: async () => { /* Keep the fixture alive across initialization. */ },
  execAsync: async (sql: string) => { sqlite.exec(sql); },
  getAllAsync: async <T,>(sql: string, params: string[] = []) => sqlite.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: string[] = []) =>
    (sqlite.prepare(sql).get(...params) || null) as T | null,
  runAsync: async (sql: string, params: string[] = []) => {
    if (mockFailJobInsert && sql.includes('INSERT INTO [内部标签打印任务]')) throw new Error('fixture job insert failure');
    const result = sqlite.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  },
};
let database: typeof import('../database');
let labels: typeof import('../internalLabels');
let printing: typeof import('../labelReprint');
const stock = (inventoryCode: string): InternalLabelStock => ({
  accountKey: 'shanghai-chipmunk', warehouseName: '无锡总仓', warehouseCode: '001',
  inventoryCode, inventoryName: '贴片电阻', specification: '12KΩ,±1%,0402', quantity: 100,
});

beforeAll(async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  database = require('../database');
  labels = require('../internalLabels');
  printing = require('../labelReprint');
  await database.initDatabase();
});
afterAll(() => {
  sqlite.close();
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
});

// Pause the next local write at BEGIN while the other page starts loading.
async function reopenDuringWrite<T>(write: () => Promise<T>) {
  let entered!: () => void;
  let release!: () => void;
  const starting = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = mockAdapter.execAsync;
  const pause = jest.spyOn(mockAdapter, 'execAsync').mockImplementation(async sql => {
    if (sql === 'BEGIN IMMEDIATE TRANSACTION') {
      entered();
      await gate;
    }
    return original(sql);
  });
  try {
    const operation = write();
    await starting;
    const history = labels.loadInternalLabelTasks();
    await new Promise<void>(resolve => setImmediate(resolve));
    release();
    return await Promise.all([operation, history] as const);
  } finally { release(); pause.mockRestore(); }
}

it('restores every pending package when a page reopens during batch registration', async () => {
  const [created, history] = await reopenDuringWrite(() =>
    labels.createInternalLabelTasks(stock('RES.REOPEN'), [40, 60]));
  for (const task of created) {
    expect(history.tasks.find(job => job.id === task.id)).toMatchObject({ quantity: task.quantity, status: 'pending' });
  }
});

it('can reopen existing jobs after an overlapping registration rolls back', async () => {
  const [saved] = await labels.createInternalLabelTasks(stock('RES.KEPT'), [100]);
  mockFailJobInsert = true;
  try {
    const [, history] = await reopenDuringWrite(() =>
      expect(labels.createInternalLabelTasks(stock('RES.ABORTED'), [40, 60])).rejects.toThrow('fixture job insert failure'));
    expect(history.tasks.some(task => task.id === saved.id)).toBe(true);
    expect(await labels.findExistingInternalLabelPackage(stock('RES.ABORTED'))).toBe(false);
  } finally { mockFailJobInsert = false; }
});

it.each([true, false])('restores the committed correction state on reopen (activate=%s)', async activate => {
  const [created] = await labels.createInternalLabelTasks(stock('RES.HANDOVER.' + activate), [100]);
  const source = await printing.prepareLabelReprint(created.sourceQr);
  const [correction, staged] = await reopenDuringWrite(() => printing.applyLabelQuantityCorrection(source, 90));
  expect(staged.tasks.find(job => job.id === correction.id)).toMatchObject({ status: 'pending', quantity: 90 });
  await database.storeInternalLabelPrintTask({ ...correction, status: 'submitted', printedCopies: 2 });
  const [, finished] = await reopenDuringWrite(() => database.finishInternalLabelCorrection(correction.id, activate));
  expect(finished.tasks.find(job => job.id === correction.id)).toMatchObject(
    activate ? { internalActivated: true } : { internalCanceled: true });
});

it('atomically rejects a competing registration while allowing multiple packs in one allocation', async () => {
  const item = stock('RES.CONCURRENT');
  const results = await Promise.allSettled([
    labels.createInternalLabelTasks(item, [40, 60]), labels.createInternalLabelTasks(item, [100]),
  ]);
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  expect(rejected.reason.message).toContain('已有内部包装');
  const successful = results.find(result => result.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof labels.createInternalLabelTasks>>>;
  const rows = sqlite.prepare('SELECT id FROM [内部标签包装] WHERE inventory_code = ?').all(item.inventoryCode);
  expect(rows).toHaveLength(successful.value.length);
  expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
});

it('registers only the requested packs and keeps their codes valid after a later partial allocation', async () => {
  const item = { ...stock('RES.PARTIAL'), quantity: 20_000 };
  const batch = await labels.createInternalLabelTasks(item, Array(10).fill(1_000));
  expect(batch).toHaveLength(10);
  expect(new Set(batch.map(task => task.internalPackageId)).size).toBe(10);
  expect(new Set(batch.map(task => task.id)).size).toBe(10);

  const restocked = { ...item, quantity: 25_000 };
  await expect(labels.createInternalLabelTasks(restocked, [5_000])).rejects.toThrow('已有内部包装');
  const [extra] = await labels.createInternalLabelTasks(restocked, [5_000], { allowExistingStock: true });
  const { tasks } = await labels.loadInternalLabelTasks();
  expect(tasks.filter(task => task.model === item.inventoryCode)).toHaveLength(11);
  for (const task of [...batch, extra]) {
    const quantity = task === extra ? 5_000 : 1_000;
    await expect(database.requireActiveInternalLabel(task.sourceQr)).resolves.toMatchObject({
      packageId: task.internalPackageId, quantity, revision: 1,
    });
    expect(tasks.find(job => job.id === task.id)).toMatchObject({ quantity, sourceQr: task.sourceQr, status: 'pending' });
  }
});

it('rejects empty, invalid or excessive allocations without registering any packs', async () => {
  const item = stock('RES.INVALID');
  for (const quantities of [[], [1, 0], [-1], [1.5], [NaN], [Number.MAX_SAFE_INTEGER + 1]]) {
    await expect(labels.createInternalLabelTasks(item, quantities)).rejects.toThrow();
  }
  await expect(labels.createInternalLabelTasks(item, [60, 41], { allowExistingStock: true })).rejects.toThrow('超出 ERP 现存量');
  expect(await labels.findExistingInternalLabelPackage(item)).toBe(false);
  expect((await labels.loadInternalLabelTasks()).tasks.some(task => task.model === item.inventoryCode)).toBe(false);
});

it('requires explicit confirmation for another allocation and keeps account/warehouse scopes independent', async () => {
  const item = stock('RES.EXPLICIT');
  await labels.createInternalLabelTasks(item, [40, 60]);
  await expect(labels.createInternalLabelTasks({ ...item, inventoryCode: 'res.explicit' }, [100]))
    .rejects.toThrow('已有内部包装');
  await expect(labels.createInternalLabelTasks(item, [100], { allowExistingStock: true })).resolves.toHaveLength(1);
  await expect(labels.createInternalLabelTasks({ ...item, warehouseCode: '002', warehouseName: '苏州仓' }, [100]))
    .resolves.toHaveLength(1);
  await expect(labels.createInternalLabelTasks({ ...item, accountKey: 'wuxi-duneng' }, [100])).resolves.toHaveLength(1);
});

it('rolls back package registration when its print job cannot be saved, allowing a clean retry', async () => {
  const item = stock('RES.ROLLBACK');
  mockFailJobInsert = true;
  try { await expect(labels.createInternalLabelTasks(item, [40, 60])).rejects.toThrow('fixture job insert failure'); }
  finally { mockFailJobInsert = false; }
  expect(await labels.findExistingInternalLabelPackage(item)).toBe(false);
  await expect(labels.createInternalLabelTasks(item, [40, 60])).resolves.toHaveLength(2);
});

it('blocks both newly scanned and previously prepared old-label reprints during replacement', async () => {
  const [created] = await labels.createInternalLabelTasks(stock('RES.PENDING'), [100]);
  const prepared = await printing.prepareLabelReprint(created.sourceQr);
  const correction = await printing.applyLabelQuantityCorrection(prepared, 90);
  // Existing warehouse work retains the physical label until explicit replacement.
  await expect(database.requireActiveInternalLabel(created.sourceQr)).resolves.toMatchObject({ quantity: 100 });
  await expect(printing.prepareLabelReprint(created.sourceQr)).rejects.toThrow('待换贴');
  await expect(database.checkInternalLabelPrint(prepared)).rejects.toThrow('待换贴');
  await expect(database.checkInternalLabelPrint(correction)).resolves.toBeUndefined();
  await database.storeInternalLabelPrintTask({ ...correction, status: 'submitted' });
  await expect(database.checkInternalLabelPrint(prepared)).rejects.toThrow('待换贴');
  await database.finishInternalLabelCorrection(correction.id, true);
  await expect(printing.prepareLabelReprint(created.sourceQr)).rejects.toThrow('版本已失效');
  await expect(printing.prepareLabelReprint(correction.sourceQr)).resolves.toMatchObject({ quantity: 90 });
});

it('restores old-label reprint eligibility when replacement is cancelled without reusing an issued revision', async () => {
  const [created] = await labels.createInternalLabelTasks(stock('RES.CANCEL'), [100]);
  const prepared = await printing.prepareLabelReprint(created.sourceQr);
  const correction = await printing.applyLabelQuantityCorrection(prepared, 90);
  await database.finishInternalLabelCorrection(correction.id, false);
  await expect(printing.prepareLabelReprint(created.sourceQr)).resolves.toMatchObject({ quantity: 100 });
  const next = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(created.sourceQr), 80);
  expect(next.sourceQr.endsWith('~#~3')).toBe(true);
  await expect(database.checkInternalLabelPrint(correction)).rejects.toThrow('已失效');
});

it('rejects a backup containing only HLS inbound references without its package registry', async () => {
  sqlite.exec('SAVEPOINT missing_internal_registry');
  try {
    sqlite.exec('ALTER TABLE [内部标签打印任务] RENAME TO [fixture_internal_jobs]');
    sqlite.exec('ALTER TABLE [内部标签包装] RENAME TO [fixture_internal_packages]');
    sqlite.exec(`INSERT INTO [入库记录]
      (id, inbound_no, warehouse_id, warehouse_name, scan_model, quantity, in_date, created_at, package_key)
      VALUES ('HLS-INBOUND', 'II-HLS', '001', '无锡总仓', '测试物料', 100, '2026-11-12', '2026-11-12', 'HLS:INBOUNDONLY1')`);
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .rejects.toThrow('备份含内部标签作业记录');
  } finally { sqlite.exec('ROLLBACK TO missing_internal_registry; RELEASE missing_internal_registry'); }
});

it('reattaches to a live print while its receipt is saving and only recovers orphaned jobs as unknown', async () => {
  const [live, interrupted] = await labels.createInternalLabelTasks(stock('RES.RECOVERY'), [50, 50]);
  await database.storeInternalLabelPrintTask({ ...interrupted, status: 'submitting' });
  const response = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });
  const fetch = jest.spyOn(global, 'fetch').mockImplementation(jest.fn()
    .mockResolvedValueOnce(response({
      status: 'ok', serviceId: 'palm-warehouse-sync', labelReprintApiVersion: 1, labelReprintSessionId: 'session-1',
      labelReprintSuppliers: [], labelReprintInternal: true, labelReprintInternalCreateSingle: true,
    }))
    .mockResolvedValueOnce(response({ success: true, state: 'submitted', jobId: live.id, copies: 1 })));
  let entered!: () => void;
  let release!: () => void;
  const saving = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const persist = database.storeInternalLabelPrintTask;
  const save = jest.spyOn(database, 'storeInternalLabelPrintTask').mockImplementation(async task => {
    if (task.status === 'submitted') { entered(); await gate; }
    return persist(task);
  });
  const settled = jest.fn();
  const request = printing.submitLabelReprint(live, { syncConfig: { ip: '127.0.0.1', port: '8080' } });
  try {
    await saving;
    const { tasks } = await labels.loadInternalLabelTasks(settled);
    expect(tasks.find(task => task.id === live.id)).toMatchObject({ status: 'submitting', retryAllowed: false });
    expect(tasks.find(task => task.id === interrupted.id)).toMatchObject({ status: 'failed', resultUnknown: true });
    expect(settled).not.toHaveBeenCalled();
    release();
    await request;
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ id: live.id, status: 'submitted', printedCopies: 1 }));
    expect(fetch.mock.calls.map(([, options]) => options?.method)).toEqual(['GET', 'POST']);
  } finally {
    release();
    await request;
    save.mockRestore();
    fetch.mockRestore();
  }
});

it('returns the stored receipt to a stale retry without resending, preserving correction activation', async () => {
  const [created] = await labels.createInternalLabelTasks(stock('RES.RECEIPT'), [100]);
  await database.storeInternalLabelPrintTask({ ...created, status: 'submitted', printedCopies: 1 });
  const correction = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(created.sourceQr), 90);
  const receipt = { ...correction, status: 'submitted' as const, printedCopies: 2 as const, reprintSessionId: 'session-1' };
  await database.storeInternalLabelPrintTask(receipt);
  const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('offline'));
  try {
    const stale = { ...correction, status: 'failed' as const };
    await expect(printing.submitLabelReprint(stale, { retryConfirmed: true })).resolves.toEqual(receipt);
    expect(fetch).not.toHaveBeenCalled();
    expect((await database.readInternalLabelPrintTasks()).tasks.find(job => job.id === correction.id)).toEqual(receipt);
    await database.finishInternalLabelCorrection(correction.id, true);
    await expect(database.requireActiveInternalLabel(correction.sourceQr)).resolves.toMatchObject({ quantity: 90 });
  } finally { fetch.mockRestore(); }
});

