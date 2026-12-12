import AsyncStorage from '@react-native-async-storage/async-storage';
import { lockForOtaApply } from '../otaSafety';
import { changePortableEntries, getPortableEntries } from '../portableSettings';
import {
  beginWorkDraftIsolation, completeWorkDraftIsolation, isWorkDraftStorageKey,
  listIsolatedWorkDrafts, recoverInterruptedWorkDraftIsolation,
  restoreIsolatedWorkDraft, rollbackWorkDraftIsolation,
  workDraftStorage,
} from '../workDraftIsolation';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const mockActiveEntries = new Map<string, string>();
jest.mock('../portableSettings', () => ({
  getPortableEntries: jest.fn(async (keys: string[]) =>
    keys.map(key => [key, mockActiveEntries.get(key) ?? null])),
  listPortableEntries: jest.fn(async (prefix: string) =>
    [...mockActiveEntries].filter(([key]) => key.startsWith(prefix))),
  changePortableEntries: jest.fn(async (entries: [string, string | null][]) => {
    for (const [key, value] of entries) {
      if (value === null) mockActiveEntries.delete(key);
      else mockActiveEntries.set(key, value);
    }
  }),
}));

beforeEach(async () => {
  jest.restoreAllMocks();
  mockActiveEntries.clear();
  await AsyncStorage.clear();
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

it('keeps OTA reload and pending inventory draft writes mutually exclusive', async () => {
  const key = 'inventory_check_records_by_erp_account_v1';
  const gate = deferred<void>();
  jest.mocked(changePortableEntries).mockImplementationOnce(() => gate.promise);
  const write = workDraftStorage.setItem(key, 'last pack');
  expect(() => lockForOtaApply()).toThrow('正在保存');
  gate.resolve();
  await write;
  const unlock = lockForOtaApply();
  try {
    await expect(workDraftStorage.removeItem(key)).rejects.toThrow('正在应用更新');
  } finally { unlock(); }
});

it('does not serialize ordinary order writes behind a blocked ERP cache read', async () => {
  const cache = deferred<string | null>();
  jest.mocked(getPortableEntries).mockImplementationOnce(async () => [['@outbound_erp_voucher_cache', await cache.promise]]);
  const read = workDraftStorage.getItem('@outbound_erp_voucher_cache');
  let written = false;
  const write = workDraftStorage.multiSet([['@outbound_order_no', 'NEW'], ['@outbound_work_draft', 'NEW-DRAFT']])
    .then(() => { written = true; });
  try {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    expect(written).toBe(true);
    expect(mockActiveEntries.get('@outbound_order_no')).toBe('NEW');
  } finally {
    cache.resolve(null);
    await Promise.all([read, write]);
  }
});

it('drains pre-barrier writes before archiving and redirects writes started after the restore barrier', async () => {
  const gate = deferred<void>();
  jest.mocked(changePortableEntries).mockImplementationOnce(async ([[key, value]]) => {
    await gate.promise;
    if (value !== null) mockActiveEntries.set(key, value);
  });
  const write = workDraftStorage.setItem('@outbound_work_draft', 'before-barrier');
  let captured = false;
  const isolation = beginWorkDraftIsolation('old.db').then(id => { captured = true; return id; });
  const lateWrite = workDraftStorage.setItem('@outbound_order_no', 'after-barrier');
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  expect(captured).toBe(false);
  gate.resolve();
  await write;
  const id = await isolation;
  await lateWrite;
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  expect(mockActiveEntries.get('@outbound_work_draft')).toBeUndefined();
  expect(mockActiveEntries.get('@outbound_order_no')).toBeUndefined();
  const [archive] = await listIsolatedWorkDrafts();
  expect(archive.entries).toEqual([['@outbound_work_draft', 'before-barrier']]);
  expect(archive.lateEntries).toEqual([['@outbound_order_no', 'after-barrier']]);
  await rollbackWorkDraftIsolation(id);
});

it('isolates current and legacy scoped jobs while preserving configuration', async () => {
  for (const [key, value] of [
    ['@outbound_work_draft', '{"orderNo":"A"}'], ['@outbound_order_no', 'A'],
    ['inbound_scan_records:account:warehouse:II', '[{"id":"IN"}]'],
    ['inventory_check_records_by_erp_account_v1', '{"A":[{"id":"C"}]}'],
    ['@outbound_scan_queue_v1', '[{"id":"Q"}]'],
  ]) mockActiveEntries.set(key, value);
  await AsyncStorage.setItem('@sync_config', '{"ip":"test"}');
  const id = await beginWorkDraftIsolation('old.db');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  expect(mockActiveEntries.get('@outbound_work_draft')).toBeUndefined();
  expect(await AsyncStorage.getItem('@sync_config')).toBe('{"ip":"test"}');
  const [archive] = await listIsolatedWorkDrafts();
  expect(archive.entries).toHaveLength(5);
  await restoreIsolatedWorkDraft(id);
  expect(mockActiveEntries.get('@outbound_order_no')).toBe('A');
  expect(await listIsolatedWorkDrafts()).toEqual([]);
});

it('does not remove active jobs if saving their recovery copy fails', async () => {
  mockActiveEntries.set('@outbound_work_draft', 'original');
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
  await expect(beginWorkDraftIsolation('old.db')).rejects.toThrow('disk full');
  expect(mockActiveEntries.get('@outbound_work_draft')).toBe('original');
});

it('preserves late writes before completing a database restore', async () => {
  mockActiveEntries.set('@outbound_work_draft', 'original');
  const id = await beginWorkDraftIsolation('old.db');
  await workDraftStorage.setItem('@outbound_work_draft', 'last pending save');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  const [archive] = await listIsolatedWorkDrafts();
  expect(archive.entries[0][1]).toBe('original');
  expect(archive.lateEntries[0][1]).toBe('last pending save');
  expect(mockActiveEntries.get('@outbound_work_draft')).toBeUndefined();
  await restoreIsolatedWorkDraft(id);
  expect(mockActiveEntries.get('@outbound_work_draft')).toBe('last pending save');
});

it('restores original jobs when the database replacement is rolled back', async () => {
  mockActiveEntries.set('inbound_pending_data:account:W:II', 'original');
  const id = await beginWorkDraftIsolation('bad.db');
  await rollbackWorkDraftIsolation(id);
  expect(mockActiveEntries.get('inbound_pending_data:account:W:II')).toBe('original');
  expect(await listIsolatedWorkDrafts()).toEqual([]);
});

it('replays clears in order when rolling back, without erasing a later replacement', async () => {
  const removed = '@outbound_work_draft';
  const replaced = 'inbound_pending_data:account:W:II';
  mockActiveEntries.set(removed, 'before');
  mockActiveEntries.set(replaced, 'before');
  const id = await beginWorkDraftIsolation('bad.db');
  await workDraftStorage.setItem(removed, 'late');
  await workDraftStorage.multiRemove([removed, replaced]);
  expect(await workDraftStorage.getItem(removed)).toBeNull();
  expect(await workDraftStorage.getAllKeys()).not.toContain(removed);
  await workDraftStorage.setItem(replaced, 'replacement');
  await rollbackWorkDraftIsolation(id);
  expect(mockActiveEntries.has(removed)).toBe(false);
  expect(mockActiveEntries.get(replaced)).toBe('replacement');
  expect(await listIsolatedWorkDrafts()).toEqual([]);
});

it('keeps late draft writes recoverable until the database rollback is durably committed', async () => {
  const key = '@outbound_work_draft';
  mockActiveEntries.set(key, 'before');
  const id = await beginWorkDraftIsolation('interrupted.db');
  await workDraftStorage.setItem(key, 'late');
  const commitDb = jest.fn(async () => { throw new Error('database journal could not commit'); });
  await expect(rollbackWorkDraftIsolation(id, undefined, commitDb)).rejects.toThrow('could not commit');
  expect(mockActiveEntries.get(key)).toBe('late');
  await expect(workDraftStorage.setItem(key, 'not persisted')).rejects.toThrow('重启');
  await expect(workDraftStorage.removeItem(key)).rejects.toThrow('重启');

  // Startup can still replace the rolled-back SQLite file with its pre-merge copy.
  mockActiveEntries.set(key, 'before');
  await recoverInterruptedWorkDraftIsolation();
  const [archive] = await listIsolatedWorkDrafts();
  expect(archive).toMatchObject({ id, lateEntries: [[key, 'late']] });
});

it('refuses to overwrite another active job and retains the archived copy', async () => {
  mockActiveEntries.set('@outbound_work_draft', 'A');
  const id = await beginWorkDraftIsolation('old.db');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  mockActiveEntries.set('@outbound_work_draft', 'B');
  await expect(restoreIsolatedWorkDraft(id)).rejects.toThrow('已有其他未完成作业');
  expect(mockActiveEntries.get('@outbound_work_draft')).toBe('B');
  expect(await listIsolatedWorkDrafts()).toHaveLength(1);
  await rollbackWorkDraftIsolation(id);
});

it('recovers a persisted journal before reopening the restored database', async () => {
  const id = 'interrupted';
  await AsyncStorage.multiSet([
    ['@database_restore_work_copy_pending_v1', id],
    [`@database_restore_work_copy_v1:${id}`, JSON.stringify({ id, createdAt: '2026-10-15',
      databaseFileName: 'old.db', state: 'isolated', entries: [['@outbound_order_no', 'A']], lateEntries: [] })],
    ['@outbound_work_draft', 'late A'],
  ]);
  await recoverInterruptedWorkDraftIsolation();
  expect(await AsyncStorage.getItem('@outbound_work_draft')).toBeNull();
  expect(await AsyncStorage.getItem('@database_restore_work_copy_pending_v1')).toBeNull();
  expect((await listIsolatedWorkDrafts())[0].lateEntries).toEqual([['@outbound_work_draft', 'late A']]);
});

it('does not hold database initialization behind an ordinary draft write', async () => {
  const gate = deferred<void>();
  jest.mocked(changePortableEntries).mockImplementationOnce(async entries => {
    await gate.promise;
    for (const [key, value] of entries) {
      if (value === null) mockActiveEntries.delete(key);
      else mockActiveEntries.set(key, value);
    }
  });

  const write = workDraftStorage.setItem('inventory_check_records_by_erp_account_v1', 'pending scan');
  let recoveryFinished = false;
  const recovery = recoverInterruptedWorkDraftIsolation().then(() => { recoveryFinished = true; });

  try {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    expect(recoveryFinished).toBe(true);
  } finally {
    gate.resolve();
    await Promise.all([write, recovery]);
  }
});

it('clears a SQLite restore marker without draining unrelated active writes', async () => {
  const id = 'sqlite-active-write';
  await AsyncStorage.multiSet([
    ['@database_restore_work_copy_pending_v1', id],
    [`@database_restore_work_copy_v1:${id}`, JSON.stringify({ id, createdAt: '2026-12-10',
      databaseFileName: 'snapshot.db', state: 'isolated', storage: 'sqlite',
      entries: [['@outbound_order_no', 'old order']], lateEntries: [] })],
  ]);
  const gate = deferred<void>();
  jest.mocked(changePortableEntries).mockImplementationOnce(async entries => {
    await gate.promise;
    for (const [key, value] of entries) {
      if (value === null) mockActiveEntries.delete(key);
      else mockActiveEntries.set(key, value);
    }
  });

  const write = workDraftStorage.setItem('@outbound_order_no', 'current order');
  let recoveryFinished = false;
  const recovery = recoverInterruptedWorkDraftIsolation().then(() => { recoveryFinished = true; });

  try {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
    expect(recoveryFinished).toBe(true);
    expect(await AsyncStorage.getItem('@database_restore_work_copy_pending_v1')).toBeNull();
    expect(mockActiveEntries.get('@outbound_order_no')).toBeUndefined();
  } finally {
    gate.resolve();
    await Promise.all([write, recovery]);
  }
  expect(mockActiveEntries.get('@outbound_order_no')).toBe('current order');
});

it('stops recovery on a corrupt archive without clearing active work', async () => {
  await AsyncStorage.multiSet([['@database_restore_work_copy_pending_v1', 'bad'],
    ['@database_restore_work_copy_v1:bad', '{broken'], ['@outbound_order_no', 'A']]);
  await expect(recoverInterruptedWorkDraftIsolation()).rejects.toThrow();
  expect(await AsyncStorage.getItem('@outbound_order_no')).toBe('A');
});

it('only recognizes exact known draft names and their scoped forms', () => {
  expect(isWorkDraftStorageKey('inbound_scan_records:account:W:II')).toBe(true);
  expect(isWorkDraftStorageKey('inbound_scan_records_other')).toBe(false);
  expect(isWorkDraftStorageKey('@sync_config')).toBe(false);
  expect(isWorkDraftStorageKey('@database_restore_work_copy_v1:1')).toBe(false);
});

it('does not isolate restored work again if a rollback journal cleanup was interrupted', async () => {
  const id = 'rollback-complete';
  await AsyncStorage.multiSet([
    ['@database_restore_work_copy_pending_v1', id],
    [`@database_restore_work_copy_v1:${id}`, JSON.stringify({ id, createdAt: '2026-10-15',
      databaseFileName: 'bad.db', state: 'rolled-back', entries: [['@outbound_order_no', 'A']], lateEntries: [] })],
    ['@outbound_order_no', 'A'],
  ]);
  await recoverInterruptedWorkDraftIsolation();
  expect(await AsyncStorage.getItem('@outbound_order_no')).toBe('A');
  expect(await AsyncStorage.getItem('@database_restore_work_copy_pending_v1')).toBeNull();
});

it('routes page saves during and after isolation into the copy until process restart', async () => {
  mockActiveEntries.set('@outbound_work_draft', 'A');
  const id = await beginWorkDraftIsolation('old.db');
  await workDraftStorage.setItem('@outbound_work_draft', 'A-late');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  await workDraftStorage.multiSet([['@outbound_work_draft', 'A-later'], ['@sync_config', 'unchanged-config']]);
  await workDraftStorage.removeItem('@outbound_work_draft');
  expect(mockActiveEntries.get('@outbound_work_draft')).toBeUndefined();
  expect(await AsyncStorage.getItem('@sync_config')).toBe('unchanged-config');
  const [archive] = await listIsolatedWorkDrafts();
  expect(archive.lateEntries).toEqual([['@outbound_work_draft', 'A-late'], ['@outbound_work_draft', 'A-later']]);
  await restoreIsolatedWorkDraft(id);
  expect(mockActiveEntries.get('@outbound_work_draft')).toBe('A-later');
});

it('does not let an unrelated ERP cache prevent or contaminate a manual recovery', async () => {
  for (const [key, value] of [['@outbound_order_no', 'A'], ['@outbound_erp_voucher_cache', 'old-cache']]) mockActiveEntries.set(key, value);
  const id = await beginWorkDraftIsolation('old.db');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  mockActiveEntries.set('@outbound_erp_voucher_cache', 'new-cache');
  await restoreIsolatedWorkDraft(id);
  expect(mockActiveEntries.get('@outbound_order_no')).toBe('A');
  expect(mockActiveEntries.get('@outbound_erp_voucher_cache')).toBe('new-cache');
});

it('retains the recovery copy and rolls back restored values when saving the archive state fails', async () => {
  mockActiveEntries.set('@outbound_work_draft', 'A');
  const id = await beginWorkDraftIsolation('old.db');
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full after restoring active rows'));
  await expect(restoreIsolatedWorkDraft(id)).rejects.toThrow('disk full');
  expect(mockActiveEntries.get('@outbound_work_draft')).toBeUndefined();
  expect(await listIsolatedWorkDrafts()).toHaveLength(1);
  await rollbackWorkDraftIsolation(id);
});

it('late read-modify-write preserves other inventory accounts in the isolated shadow', async () => {
  const key = 'inventory_check_records_by_erp_account_v1';
  mockActiveEntries.set(key, JSON.stringify({ A: ['A-1'], B: ['B-1'] }));
  const id = await beginWorkDraftIsolation('old.db');
  const store = JSON.parse((await workDraftStorage.getItem(key)) || '{}') as Record<string, string[]>;
  store.A.push('A-2');
  await workDraftStorage.setItem(key, JSON.stringify(store));
  mockActiveEntries.clear();
  await completeWorkDraftIsolation(id);
  await restoreIsolatedWorkDraft(id);
  expect(JSON.parse((mockActiveEntries.get(key))!)).toEqual({ A: ['A-1', 'A-2'], B: ['B-1'] });
});

it('leaves incoming SQLite jobs intact when startup closes an interrupted restore archive', async () => {
  const id = 'sqlite-interrupted';
  mockActiveEntries.set('@outbound_work_draft', 'incoming new device draft');
  await AsyncStorage.multiSet([
    ['@database_restore_work_copy_pending_v1', id],
    [`@database_restore_work_copy_v1:${id}`, JSON.stringify({ id, createdAt: '2026-12-04',
      databaseFileName: 'snapshot.db', state: 'isolated', storage: 'sqlite',
      entries: [['@outbound_work_draft', 'old device draft']], lateEntries: [] })],
  ]);
  await recoverInterruptedWorkDraftIsolation();
  expect(mockActiveEntries.get('@outbound_work_draft')).toBe('incoming new device draft');
  expect(await AsyncStorage.getItem('@database_restore_work_copy_pending_v1')).toBeNull();
  expect((await listIsolatedWorkDrafts())[0].entries).toEqual([['@outbound_work_draft', 'old device draft']]);
});

it('saves warehouse choice with a draft in one SQLite write and isolates late warehouse changes', async () => {
  const order = '@outbound_work_draft';
  const warehouse = '@global_current_warehouse';
  const original: [string, string][] = [[order, 'local order'], [warehouse, 'local warehouse']];
  await workDraftStorage.multiSet(original);
  expect(changePortableEntries).toHaveBeenLastCalledWith(original);
  const id = await beginWorkDraftIsolation('snapshot.db');
  await workDraftStorage.multiSet([[order, 'late local order'], [warehouse, 'late local warehouse']]);
  mockActiveEntries.set(order, 'incoming order');
  mockActiveEntries.set(warehouse, 'incoming warehouse');
  await completeWorkDraftIsolation(id);
  await workDraftStorage.multiSet([[order, 'later local order'], [warehouse, 'later local warehouse']]);
  expect(mockActiveEntries.get(order)).toBe('incoming order');
  expect(mockActiveEntries.get(warehouse)).toBe('incoming warehouse');
  expect((await listIsolatedWorkDrafts())[0].lateEntries)
    .toEqual([[order, 'late local order'], [warehouse, 'late local warehouse'],
      [order, 'later local order'], [warehouse, 'later local warehouse']]);
  await rollbackWorkDraftIsolation(id);
});

it('does not list an unfinished-work archive for a warehouse selection alone', async () => {
  mockActiveEntries.set('@global_current_warehouse', 'local warehouse');
  const id = await beginWorkDraftIsolation('snapshot.db');
  await completeWorkDraftIsolation(id);
  expect(await listIsolatedWorkDrafts()).toEqual([]);
  await rollbackWorkDraftIsolation(id);
});
