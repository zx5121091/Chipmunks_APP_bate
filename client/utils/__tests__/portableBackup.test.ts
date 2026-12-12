import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/constants/config';
import { PORTABLE_SETTINGS_MARKER, getPortableSetting, setPortableSetting } from '../portableSettings';
import { readSnapshotNasPreference } from '../sqliteSnapshot';
import {
  inferOutboundOrderRuleFromSample, loadOutboundOrderRule, loadOutboundWarehouseOrderRules,
} from '../outboundOrderRule';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('expo', () => ({
  ...jest.requireActual('expo'),
  requireOptionalNativeModule: (name: string) => name === 'WarehouseDatabaseMaintenance' ? mockMaintenance : null,
}));
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async (name: string, _options: unknown, directory?: string) =>
  mockOpenDatabase(name, directory) }));
jest.mock('expo-file-system/legacy', () => {
  const disk = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { pathToFileURL, fileURLToPath } = jest.requireActual<typeof import('node:url')>('node:url');
  const { sep } = jest.requireActual<typeof import('node:path')>('node:path');
  return {
    get documentDirectory() { return pathToFileURL(mockDocumentRoot + sep).href; },
    EncodingType: { Base64: 'base64' },
    getInfoAsync: async (uri: string) => {
      const entry = disk.statSync(fileURLToPath(uri), { throwIfNoEntry: false });
      return entry ? { exists: true, isDirectory: entry.isDirectory(), size: entry.size } : { exists: false };
    },
    readDirectoryAsync: async (uri: string) => disk.readdirSync(fileURLToPath(uri)),
    writeAsStringAsync: async (uri: string, value: string) => disk.writeFileSync(fileURLToPath(uri), value),
    makeDirectoryAsync: async (uri: string, options: { intermediates: boolean }) =>
      disk.mkdirSync(fileURLToPath(uri), { recursive: options.intermediates }),
    readAsStringAsync: async (uri: string, options: { position: number; length: number }) =>
      disk.readFileSync(fileURLToPath(uri)).subarray(options.position, options.position + options.length).toString('base64'),
    moveAsync: async ({ from, to }: { from: string; to: string }) => disk.renameSync(fileURLToPath(from), fileURLToPath(to)),
    copyAsync: async ({ from, to }: { from: string; to: string }) => {
      await mockBeforeCopy?.(from, to);
      disk.copyFileSync(fileURLToPath(from), fileURLToPath(to));
    },
    deleteAsync: async (uri: string) => disk.rmSync(fileURLToPath(uri), { recursive: true, force: true }),
  };
});

const { DatabaseSync } = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite');
const connections = new Set<InstanceType<typeof DatabaseSync>>();
let mockBeforeCopy: ((from: string, to: string) => Promise<void>) | undefined;
let mockBusyCheckpoint: (() => Promise<void>) | undefined;
let mockFailBegin = false;
const mockMaintenance = { acquireAsync: jest.fn(async () => true), releaseAsync: jest.fn(async () => undefined) };
const mockOpenDatabase = (name: string, directory = path.join(mockDocumentRoot, 'SQLite')) => {
  const connection = new DatabaseSync(path.join(directory, name));
  connections.add(connection);
  const adapter = {
    execAsync: async (sql: string) => {
      if (mockFailBegin && sql === 'BEGIN IMMEDIATE TRANSACTION') throw new Error('SQLITE_BUSY during draft rollback');
      connection.exec(sql);
    },
    getAllAsync: async (sql: string, params: string[] = []) => connection.prepare(sql).all(...params),
    getFirstAsync: async (sql: string, params: string[] = []) => {
      if (mockBusyCheckpoint && sql === 'PRAGMA wal_checkpoint(TRUNCATE)') {
        await mockBusyCheckpoint();
        return { busy: 1, log: 2, checkpointed: 1 };
      }
      return connection.prepare(sql).get(...params) ?? null;
    },
    runAsync: async (sql: string, params: string[] = []) => connection.prepare(sql).run(...params),
    closeAsync: async () => { connection.close(); connections.delete(connection); },
    withExclusiveTransactionAsync: async (task: (transaction: unknown) => Promise<void>) => {
      connection.exec('BEGIN IMMEDIATE');
      try { await task(adapter); connection.exec('COMMIT'); }
      catch (error) { connection.exec('ROLLBACK'); throw error; }
    },
  };
  return adapter;
};

const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-portable-backup-'));
let mockDocumentRoot = path.join(fixture, 'original');
const rule = inferOutboundOrderRuleFromSample('MY-2026-12-04-001');
const sync = { ip: '192.0.2.5', port: '8080', pairingKey: 'test-pairing-key' };
const restoreAsset = (uri: string) => ({ uri, name: path.basename(fileURLToPath(uri)) });

afterAll(() => {
  for (const connection of connections) connection.close();
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
  fs.rmSync(fixture, { recursive: true, force: true });
});

it('migrates an existing device and restores its settings and saved work from one real SQLite snapshot', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  fs.mkdirSync(path.join(mockDocumentRoot, 'SQLite'), { recursive: true });
  const savedEntries: [string, string][] = [
    [STORAGE_KEYS.SOUND_ENABLED, 'false'],
    [STORAGE_KEYS.SYNC_CONFIG, JSON.stringify(sync)],
    [STORAGE_KEYS.UPDATE_SERVER_URL, 'https://fixture:fixture-key@backup.example.invalid/release'],
    [STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify(rule)],
    ['inbound_scan_records:account:W', '[{"id":"draft"}]'],
    ['relabel_job_v1:job', '{"id":"job"}'],
  ];
  await AsyncStorage.multiSet(savedEntries);
  const database = require('../database') as typeof import('../database');
  const { workDraftStorage } = require('../workDraftIsolation') as typeof import('../workDraftIsolation');
  await database.initDatabase();
  const warehouseId = await database.addWarehouse({ name: '原设备仓库', is_default: true });
  const warehouseRules = JSON.stringify({ [warehouseId]: rule });
  await setPortableSetting(STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES, warehouseRules);
  savedEntries.push([STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES, warehouseRules]);
  expect(await loadOutboundOrderRule()).toMatchObject({ prefix: 'MY' });
  expect(await database.getSystemConfigEntries(savedEntries.map(([key]) => key))).toEqual(savedEntries);
  expect(await workDraftStorage.getItem('inbound_scan_records:account:W')).toBe('[{"id":"draft"}]');
  expect(await database.hasPortableSettings()).toBe(true);
  const backup = await database.exportDatabaseFile();
  expect(backup).toMatchObject({ success: true, filePath: expect.any(String) });
  expect(await readSnapshotNasPreference(backup.filePath!)).toBe(savedEntries[2][1]);

  await AsyncStorage.clear();
  mockDocumentRoot = path.join(fixture, 'new-device');
  fs.mkdirSync(path.join(mockDocumentRoot, 'SQLite'), { recursive: true });
  await database.reinitializeDatabase();
  expect(await getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).toBeNull();
  expect(await database.hasPortableSettings()).toBe(false);
  expect(await database.importDatabaseFile(restoreAsset(backup.filePath!))).toMatchObject({
    success: true, needRestart: true, missingPortableSettings: false,
  });
  expect(await database.getDefaultWarehouse()).toMatchObject({ id: warehouseId });
  expect((await loadOutboundWarehouseOrderRules())[warehouseId]).toMatchObject({ prefix: 'MY' });
  expect(await database.getSystemConfigEntries(savedEntries.map(([key]) => key))).toEqual(savedEntries);
  expect((await database.exportBackupData()).syncConfig).toEqual(sync);

  const legacyFile = path.join(fixture, 'old.db');
  fs.copyFileSync(fileURLToPath(backup.filePath!), legacyFile);
  const legacy = new DatabaseSync(legacyFile);
  try {
    legacy.exec('DELETE FROM [系统配置] WHERE key GLOB \'@*\' OR key GLOB \'inbound_*\' OR key GLOB \'relabel_*\'');
    legacy.prepare('DELETE FROM [系统配置] WHERE key = ?').run(PORTABLE_SETTINGS_MARKER);
  } finally { legacy.close(); }
  await expect(readSnapshotNasPreference(pathToFileURL(legacyFile).href)).rejects.toThrow('备份文件缺少设备设置版本');
  await setPortableSetting(STORAGE_KEYS.SOUND_ENABLED, 'true');
  expect(await database.importDatabaseFile(restoreAsset(pathToFileURL(legacyFile).href))).toMatchObject({
    success: true, missingPortableSettings: true,
  });
  expect(await getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).toBe('true');
  expect(await getPortableSetting(STORAGE_KEYS.SYNC_CONFIG)).toBe(JSON.stringify(sync));
  expect(await database.getSystemConfigValue('inbound_scan_records:account:W')).toBeNull();

  // Pause when the previous connection is already closed, but before replacing its file.
  let reached!: () => void;
  let resume!: () => void;
  const copyStarted = new Promise<void>(resolve => { reached = resolve; });
  const continueCopy = new Promise<void>(resolve => { resume = resolve; });
  mockBeforeCopy = async (_from, to) => {
    if (!to.endsWith('.db.backup')) return;
    expect(connections.size).toBe(0);
    expect(mockMaintenance.acquireAsync).toHaveBeenCalledTimes(3);
    expect(mockMaintenance.releaseAsync).toHaveBeenCalledTimes(2);
    reached();
    await continueCopy;
  };
  const restoring = database.importDatabaseFile(restoreAsset(backup.filePath!));
  await copyStarted;
  const wake = database.ensureDatabaseConnectionReady('wake during replacement');
  const read = getPortableSetting(STORAGE_KEYS.SOUND_ENABLED);
  const oldWrite = setPortableSetting(STORAGE_KEYS.SOUND_ENABLED, 'stale save');
  const oldWriteResult = expect(oldWrite).rejects.toThrow('数据库已恢复');
  const oldScan = database.addMaterial({
    id: 'old-scan-during-restore', order_no: 'OLD-SCAN', customer_name: 'Test', model: 'TEST', batch: '', quantity: 1,
    productionDate: '', traceNo: 'OLD-SCAN-TRACE', raw_content: 'stale scan',
  });
  const oldScanResult = expect(oldScan).rejects.toThrow('数据库已恢复');
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(connections.size).toBe(0);
  } finally {
    mockBeforeCopy = undefined;
    resume();
  }
  await expect(restoring).resolves.toMatchObject({ success: true });
  await expect(wake).resolves.toBeUndefined();
  await expect(read).resolves.toBe('false');
  await oldWriteResult;
  await oldScanResult;
  await expect(database.getMaterialById('old-scan-during-restore')).resolves.toBeNull();
  expect(mockMaintenance.releaseAsync).toHaveBeenCalledTimes(3);

  mockMaintenance.acquireAsync.mockResolvedValueOnce(false);
  await expect(database.importDatabaseFile(restoreAsset(backup.filePath!))).resolves.toMatchObject({
    success: false, message: expect.stringContaining('后台数据库备份'),
  });
  expect(mockMaintenance.releaseAsync).toHaveBeenCalledTimes(3);
  await expect(getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).resolves.toBe('false');

  const invalidPath = path.join(fixture, 'unexpected-schema.db');
  const invalid = new DatabaseSync(invalidPath);
  try { invalid.exec('CREATE TABLE unrelated_test(value)'); } finally { invalid.close(); }
  await expect(database.importDatabaseFile(restoreAsset(pathToFileURL(invalidPath).href))).resolves.toMatchObject({
    success: false, message: expect.stringContaining('已回滚到原数据库'),
  });
  expect(mockMaintenance.releaseAsync).toHaveBeenCalledTimes(4);
  await expect(getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).resolves.toBe('false');
  await expect(database.getSystemConfigValue('inbound_scan_records:account:W')).resolves.toBe('[{"id":"draft"}]');

  // An interrupted previous restore must not touch either file if the native worker owns the lease.
  const { DATABASE_RESTORE_JOURNAL_KEY } = require('../databaseRestoreJournal') as typeof import('../databaseRestoreJournal');
  const live = path.join(mockDocumentRoot, 'SQLite', 'palm_warehouse_v2.db');
  const rollback = `${live}.backup`;
  await database.checkpointDatabaseToDisk();
  fs.copyFileSync(live, rollback);
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, JSON.stringify({
    version: 1, phase: 'pending', startedAtMs: Date.now(), hadOriginal: true,
    databasePath: pathToFileURL(live).href, backupPath: pathToFileURL(rollback).href,
  }));
  mockMaintenance.acquireAsync.mockResolvedValueOnce(false);
  await expect(database.reinitializeDatabase()).rejects.toThrow('后台数据库备份');
  expect(fs.existsSync(live)).toBe(true);
  expect(fs.existsSync(rollback)).toBe(true);
  expect(connections.size).toBe(0);
  await expect(database.initDatabase()).resolves.toBeUndefined();
  expect(fs.existsSync(rollback)).toBe(false);
  await expect(AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY)).resolves.toBeNull();
  await expect(getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).resolves.toBe('false');
});

it('preserves a legacy orphan, then repairs a blocked startup from a validated picker backup', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockDocumentRoot = path.join(fixture, 'startup-repair');
  const directory = path.join(mockDocumentRoot, 'SQLite');
  fs.mkdirSync(directory, { recursive: true });
  await AsyncStorage.clear();
  const database = require('../database') as typeof import('../database');
  await database.reinitializeDatabase();
  await setPortableSetting(STORAGE_KEYS.SOUND_ENABLED, 'false');
  const { DATABASE_RESTORE_JOURNAL_KEY } = require('../databaseRestoreJournal') as typeof import('../databaseRestoreJournal');
  const live = path.join(directory, 'palm_warehouse_v2.db');
  const rollback = `${live}.backup`;
  const exported = await database.exportDatabaseFile();
  expect(exported.success).toBe(true);
  fs.writeFileSync(rollback, 'legacy-orphan');
  await expect(database.reinitializeDatabase()).resolves.toBeUndefined();
  const orphan = fs.readdirSync(directory).find(name => name.startsWith('palm_warehouse_v2.db.backup.preserved-'));
  expect(orphan).toBeDefined();
  expect(fs.readFileSync(path.join(directory, orphan!), 'utf8')).toBe('legacy-orphan');
  expect(fs.existsSync(rollback)).toBe(false);

  await database.checkpointDatabaseToDisk();
  const originalBytes = fs.readFileSync(live);
  fs.writeFileSync(rollback, 'x');
  const interrupted = JSON.stringify({
    version: 1, phase: 'pending', startedAtMs: Date.now(), hadOriginal: true,
    databasePath: pathToFileURL(live).href, backupPath: pathToFileURL(rollback).href,
  });
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, interrupted);
  await expect(database.reinitializeDatabase()).rejects.toThrow('不是完整的 SQLite 文件');
  expect(fs.readFileSync(live)).toEqual(originalBytes);
  expect(fs.readFileSync(rollback, 'utf8')).toBe('x');
  expect(connections.size).toBe(0);
  fs.writeFileSync(live, 'unreadable-original');
  fs.writeFileSync(`${live}-wal`, 'old-wal');

  await expect(database.importDatabaseFile(restoreAsset(exported.filePath!), { recoverAtStartup: true })).resolves.toMatchObject({
    success: true, needRestart: false, missingPortableSettings: false,
  });
  const preserved = fs.readdirSync(directory).find(name => name.startsWith('.restore-preserved-'));
  expect(preserved).toBeDefined();
  const readPreserved = (file: string) => fs.readFileSync(path.join(directory, preserved!, file), 'utf8');
  expect(readPreserved(path.basename(live))).toBe('unreadable-original');
  expect(readPreserved(`${path.basename(live)}-wal`)).toBe('old-wal');
  expect(readPreserved(path.basename(rollback))).toBe('x');
  expect(readPreserved('restore-journal.json')).toBe(interrupted);
  await expect(AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY)).resolves.toBeNull();
  await expect(getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).resolves.toBe('false');
});

it.each([false, true])('restores an unmarked startup backup without importing obsolete device data (interrupted=%s)', async interrupted => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockDocumentRoot = path.join(fixture, `repair-legacy-${interrupted}`);
  fs.mkdirSync(path.join(mockDocumentRoot, 'SQLite'), { recursive: true });
  const database = require('../database') as typeof import('../database');
  const { listIsolatedWorkDrafts } = require('../workDraftIsolation') as typeof import('../workDraftIsolation');
  const { DATABASE_RESTORE_JOURNAL_KEY } = require('../databaseRestoreJournal') as typeof import('../databaseRestoreJournal');
  await AsyncStorage.clear();
  await database.reinitializeDatabase();
  await setPortableSetting(STORAGE_KEYS.SOUND_ENABLED, 'false');
  const backup = await database.exportDatabaseFile();
  expect(backup.success).toBe(true);
  const legacy = new DatabaseSync(fileURLToPath(backup.filePath!));
  try { legacy.prepare('DELETE FROM [系统配置] WHERE key = ?').run(PORTABLE_SETTINGS_MARKER); }
  finally { legacy.close(); }

  const oldEntries: [string, string][] = [
    [STORAGE_KEYS.OUTBOUND_WORK_DRAFT, 'closed order'],
    [STORAGE_KEYS.UPDATE_SERVER_URL, 'https://old.example.invalid'],
    [STORAGE_KEYS.SYNC_CONFIG, JSON.stringify(sync)],
    ['relabel_job_v1:old', 'old relabel job'],
  ];
  await AsyncStorage.multiSet([...oldEntries, [DATABASE_RESTORE_JOURNAL_KEY, '{invalid']]);
  await expect(database.reinitializeDatabase()).rejects.toThrow('恢复保护记录损坏');
  if (interrupted) {
    mockBeforeCopy = async (_from, to) => {
      if (to.endsWith('.restore-replacement')) throw new Error('interrupted replacement');
    };
  }
  try {
    const result = await database.importDatabaseFile(restoreAsset(backup.filePath!), { recoverAtStartup: true });
    if (interrupted) {
      expect(result).toMatchObject({ success: false, message: 'interrupted replacement' });
      mockBeforeCopy = undefined;
      await database.initDatabase();
    } else {
      expect(result).toMatchObject({ success: true, missingPortableSettings: true });
    }
  } finally { mockBeforeCopy = undefined; }
  await database.reinitializeDatabase();
  expect(await database.getSystemConfigValue(PORTABLE_SETTINGS_MARKER)).toBe('1');
  expect(await getPortableSetting(STORAGE_KEYS.SOUND_ENABLED)).toBe('false');
  expect(await database.getSystemConfigEntries(oldEntries.map(([key]) => key)))
    .toEqual(oldEntries.map(([key]) => [key, null]));
  expect(await listIsolatedWorkDrafts()).toEqual([expect.objectContaining({ entries: [oldEntries[0]] })]);
  expect(await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY)).toBeNull();
});

it('blocks saves after checkpoint and draft rollback both fail, then replays only the original job on cold start', async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  mockDocumentRoot = path.join(fixture, 'rollback-busy');
  fs.mkdirSync(path.join(mockDocumentRoot, 'SQLite'), { recursive: true });
  await AsyncStorage.clear();
  const database = require('../database') as typeof import('../database');
  const { workDraftStorage } = require('../workDraftIsolation') as typeof import('../workDraftIsolation');
  await database.reinitializeDatabase();
  const key = STORAGE_KEYS.OUTBOUND_WORK_DRAFT;
  const cleared = 'inbound_pending_data:account:W:II';
  await workDraftStorage.multiSet([[key, 'before'], [cleared, 'before']]);
  const backup = await database.exportDatabaseFile();
  expect(backup.success).toBe(true);
  let attempts = 0;
  mockBusyCheckpoint = async () => {
    if (++attempts === 1) {
      await workDraftStorage.setItem(key, 'last confirmed');
      await workDraftStorage.removeItem(cleared);
    }
    if (attempts === 5) mockFailBegin = true;
  };
  try {
    await expect(database.importDatabaseFile(restoreAsset(backup.filePath!))).resolves.toMatchObject({
      success: false, needRestart: true, message: expect.stringContaining('重启'),
    });
    expect(attempts).toBe(5);
    await expect(workDraftStorage.setItem(key, 'unconfirmed')).rejects.toThrow('重启');
    await expect(workDraftStorage.removeItem(key)).rejects.toThrow('重启');
    await expect(database.setSystemConfigValue(key, 'not allowed')).rejects.toThrow('重启');
  } finally {
    mockFailBegin = false;
    mockBusyCheckpoint = undefined;
  }
  // Simulate process death while preserving the same on-disk database and AsyncStorage journal.
  for (const connection of connections) connection.close();
  connections.clear();
  const persisted = await AsyncStorage.multiGet(await AsyncStorage.getAllKeys());
  await jest.isolateModulesAsync(async () => {
    const native = require('react-native') as typeof import('react-native');
    Object.defineProperty(native.Platform, 'OS', { configurable: true, value: 'android' });
    const storage = require('@react-native-async-storage/async-storage') as typeof AsyncStorage;
    await storage.multiSet(persisted.filter((row): row is [string, string] => row[1] !== null));
    const cold = require('../database') as typeof import('../database');
    const drafts = require('../workDraftIsolation') as typeof import('../workDraftIsolation');
    await cold.initDatabase();
    expect(await cold.getSystemConfigValue(key)).toBe('last confirmed');
    expect(await cold.getSystemConfigValue(cleared)).toBeNull();
    expect(await storage.getItem('@database_restore_work_copy_pending_v1')).toBeNull();
    expect(await drafts.listIsolatedWorkDrafts()).toEqual([]);
    await drafts.workDraftStorage.setItem(key, 'next order');
    await cold.reinitializeDatabase();
    expect(await cold.getSystemConfigValue(key)).toBe('next order');
  });
});
