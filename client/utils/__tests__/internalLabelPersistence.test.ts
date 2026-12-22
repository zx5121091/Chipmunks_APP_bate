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

const account = 'shanghai-chipmunk';
async function issue(code: string, quantities = [100]) {
  const tasks = await labels.createInternalLabelTasks(stock(code), quantities);
  for (const task of tasks) await database.storeInternalLabelPrintTask({ ...task, status: 'submitted', printedCopies: 1 });
  return tasks;
}

it('finds labels beyond recent history and scopes scanned codes and literal model searches to one account', async () => {
  const created = await issue('SEARCH.%_123', Array(32).fill(1));
  const first = created[0];
  const result = await database.getInternalLabelsPage(account, 'search.%_123');
  expect(result).toMatchObject({ total: 32, totalPages: 4 });
  expect(result.items[0].label.packageId).toBe(created[31].internalPackageId);
  expect((await database.getInternalLabelsPage(account, 'SEARCH.%_123', 4)).items).toHaveLength(2);
  const byQr = await database.getInternalLabelsPage(account, first.sourceQr);
  expect(byQr.items).toHaveLength(1);
  expect(byQr.items[0]).toMatchObject({ createdAt: first.createdAt, printBlock: '', deleteBlock: '' });
  const short = '#' + first.internalPackageId!.slice(-6);
  expect((await database.getInternalLabelsPage(account, short)).items).toEqual(byQr.items);
  expect((await database.getInternalLabelsPage('wuxi-duneng', 'SEARCH.%_123')).total).toBe(0);
  await expect(database.getInternalLabelsPage('wuxi-duneng', first.sourceQr)).rejects.toThrow('不在当前账套');
});

it('retains the same QR for a fresh one-copy reprint and requires replacement before switching versions', async () => {
  const [created] = await issue('MANAGED.REPRINT');
  const label = await database.requireActiveInternalLabel(created.sourceQr);
  const task = await labels.prepareManagedReprint(label);
  expect(task).toMatchObject({ sourceQr: created.sourceQr, internalAction: 'reprint' });
  expect(task.id).not.toBe(created.id);
  await expect(labels.prepareManagedReprint(label)).rejects.toThrow('待打印');
  await expect(database.voidInternalLabels(account, [label])).rejects.toThrow('待打印');
  await database.storeInternalLabelPrintTask({ ...task, status: 'submitted', printedCopies: 1 });
  const correction = await printing.applyLabelQuantityCorrection(printing.createInternalLabelReprintTask(label), 90, account);
  await database.storeInternalLabelPrintTask({ ...correction, status: 'submitted', printedCopies: 2 });
  await expect(database.voidInternalLabels(account, [label])).rejects.toThrow('待换贴');
  await expect(labels.prepareManagedReprint(label)).rejects.toThrow('待换贴');
  await database.finishInternalLabelCorrection(correction.id, true);
  await expect(database.voidInternalLabels(account, [label])).rejects.toThrow('版本已失效');
  expect((await database.getInternalLabelsPage(account, correction.sourceQr)).items[0].label).toMatchObject({ quantity: 90, revision: 2 });
});

it('rolls back the whole selection on a late draft or business link and voids unused labels without deleting history', async () => {
  const created = await issue('MANAGED.VOID', [40, 60]);
  const packs = await Promise.all(created.map(t => database.requireActiveInternalLabel(t.sourceQr)));
  const key = 'HLS:' + packs[1].packageId;
  await database.setSystemConfigValue('inventory_check_records_by_erp_account_v1', JSON.stringify({ demo: [{ package_key: key }] }));
  await expect(database.voidInternalLabels(account, packs)).rejects.toThrow('草稿');
  await database.setSystemConfigValue('inventory_check_records_by_erp_account_v1', '{}');
  expect((await database.getInternalLabelsPage(account, 'MANAGED.VOID')).total).toBe(2);
  sqlite.prepare(`INSERT INTO [盘点记录] (id, check_no, warehouse_id, warehouse_name, scan_model, check_type, check_date, created_at, package_key)
    VALUES ('demo', 'demo', 'demo', 'demo', 'demo', 'demo', 'demo', 'demo', ?)`).run(key);
  await expect(database.voidInternalLabels(account, packs)).rejects.toThrow('业务记录');
  await expect(database.voidInternalLabels('wuxi-duneng', packs)).rejects.toThrow('跨账套');
  await database.voidInternalLabels(account, [packs[0]]);
  await expect(printing.prepareLabelReprint(created[0].sourceQr)).rejects.toThrow('已作废');
  await expect(database.requireActiveInternalLabel(created[1].sourceQr)).resolves.toMatchObject(packs[1]);
  expect((await labels.loadInternalLabelTasks()).tasks.find(t => t.id === created[0].id)?.status).toBe('submitted');
});

it('distinguishes equal short numbers and keeps both sides of a split protected', async () => {
  const [a, b] = ['ABCDEF123456F6P012', 'FEDCBA654321F6P012'].map(packageId => ({
    ...stock('MANAGED.COLLISION'), packageId, revision: 1,
  }));
  await database.registerInternalLabelPackages([a, b].map(label => ({
    label, task: { ...printing.createInternalLabelReprintTask(label, 'create'), status: 'submitted' },
  })));
  const hits = await database.getInternalLabelsPage(account, '#F6P012');
  expect(hits.items.map(item => item.label.packageId)).toEqual([b.packageId, a.packageId]);
  const source = printing.createInternalLabelReprintTask(a);
  expect((await database.getInternalLabelsPage(account, source.sourceQr)).items).toHaveLength(1);
  sqlite.prepare("UPDATE [内部标签包装] SET state = 'split' WHERE id = ?").run(a.packageId);
  sqlite.prepare('UPDATE [内部标签包装] SET label_json = ? WHERE id = ?')
    .run(JSON.stringify({ ...b, parentPackageId: a.packageId }), b.packageId);
  await expect(database.voidInternalLabels(account, [a])).rejects.toThrow('已拆包');
  await expect(database.voidInternalLabels(account, [b])).rejects.toThrow('保留追溯');
  await expect(labels.prepareManagedReprint(b)).rejects.toThrow('拆包打印');
  const children = await database.getInternalLabelsPage(account, '#F6P012');
  expect(children.items).toHaveLength(1);
  expect(children.items[0].deleteBlock).toContain('保留追溯');
});

it('protects uncertain jobs and cancels definite failed retries when cleaning a batch', async () => {
  const tasks = await labels.createInternalLabelTasks(stock('MANAGED.FAILED'), [10, 20, 30]);
  const packs = await Promise.all(tasks.map(t => database.requireActiveInternalLabel(t.sourceQr)));
  for (const [i, task] of tasks.entries()) {
    await database.storeInternalLabelPrintTask({ ...task, status: 'failed', retryAllowed: true, resultUnknown: i === 2 });
  }
  await expect(database.voidInternalLabels(account, packs)).rejects.toThrow('待核对');
  await database.voidInternalLabels(account, packs.slice(0, 2));
  expect((await database.getInternalLabelsPage(account, 'MANAGED.FAILED')).total).toBe(1);
  await expect(database.checkInternalLabelPrint(tasks[0])).rejects.toThrow('已作废');
  expect((await labels.loadInternalLabelTasks()).tasks.find(t => t.id === tasks[1].id)).toMatchObject({
    internalCanceled: true, retryAllowed: false,
  });
});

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

describe('internal print code safety', () => {
  const syncConfig = { ip: '127.0.0.1', port: '8080' };
  const storeFixture = (task: import('../labelReprint').LabelReprintTask) => {
    sqlite.prepare('UPDATE [内部标签打印任务] SET task_json = ? WHERE id = ?').run(JSON.stringify(task), task.id);
  };
  const readJob = async (id: string) => (await labels.loadInternalLabelTasks()).tasks.find(t => t.id === id)!;
  const mockReceipt = (jobId: string, copies: number) => {
    const response = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload });
    return jest.spyOn(global, 'fetch').mockImplementation(jest.fn()
      .mockResolvedValueOnce(response({
        status: 'ok', serviceId: 'palm-warehouse-sync', labelReprintApiVersion: 1, labelReprintSessionId: 'test',
        labelReprintSuppliers: [], labelReprintInternal: true, labelReprintInternalCreateSingle: true,
        labelReprintInternalReprintSingle: true,
      }))
      .mockResolvedValueOnce(response({ success: true, state: 'submitted', jobId, copies })));
  };

  it.each(['create', 'reprint', 'correction'] as const)('recovers an old case-only %s rejection under its original ID', async action => {
    const inventoryCode = 'Pro.TEST.' + action;
    const [created] = await labels.createInternalLabelTasks(stock(inventoryCode), [8]);
    if (action !== 'create') await database.storeInternalLabelPrintTask({ ...created, status: 'submitted' });
    const original = action === 'create' ? created : action === 'reprint'
      ? await labels.prepareManagedReprint(await database.requireActiveInternalLabel(created.sourceQr))
      : await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(created.sourceQr), 7);
    const copies = action === 'correction' ? 2 : 1;
    storeFixture({
      ...original, status: 'failed', errorCode: 'INVALID_LABEL_CONTENT', retryAllowed: false,
      lastError: '内部标签二维码中的存货编码与打印信息不一致', attemptCount: 1,
      record: { ...original.record, inventory_code: inventoryCode.toUpperCase() },
    });
    const fetch = mockReceipt(original.id, copies);
    try {
      const loaded = await readJob(original.id);
      expect(loaded).toMatchObject({ status: 'failed', retryAllowed: true, attemptCount: 1 });
      if (action === 'reprint') {
        const label = await database.requireActiveInternalLabel(created.sourceQr);
        await expect(labels.prepareManagedReprint(label)).rejects.toThrow('原任务重试');
      }
      expect(fetch).not.toHaveBeenCalled();
      const retry = () => printing.submitLabelReprint(loaded, { syncConfig, retryConfirmed: true });
      const [first, repeated] = await Promise.all([retry(), retry()]);
      expect(first).toMatchObject({ id: original.id, printedCopies: copies, status: 'submitted', attemptCount: 2 });
      expect(repeated).toEqual(first);
      expect(await retry()).toEqual(first);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({
        print_job_id: original.id, retry_confirmed: true, record: original.record,
      });
      expect((await readJob(original.id)).record).toEqual(original.record);
      if (action === 'correction') await labels.activateInternalLabelCorrection(first);
      expect(await database.requireActiveInternalLabel(original.sourceQr)).toMatchObject({
        inventoryCode, packageId: created.internalPackageId, quantity: original.quantity,
      });
    } finally { fetch.mockRestore(); }
  });

  it('corrects a retryable scan payload without changing the original label or reprint count', async () => {
    const [created] = await issue('Pro.TEST.scan', [8]);
    const scan = await printing.prepareLabelReprint(created.sourceQr);
    const retry = { ...scan, status: 'failed' as const, retryAllowed: true, attemptCount: 1,
      record: { ...scan.record, inventory_code: 'pro.test.scan' } };
    const fetch = mockReceipt(scan.id, 2);
    try {
      const result = await printing.submitLabelReprint(retry, { syncConfig, retryConfirmed: true });
      expect(result).toMatchObject({ id: scan.id, status: 'submitted', printedCopies: 2, record: scan.record });
      const payload = JSON.parse(String(fetch.mock.calls[1][1]?.body));
      expect(payload).toMatchObject({ print_job_id: scan.id, record: scan.record });
      expect(payload).not.toHaveProperty('internal_action');
      expect(retry.record.inventory_code).toBe('pro.test.scan');
    } finally { fetch.mockRestore(); }
  });

  it('keeps invalid and canceled receipts blocked and rejects other stock codes before contacting the helper', async () => {
    const [created] = await issue('Pro.TEST.block', [8]);
    const label = await database.requireActiveInternalLabel(created.sourceQr);
    const job = await labels.prepareManagedReprint(label);
    const failed = { ...job, status: 'failed' as const, errorCode: 'INVALID_LABEL_CONTENT', retryAllowed: false,
      lastError: '内部标签二维码中的存货编码与打印信息不一致', attemptCount: 1,
      record: { ...job.record, inventory_code: label.inventoryCode.toUpperCase() } };
    const fetch = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('no network'));
    try {
      for (const change of [{ internalCanceled: true }, { errorCode: 'JOB_CONFLICT' },
        { quantity: 9, record: { ...failed.record, quantity: 9 } },
        { record: { ...failed.record, inventory_code: 'OTHER' } }]) {
        storeFixture({ ...failed, ...change });
        expect((await readJob(job.id)).retryAllowed).toBe(false);
      }
      const result = await printing.submitLabelReprint({
        ...failed, retryAllowed: true, record: { ...job.record, inventory_code: 'OTHER' },
      }, { syncConfig, retryConfirmed: true });
      expect(result).toMatchObject({ status: 'failed', retryAllowed: false, lastError: expect.stringContaining('存货编码') });
      expect((await readJob(job.id)).retryAllowed).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it('rejects a changed QR in a pending correction before printing or activating and allows cancellation', async () => {
    const [original] = await issue('Pro.TEST.pending', [8]);
    const change = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(original.sourceQr), 7);
    const badQr = change.sourceQr.toUpperCase();
    const altered = { ...change, sourceQr: badQr, record: { ...change.record, source_qr: badQr,
      inventory_code: change.record.inventory_code!.toUpperCase() } };
    storeFixture(altered);
    await expect(database.checkInternalLabelPrint(altered)).rejects.toThrow('登记');
    storeFixture({ ...altered, status: 'submitted' });
    await expect(labels.activateInternalLabelCorrection(altered)).rejects.toThrow('登记');
    await labels.cancelInternalLabelCorrection(altered);
    expect((await database.requireActiveInternalLabel(original.sourceQr)).inventoryCode).toBe('Pro.TEST.pending');
  });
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

