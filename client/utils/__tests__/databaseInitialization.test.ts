import { createRequire } from 'node:module';
import type { SQLInputValue } from 'node:sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (name: string) => name === 'WarehouseDatabaseMaintenance'
    ? { acquireAsync: async () => true, releaseAsync: async () => undefined }
    : null,
}));
jest.mock('expo-sqlite', () => ({
  openDatabaseAsync: (...args: unknown[]) => mockOpenDatabase(...args),
}));
jest.mock('../databaseRestoreJournal', () => ({
  ...jest.requireActual('../databaseRestoreJournal'),
  recoverInterruptedDatabaseRestore: () => mockRecoverDatabaseRestore(),
}));
jest.mock('../workDraftIsolation', () => ({
  ...jest.requireActual('../workDraftIsolation'),
  recoverInterruptedWorkDraftIsolation: () => mockRecoverWorkDraftIsolation(),
}));

const { DatabaseSync } = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite');
const mockOpenDatabase = jest.fn<Promise<SQLiteDatabase>, unknown[]>();
const mockRecoverDatabaseRestore = jest.fn<Promise<void>, []>();
const mockRecoverWorkDraftIsolation = jest.fn<Promise<void>, []>();
const events: string[] = [];
const fixtures: InstanceType<typeof DatabaseSync>[] = [];
const handles: ReturnType<typeof createHandle>[] = [];
let database: typeof import('../database');

const locked = new Error(
  "Call to function 'NativeStatement.finalizeAsync' has been rejected. Caused by: database is locked"
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function createHandle(options: {
  writeError?: Error;
  schemaError?: Error;
  migrationError?: Error;
  version?: number;
  existingFixture?: InstanceType<typeof DatabaseSync>;
} = {}) {
  const label = `connection-${handles.length + 1}`;
  const fixture = options.existingFixture ?? new DatabaseSync(':memory:');
  if (!options.existingFixture) {
    fixtures.push(fixture);
    fixture.exec(`
      CREATE TABLE [系统配置] (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO [系统配置] VALUES ('install_id', 'initialization-test');
      INSERT INTO [系统配置] VALUES ('db_version', '${options.version ?? 1}');
      PRAGMA user_version = ${options.version ?? 1};
    `);
  }
  const statements: string[] = [];
  const record = (sql: string) => { statements.push(sql); };
  const adapter = {
    closeAsync: jest.fn(async () => { events.push(`close:${label}`); }),
    execAsync: jest.fn(async (sql: string) => {
      record(sql);
      if (options.schemaError && /CREATE TABLE/i.test(sql)) throw options.schemaError;
      fixture.exec(sql);
    }),
    runAsync: jest.fn(async (sql: string, params: SQLInputValue[] = []) => {
      record(sql);
      if (options.writeError) throw options.writeError;
      const result = fixture.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
    }),
    getFirstAsync: jest.fn(async (sql: string, params: SQLInputValue[] = []) => {
      record(sql);
      return fixture.prepare(sql).get(...params) ?? null;
    }),
    getAllAsync: jest.fn(async (sql: string, params: SQLInputValue[] = []) => {
      record(sql);
      if (options.migrationError && /SELECT \* FROM \[扫码解析规则\]/i.test(sql)) {
        throw options.migrationError;
      }
      return fixture.prepare(sql).all(...params);
    }),
    withExclusiveTransactionAsync: async (task: (transaction: SQLiteDatabase) => Promise<void>) => {
      fixture.exec('BEGIN IMMEDIATE');
      try {
        await task(adapter as unknown as SQLiteDatabase);
        fixture.exec('COMMIT');
      } catch (error) {
        fixture.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const handle = { adapter, label, statements };
  handles.push(handle);
  events.push(`open:${label}`);
  return handle;
}

beforeEach(() => {
  jest.resetModules();
  events.length = 0;
  handles.length = 0;
  mockOpenDatabase.mockReset();
  mockOpenDatabase.mockImplementation(async () => createHandle().adapter as unknown as SQLiteDatabase);
  mockRecoverDatabaseRestore.mockReset().mockResolvedValue(undefined);
  mockRecoverWorkDraftIsolation.mockReset().mockResolvedValue(undefined);
  // jest-expo may default to web; these cases must exercise native initialization.
  const { Platform } = require('react-native') as typeof import('react-native');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  database = require('../database');
});

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

it('closes a failed finalize/locked connection before opening the successful retry', async () => {
  const closing = deferred();
  const allowClose = deferred();
  mockOpenDatabase.mockImplementationOnce(async () => {
    const handle = createHandle({ writeError: locked });
    handle.adapter.closeAsync.mockImplementation(async () => {
      closing.resolve();
      await allowClose.promise;
      events.push(`close:${handle.label}`);
    });
    return handle.adapter as unknown as SQLiteDatabase;
  });

  const initialization = database.initDatabase();
  const settled = initialization.then(() => undefined, () => undefined);
  try {
    await Promise.race([closing.promise, settled]);
    expect(handles[0].adapter.closeAsync).toHaveBeenCalledTimes(1);
    expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
  } finally {
    allowClose.resolve();
    await settled;
  }

  await expect(initialization).resolves.toBeUndefined();

  expect(mockOpenDatabase).toHaveBeenCalledTimes(2);
  expect(handles[0].adapter.closeAsync).toHaveBeenCalledTimes(1);
  expect(events.indexOf(`close:${handles[0].label}`))
    .toBeLessThan(events.indexOf(`open:${handles[1].label}`));
  expect(handles[1].adapter.closeAsync).not.toHaveBeenCalled();
});

it('lets an initialization transaction failure reach the outer retry without awaiting its own initialization', async () => {
  mockOpenDatabase.mockImplementationOnce(async () =>
    createHandle({ migrationError: locked }).adapter as unknown as SQLiteDatabase);

  await expect(database.initDatabase()).resolves.toBeUndefined();

  expect(mockOpenDatabase).toHaveBeenCalledTimes(2);
  expect(handles[0].adapter.closeAsync).toHaveBeenCalledTimes(1);
  expect(events.indexOf(`close:${handles[0].label}`))
    .toBeLessThan(events.indexOf(`open:${handles[1].label}`));
}, 8000);

it('reports a persistent lock after bounded retries and permits a new manual initialization', async () => {
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ writeError: locked }).adapter as unknown as SQLiteDatabase);

  await expect(database.initDatabase()).rejects.toThrow(locked.message);
  const failedHandles = [...handles];
  const failedAttempts = mockOpenDatabase.mock.calls.length;
  mockOpenDatabase.mockImplementation(async () => createHandle().adapter as unknown as SQLiteDatabase);

  await expect(database.initDatabase()).resolves.toBeUndefined();

  expect(failedAttempts).toBe(3);
  for (const handle of failedHandles) expect(handle.adapter.closeAsync).toHaveBeenCalledTimes(1);
  expect(mockOpenDatabase).toHaveBeenCalledTimes(failedAttempts + 1);
  expect(handles.at(-1)?.adapter.closeAsync).not.toHaveBeenCalled();
});

it('shares recovery and native initialization across concurrent calls', async () => {
  const storage = require('@react-native-async-storage/async-storage') as typeof import('@react-native-async-storage/async-storage').default;
  const { DATABASE_RESTORE_JOURNAL_KEY } = require('../databaseRestoreJournal') as typeof import('../databaseRestoreJournal');
  await storage.setItem(DATABASE_RESTORE_JOURNAL_KEY, 'journal exists');
  const recovery = deferred();
  const enteredRecovery = deferred();
  mockRecoverDatabaseRestore.mockImplementation(() => {
    enteredRecovery.resolve();
    return recovery.promise;
  });
  const first = database.initDatabase();
  const second = database.initDatabase();
  const result = Promise.all([first, second]);

  try {
    await Promise.race([
      enteredRecovery.promise,
      result.then(() => { throw new Error('Initialization completed before recovery'); }),
    ]);
    expect(mockRecoverDatabaseRestore).toHaveBeenCalledTimes(1);
    expect(mockOpenDatabase).not.toHaveBeenCalled();
  } finally {
    recovery.resolve();
    try { await result; }
    finally { await storage.removeItem(DATABASE_RESTORE_JOURNAL_KEY); }
  }

  expect(mockRecoverWorkDraftIsolation).toHaveBeenCalledTimes(1);
  expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
});

it('shares one bounded cold open when simultaneous draft reads encounter a persistent lock', async () => {
  mockOpenDatabase.mockRejectedValue(locked);
  const reads = await Promise.allSettled([
    database.getSystemConfigEntries(['@outbound_work_draft']),
    database.listSystemConfigEntries('inbound_scan_records:'),
  ]);
  expect(reads).toEqual([
    { status: 'rejected', reason: locked },
    { status: 'rejected', reason: locked },
  ]);
  expect(mockOpenDatabase).toHaveBeenCalledTimes(3);
}, 10000);

it('initializes the database from a first draft save without waiting on that save in recovery', async () => {
  const { recoverInterruptedWorkDraftIsolation } = jest.requireActual('../workDraftIsolation') as
    typeof import('../workDraftIsolation');
  const { workDraftStorage } = require('../workDraftIsolation') as typeof import('../workDraftIsolation');
  mockRecoverWorkDraftIsolation.mockImplementation(recoverInterruptedWorkDraftIsolation);

  const key = 'inventory_check_records_by_erp_account_v1';
  const value = JSON.stringify({ 'account:warehouse': [{ id: 'scan-1' }] });
  const write = workDraftStorage.setItem(key, value);
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect(Promise.race([
      write.then(() => 'saved'),
      new Promise<'timed out'>(resolve => {
        timeoutId = setTimeout(() => resolve('timed out'), 2500);
      }),
    ])).resolves.toBe('saved');
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }

  await expect(database.getSystemConfigValue(key)).resolves.toBe(value);
  expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
}, 10000);

it('finishes a legacy restore journal before the first SQLite-backed scan draft is written', async () => {
  const storage = require('@react-native-async-storage/async-storage') as
    typeof import('@react-native-async-storage/async-storage').default;
  const drafts = jest.requireActual<typeof import('../workDraftIsolation')>('../workDraftIsolation');
  mockRecoverWorkDraftIsolation.mockImplementation(drafts.recoverInterruptedWorkDraftIsolation);
  const key = '@outbound_work_draft';
  const pendingKey = '@database_restore_work_copy_pending_v1';
  const id = 'legacy-recovery-with-new-scan';
  await storage.multiSet([
    [pendingKey, id],
    [`@database_restore_work_copy_v1:${id}`, JSON.stringify({
      id, databaseFileName: 'old.db', state: 'isolated', createdAt: '2026-10-15',
      entries: [], lateEntries: [],
    })],
    [key, 'previous order'],
  ]);

  await drafts.workDraftStorage.setItem(key, 'current order');

  expect(await storage.getItem(pendingKey)).toBeNull();
  expect(await storage.getItem(key)).toBeNull();
  expect((await drafts.listIsolatedWorkDrafts()).find(archive => archive.id === id)?.lateEntries)
    .toContainEqual([key, 'previous order']);
  expect(await database.getSystemConfigValue(key)).toBe('current order');
}, 8000);

it('sets busy_timeout as the first SQL statement before attempting schema or cleanup writes', async () => {
  await database.initDatabase();

  expect(handles[0].statements[0].trim()).toMatch(/^PRAGMA\s+busy_timeout\s*=\s*5000\s*;?$/i);
  expect(handles[0].statements.some(sql => /DELETE FROM \[系统配置\]/.test(sql))).toBe(true);
});

it('recovers stale native handles in inbound duplicate checks and the home data probe', async () => {
  await database.initDatabase();
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ existingFixture: fixtures[0] }).adapter as unknown as SQLiteDatabase);

  const checks: Array<() => Promise<unknown>> = [
    () => database.assertPackageIsNotSplit(inboundPackageKey),
    () => database.checkInboundPackageExists(inboundPackageKey),
    () => database.checkInboundTraceNoExists('TRACE-RECOVERY'),
    () => database.hasAnyMaterials(),
  ];

  for (const check of checks) {
    const failedHandle = handles.at(-1)!;
    failedHandle.adapter.getFirstAsync.mockRejectedValueOnce(new Error('database is closed'));
    await check();
    expect(failedHandle.adapter.closeAsync).toHaveBeenCalledTimes(1);
    expect(handles.at(-1)).not.toBe(failedHandle);
  }
});

it('does not report an empty database when the home material probe keeps failing', async () => {
  await database.initDatabase();
  handles.at(-1)!.adapter.getFirstAsync.mockRejectedValue(new Error('database is locked'));

  await expect(database.hasAnyMaterials()).rejects.toThrow('database is locked');
});

it('retries a native-wrapped SQLite lock on the same handle during regular scan work', async () => {
  await database.initDatabase();
  const handle = handles[0].adapter;
  handle.getFirstAsync.mockRejectedValueOnce(locked);
  await expect(database.hasAnyMaterials()).resolves.toBe(false);
  expect(handle.closeAsync).not.toHaveBeenCalled();
  expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
});

it('recovers both scoped and direct draft reads when a native handle closes, preserving the saved scan', async () => {
  const key = 'inbound_scan_records:account:warehouse:order';
  await database.setSystemConfigValue(key, 'saved package');
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ existingFixture: fixtures[0] }).adapter as unknown as SQLiteDatabase);
  for (const read of [
    () => database.getSystemConfigEntries([key]),
    () => database.listSystemConfigEntries('inbound_scan_records:'),
  ]) {
    const failed = handles.at(-1)!.adapter;
    failed.getAllAsync.mockRejectedValueOnce(new Error('database is closed'));
    await expect(read()).resolves.toEqual([[key, 'saved package']]);
    expect(failed.closeAsync).toHaveBeenCalledTimes(1);
  }
  expect(mockOpenDatabase).toHaveBeenCalledTimes(3);
});

const warehouse = { id: 'W1', name: '测试仓' };
const order = 'SO-RESUME';
const inboundPackageKey = JSON.stringify(['RULE-RECOVERY', [['sourceNo', 'PACK-RECOVERY']]]);
const checkTrace = (trace: string) =>
  database.checkMaterialExists(order, 'MODEL', 'LOT', undefined, trace, '1', warehouse.id);

it('shares a single readiness probe after idle time on a continuously active screen without probing every scan', async () => {
  let now = Date.now();
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
  const minute = 60_000;
  try {
    await database.initDatabase();
    const reads = handles[0].adapter.getFirstAsync;
    const probeCount = () => reads.mock.calls.filter(([sql]) => /SELECT 1 AS ok/i.test(sql)).length;
    await database.waitForDatabaseConnectionReady();
    const initialProbes = probeCount();
    for (let i = 0; i < 4; i += 1) {
      now += 14 * minute;
      await checkTrace(`ACTIVE-${i}`);
    }
    expect(probeCount()).toBe(initialProbes);

    now += 15 * minute + 1;
    const checking = deferred();
    const release = deferred();
    const originalRead = reads.getMockImplementation()!;
    reads.mockImplementationOnce(async (sql, params) => {
      checking.resolve();
      await release.promise;
      return originalRead(sql, params);
    });
    const resumed = Promise.all([
      database.waitForDatabaseConnectionReady(), checkTrace('IDLE-1'), checkTrace('IDLE-2'),
    ]);
    try {
      await checking.promise;
      expect(probeCount()).toBe(initialProbes + 1);
    } finally {
      release.resolve();
      await resumed;
    }
    now += minute;
    await checkTrace('AFTER-IDLE');
    expect(probeCount()).toBe(initialProbes + 1);
    now -= 2 * minute;
    await database.waitForDatabaseConnectionReady();
    expect(probeCount()).toBe(initialProbes + 2);
    expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
  } finally {
    clock.mockRestore();
  }
});

it('keeps the first scan waiting for one shared reconnect across successive days in the same process', async () => {
  await database.initDatabase();
  // A new native handle still opens the same warehouse database.
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ existingFixture: fixtures[0] }).adapter as unknown as SQLiteDatabase);
  const day = 24 * 60 * 60 * 1000;
  const started = Date.now();
  const clock = jest.spyOn(Date, 'now');
  try {
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      clock.mockReturnValue(started + cycle * day);
      const oldHandle = handles[cycle - 1].adapter;
      const closing = deferred();
      const releaseClose = deferred();
      oldHandle.getFirstAsync.mockRejectedValueOnce(new Error('database is closed'));
      oldHandle.closeAsync.mockImplementationOnce(async () => { closing.resolve(); await releaseClose.promise; });
      const trace = `TRACE-${cycle}`;
      const gate = database.ensureDatabaseConnectionReady('wake');
      await closing.promise;
      const pending = Promise.all([
        database.waitForDatabaseConnectionReady(), database.ensureDatabaseConnectionReady('overlapping wake'),
        checkTrace(trace), checkTrace(trace), database.initDatabase(),
      ]);
      const settled = pending.then(() => undefined, () => undefined);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(oldHandle.closeAsync).toHaveBeenCalledTimes(1);
        expect(mockOpenDatabase).toHaveBeenCalledTimes(cycle);
      } finally {
        releaseClose.resolve();
        await Promise.all([gate, settled]);
      }
      const [, , first, second] = await pending;
      expect([first.material, second.material]).toEqual([null, null]);
      expect(mockOpenDatabase).toHaveBeenCalledTimes(cycle + 1);
      const id = `EVENT-${cycle}`;
      await database.addMaterialWithOrder({
        id, model: 'MODEL', batch: 'LOT', traceNo: trace, raw_content: trace,
        quantity: 1, order_no: order, customer_name: '客户 A', operation_type: 'outbound',
        inventory_code: 'TEST-ITEM', scanned_at: new Date(Date.now()).toISOString(),
        warehouse_id: warehouse.id, warehouse_name: warehouse.name,
      }, undefined, warehouse);
      expect((await checkTrace(trace)).material?.id).toBe(id);
      const rows = await database.getMaterialsByOrder(order, warehouse.id);
      expect(rows.map(row => row.id).sort()).toEqual(
        Array.from({ length: cycle }, (_, i) => `EVENT-${i + 1}`));
    }
  } finally {
    clock.mockRestore();
  }
});

it('queues wake and connection recovery behind an in-flight query before closing its handle', async () => {
  await database.initDatabase();
  const oldReadStarted = deferred();
  const finishOldRead = deferred();
  // A scan now looks up every warehouse carrying this split trace.
  handles[0].adapter.getAllAsync.mockImplementationOnce(async () => {
    oldReadStarted.resolve();
    await finishOldRead.promise;
    throw new Error('database is closed');
  });
  const scan = checkTrace('LATE-READ');
  const settled = scan.then(() => undefined, () => undefined);
  let wake: Promise<void> | undefined;
  try {
    await oldReadStarted.promise;
    handles[0].adapter.getFirstAsync.mockRejectedValueOnce(new Error('database is not open'));
    wake = database.ensureDatabaseConnectionReady('wake with an older query still pending');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
    expect(handles[0].adapter.closeAsync).not.toHaveBeenCalled();
  } finally {
    finishOldRead.resolve();
    await Promise.all([settled, wake]);
  }
  await expect(scan).resolves.toMatchObject({ material: null });
  expect(mockOpenDatabase).toHaveBeenCalledTimes(2);
  expect(handles[1].adapter.closeAsync).not.toHaveBeenCalled();
});

it('clears a failed resume check so a later foreground check and scan can recover without restarting', async () => {
  await database.initDatabase();
  handles[0].adapter.getFirstAsync.mockRejectedValueOnce(new Error('database is closed'));
  mockOpenDatabase.mockRejectedValueOnce(new Error('cannot open backup volume'));
  await expect(database.ensureDatabaseConnectionReady('first wake')).rejects.toThrow('cannot open backup volume');
  await expect(database.ensureDatabaseConnectionReady('next wake')).resolves.toBeUndefined();
  await expect(checkTrace('AFTER-RECOVERY')).resolves.toMatchObject({ material: null });
  const healthyHandle = handles.at(-1)!;
  const initialQueries = healthyHandle.adapter.getFirstAsync.mock.calls.length;
  await database.waitForDatabaseConnectionReady();
  expect(healthyHandle.adapter.getFirstAsync).toHaveBeenCalledTimes(initialQueries);
});

it('closes and reports a permanent schema error without retrying it', async () => {
  const schemaError = new Error('no such column: unsupported_schema');
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ schemaError }).adapter as unknown as SQLiteDatabase);

  await expect(database.initDatabase()).rejects.toThrow(schemaError.message);

  expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
  expect(handles[0].adapter.closeAsync).toHaveBeenCalledTimes(1);
});

it('closes and reports an unsupported database version without retrying it', async () => {
  mockOpenDatabase.mockImplementation(async () =>
    createHandle({ version: 2 }).adapter as unknown as SQLiteDatabase);

  await expect(database.initDatabase()).rejects.toThrow('数据库版本高于当前应用');

  expect(mockOpenDatabase).toHaveBeenCalledTimes(1);
  expect(handles[0].adapter.closeAsync).toHaveBeenCalledTimes(1);
});
