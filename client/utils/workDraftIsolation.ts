import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/constants/config';
import { beginOtaSensitiveOperation } from './otaSafety';
import { changePortableEntries, getPortableEntries, listPortableEntries } from './portableSettings';

const ARCHIVE_PREFIX = '@database_restore_work_copy_v1:';
const PENDING_KEY = '@database_restore_work_copy_pending_v1';
let isolationActive = false;
let draftWriteArchiveId: string | null = null;
let restartRequired = false;
let storageOperations: Promise<void> = Promise.resolve();
const activeDraftWrites = new Set<Promise<unknown>>();

type StoredEntry = [string, string];
export interface IsolatedWorkDraft {
  id: string;
  createdAt: string;
  databaseFileName: string;
  state: 'isolated' | 'restored' | 'rolled-back';
  storage?: 'sqlite';
  entries: StoredEntry[];
  lateEntries: StoredEntry[];
  // Apply these only to the original database, never to an incoming backup.
  removedKeys?: string[];
  rollbackPending?: boolean;
}

export const assertWorkDraftRecoveryReady = (): void => {
  if (restartRequired) throw new Error('作业回滚尚未完成，请重启应用后再操作');
};

const workDraftKeys = [
  STORAGE_KEYS.OUTBOUND_WORK_DRAFT, STORAGE_KEYS.OUTBOUND_ORDER_NO,
  STORAGE_KEYS.OUTBOUND_SCAN_RECORDS, 'outbound_scan_records',
  '@outbound_scan_queue_v1', '@outbound_erp_voucher_cache',
  'inventory_check_records_by_erp_account_v1', 'inventory_check_records',
];
const scopedWorkDraftPrefixes = ['inbound_scan_records', 'inbound_pending_data'];

export const isWorkDraftStorageKey = (key: string): boolean =>
  workDraftKeys.includes(key) ||
  scopedWorkDraftPrefixes.some(prefix => key === prefix || key.startsWith(`${prefix}:`));

const isArchivedStorageKey = (key: string): boolean =>
  isWorkDraftStorageKey(key) || key === STORAGE_KEYS.GLOBAL_WAREHOUSE;

const isResumableDraftKey = (key: string): boolean =>
  isWorkDraftStorageKey(key) && key !== '@outbound_erp_voucher_cache';

const serializeStorageOperation = <T,>(operation: () => Promise<T>): Promise<T> => {
  const result = storageOperations.then(operation, operation);
  storageOperations = result.then(() => undefined, () => undefined);
  return result;
};

// Ordinary warehouse operations must retain AsyncStorage's independent reads
// and writes. In particular, a slow ERP cache read cannot hold the order save.
// Restore establishes its barrier synchronously, then drains writes which
// started before that barrier before capturing/removing any active draft keys.
const mutateDraftStorage = async <T,>(keys: readonly string[], operation: () => Promise<T>): Promise<T> => {
  if (!keys.some(isArchivedStorageKey)) return operation();
  const finish = beginOtaSensitiveOperation();
  try {
    assertWorkDraftRecoveryReady();
    if (isolationActive || draftWriteArchiveId) return await serializeStorageOperation(() => {
      assertWorkDraftRecoveryReady();
      return operation();
    });
    const result = operation();
    activeDraftWrites.add(result);
    try { return await result; }
    finally { activeDraftWrites.delete(result); }
  } finally { finish(); }
};

const waitForActiveDraftWrites = async (): Promise<void> => {
  await Promise.allSettled([...activeDraftWrites]);
};

const captureLegacyEntries = async (): Promise<StoredEntry[]> => {
  const keys = (await AsyncStorage.getAllKeys()).filter(isWorkDraftStorageKey);
  if (!keys.length) return [];
  return (await AsyncStorage.multiGet(keys))
    .filter((entry): entry is StoredEntry => typeof entry[1] === 'string');
};

type DraftDatabaseAccess = {
  getEntries: typeof getPortableEntries;
  listEntries: typeof listPortableEntries;
  changeEntries: typeof changePortableEntries;
};
const portableDraftDatabase: DraftDatabaseAccess = {
  getEntries: getPortableEntries, listEntries: listPortableEntries, changeEntries: changePortableEntries,
};

const captureActiveEntries = async (access = portableDraftDatabase): Promise<StoredEntry[]> => {
  const [fixed, ...scoped] = await Promise.all([
    access.getEntries([...workDraftKeys, ...scopedWorkDraftPrefixes, STORAGE_KEYS.GLOBAL_WAREHOUSE]),
    ...scopedWorkDraftPrefixes.map(prefix => access.listEntries(`${prefix}:`)),
  ]);
  return [...fixed.filter((entry): entry is StoredEntry => entry[1] !== null), ...scoped.flat()];
};

const readArchive = async (id: string): Promise<IsolatedWorkDraft> => {
  const raw = await AsyncStorage.getItem(`${ARCHIVE_PREFIX}${id}`);
  const value: unknown = raw ? JSON.parse(raw) : null;
  const validEntries = (entries: unknown): entries is StoredEntry[] =>
    Array.isArray(entries) && entries.every(entry => Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === 'string' && isArchivedStorageKey(entry[0]) && typeof entry[1] === 'string');
  if (!value || typeof value !== 'object') throw new Error('恢复前作业副本不存在或已损坏，未改变当前作业');
  const archive = value as Partial<IsolatedWorkDraft>;
  if (archive.id !== id || typeof archive.createdAt !== 'string' ||
    typeof archive.databaseFileName !== 'string' || !validEntries(archive.entries) ||
    !validEntries(archive.lateEntries) ||
    (archive.rollbackPending !== undefined && typeof archive.rollbackPending !== 'boolean') ||
    (archive.removedKeys !== undefined && (!Array.isArray(archive.removedKeys) ||
      !archive.removedKeys.every(key => typeof key === 'string' && isArchivedStorageKey(key)))) ||
      (archive.storage !== undefined && archive.storage !== 'sqlite') ||
    !['isolated', 'restored', 'rolled-back'].includes(archive.state || '')) {
    throw new Error('恢复前作业副本格式无效，未改变当前作业');
  }
  return archive as IsolatedWorkDraft;
};

const saveArchive = async (archive: IsolatedWorkDraft): Promise<void> => {
  await AsyncStorage.setItem(`${ARCHIVE_PREFIX}${archive.id}`, JSON.stringify(archive));
};

/** A startup repair cannot verify which old AsyncStorage jobs are still current. */
export const archiveLegacyWorkDrafts = async (repairId: string): Promise<void> => {
  const entries = (await captureLegacyEntries()).filter(([key]) => isResumableDraftKey(key));
  if (!entries.length) return;
  await saveArchive({
    id: `legacy-${repairId}`, createdAt: new Date().toISOString(),
    databaseFileName: '旧版设备草稿（可能已完成，请核对后再恢复）',
    state: 'isolated', entries, lateEntries: [],
  });
};

const readIsolatedEntries = async (id: string): Promise<StoredEntry[]> => {
  const archive = await readArchive(id);
  const entries = new Map([...archive.entries, ...archive.lateEntries]);
  for (const key of archive.removedKeys ?? []) entries.delete(key);
  return [...entries];
};

const readDraftEntries = async (keys: readonly string[]): Promise<[string, string | null][]> => {
  const portableKeys = keys.filter(isArchivedStorageKey);
  const localKeys = keys.filter(key => !isArchivedStorageKey(key));
  const [portable, local] = await Promise.all([
    draftWriteArchiveId
      ? readIsolatedEntries(draftWriteArchiveId)
      : getPortableEntries(portableKeys),
    localKeys.length ? AsyncStorage.multiGet(localKeys) : [],
  ]);
  const values = new Map([...portable, ...local]);
  return keys.map(key => [key, values.get(key) ?? null]);
};

/** Shared by the operation pages so a late save cannot republish pre-restore work. */
export const workDraftStorage: typeof AsyncStorage = {
  ...AsyncStorage,
  getItem: async key => {
    if (!isArchivedStorageKey(key)) return AsyncStorage.getItem(key);
    const [[, value]] = await workDraftStorage.multiGet([key]);
    return value;
  },
  getAllKeys: async () => {
    const readKeys = async () => {
      const [drafts, local] = await Promise.all([
        draftWriteArchiveId
          ? readIsolatedEntries(draftWriteArchiveId)
          : captureActiveEntries(),
        AsyncStorage.getAllKeys(),
      ]);
      return [...new Set([...drafts.map(([key]) => key), ...local.filter(key => !isArchivedStorageKey(key))])];
    };
    return isolationActive || draftWriteArchiveId ? serializeStorageOperation(readKeys) : readKeys();
  },
  multiGet: keys => !keys.some(isArchivedStorageKey) ? AsyncStorage.multiGet(keys)
    : isolationActive || draftWriteArchiveId
      ? serializeStorageOperation(() => readDraftEntries(keys))
      : readDraftEntries(keys),
  setItem: (key, value) => isArchivedStorageKey(key)
    ? workDraftStorage.multiSet([[key, value]])
    : AsyncStorage.setItem(key, value),
  multiSet: entries => mutateDraftStorage(entries.map(([key]) => key), async () => {
    const portable = entries.filter(([key]) => isArchivedStorageKey(key))
      .map(([key, value]): StoredEntry => [key, value]);
    const local = entries.filter(([key]) => !isArchivedStorageKey(key));
    if (portable.length) {
      if (draftWriteArchiveId) {
        const archive = await readArchive(draftWriteArchiveId);
        archive.lateEntries.push(...portable);
        if (archive.removedKeys) {
          archive.removedKeys = archive.removedKeys.filter(key => !portable.some(([written]) => written === key));
        }
        await saveArchive(archive);
      } else {
        await changePortableEntries(portable);
      }
    }
    if (local.length) await AsyncStorage.multiSet(local);
  }),
  removeItem: key => isArchivedStorageKey(key)
    ? workDraftStorage.multiRemove([key])
    : AsyncStorage.removeItem(key),
  multiRemove: keys => mutateDraftStorage(keys, async () => {
    const portable = keys.filter(isArchivedStorageKey);
    if (draftWriteArchiveId && portable.length) {
      const archive = await readArchive(draftWriteArchiveId);
      archive.removedKeys = [...new Set([...(archive.removedKeys ?? []), ...portable])];
      await saveArchive(archive);
    } else if (portable.length) {
      await changePortableEntries(portable.map(key => [key, null]));
    }
    const local = keys.filter(key => !isArchivedStorageKey(key));
    if (local.length) await AsyncStorage.multiRemove(local);
  }),
};

const finishPendingIsolation = async (id: string, deferRollback?: (id: string) => void): Promise<IsolatedWorkDraft> => {
  const archive = await readArchive(id);
  if (archive.storage === 'sqlite' && archive.state === 'isolated' && archive.rollbackPending && deferRollback) {
    // Journal recovery must select the original file before we apply late writes.
    deferRollback(id);
    return archive;
  }
  if (archive.storage === 'sqlite' || archive.state !== 'isolated') {
    // The database restore journal has already selected the authoritative file.
    // Its active drafts must not be captured or removed during app startup.
    await AsyncStorage.removeItem(PENDING_KEY);
    return archive;
  }
  const lateEntries = await captureLegacyEntries();
  if (lateEntries.length) {
    archive.lateEntries.push(...lateEntries);
    // Every late value is saved before its active key is removed.
    await saveArchive(archive);
    await AsyncStorage.multiRemove(lateEntries.map(([key]) => key));
  }
  await AsyncStorage.removeItem(PENDING_KEY);
  return archive;
};

/** Complete an interrupted isolation before the app exposes the restored database. */
export const recoverInterruptedWorkDraftIsolation = async (deferRollback?: (id: string) => void): Promise<void> => {
  if (isolationActive) return;
  const pendingId = await AsyncStorage.getItem(PENDING_KEY);
  if (!pendingId) return;
  if (isolationActive) return;

  isolationActive = true;
  try {
    await serializeStorageOperation(async () => {
      const id = await AsyncStorage.getItem(PENDING_KEY);
      if (!id) return;

      // Native startup recovers legacy AsyncStorage keys before migrating them.
      // Current draft writes target SQLite and may be waiting for this very init.
      // Only an explicit restore that snapshots the live store needs to drain them.
      await finishPendingIsolation(id, deferRollback);
      restartRequired = false;
    });
  } finally { isolationActive = false; }
};

/** Save the complete original values before replacing the active database. */
export const beginWorkDraftIsolation = async (databaseFileName: string): Promise<string> => {
  assertWorkDraftRecoveryReady();
  if (isolationActive) throw new Error('正在恢复数据库，请等待当前操作完成');
  isolationActive = true;
  try {
    return await serializeStorageOperation(async () => {
      await waitForActiveDraftWrites();
      const pending = await AsyncStorage.getItem(PENDING_KEY);
      if (pending) await finishPendingIsolation(pending);
      const entries = await captureActiveEntries();
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const archive: IsolatedWorkDraft = {
        id, createdAt: new Date().toISOString(), databaseFileName,
        state: 'isolated', storage: 'sqlite', entries, lateEntries: [],
      };
      await saveArchive(archive);
      await AsyncStorage.setItem(PENDING_KEY, id);
      draftWriteArchiveId = id;
      return id;
    });
  } catch (error) {
    isolationActive = false;
    // A saved journal remains recoverable. No database replacement has begun yet.
    throw error;
  }
};

export const completeWorkDraftIsolation = async (id: string): Promise<void> => {
  try { await serializeStorageOperation(() => finishPendingIsolation(id)); }
  finally { isolationActive = false; }
};

/** Keep the durable journal for the next initialization if an unexpected failure escaped. */
export const releaseWorkDraftIsolationAttempt = (): void => {
  restartRequired = true;
  draftWriteArchiveId = null;
  isolationActive = false;
};

/** Only use after the original database has been restored successfully. */
export const rollbackWorkDraftIsolation = async (
  id: string,
  access = portableDraftDatabase,
  commitDatabaseRecovery?: () => Promise<void>,
): Promise<void> => {
  const liveRollback = draftWriteArchiveId === id;
  const merge = async () => {
    const archive = await readArchive(id);
    if (!archive.rollbackPending) {
      // Successful isolation may already have cleared PENDING_KEY before a
      // database journal failure. Re-arm it before attempting any merge.
      await AsyncStorage.setItem(PENDING_KEY, id);
      await saveArchive({ ...archive, rollbackPending: true });
    }
    const current = await captureActiveEntries(access);
    const entries = new Map<string, string | null>([...archive.entries, ...current, ...archive.lateEntries]);
    for (const key of archive.removedKeys ?? []) entries.set(key, null);
    await access.changeEntries([...entries]);
    // A pending SQLite recovery can still replace these rows. Keep the archive visible until it cannot.
    await commitDatabaseRecovery?.();
    await saveArchive({ ...archive, state: 'rolled-back', rollbackPending: false });
    draftWriteArchiveId = null;
    await AsyncStorage.removeItem(PENDING_KEY);
  };
  // Startup already owns the database queue. An ordinary draft operation
  // waiting on this initialization must never prevent it from completing.
  if (!liveRollback) return merge();
  try {
    await serializeStorageOperation(merge);
  } catch (error) {
    releaseWorkDraftIsolationAttempt();
    throw error;
  } finally { isolationActive = false; }
};

export const listIsolatedWorkDrafts = async (): Promise<IsolatedWorkDraft[]> => {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(ARCHIVE_PREFIX));
  const archives = await Promise.all(keys.map(key => readArchive(key.slice(ARCHIVE_PREFIX.length))));
  return archives.filter(archive => archive.state === 'isolated' &&
    [...archive.entries, ...archive.lateEntries].some(([key]) => isResumableDraftKey(key)))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
};

/** Explicit operator action; never overwrite another unfinished job. */
export const restoreIsolatedWorkDraft = async (id: string): Promise<void> => {
  assertWorkDraftRecoveryReady();
  if (isolationActive) throw new Error('数据库恢复尚未完成，请重启应用后再核对作业副本');
  isolationActive = true;
  try {
    await serializeStorageOperation(async () => {
      await waitForActiveDraftWrites();
      if (await AsyncStorage.getItem(PENDING_KEY)) {
        throw new Error('数据库恢复尚未完成，请重启应用后再核对作业副本');
      }
      const archive = await readArchive(id);
      if (archive.state !== 'isolated') throw new Error('这份作业副本已处理，请重新打开列表');
      const entries = new Map([...archive.entries, ...archive.lateEntries]
        .filter(([key]) => key !== '@outbound_erp_voucher_cache'));
      const current = await captureActiveEntries();
      if (current.some(([key, value]) => isResumableDraftKey(key) &&
        value.trim() && !['[]', '{}', 'null'].includes(value.trim()) &&
        entries.get(key) !== value)) {
        throw new Error('当前已有其他未完成作业，请先处理后再恢复这份副本');
      }
      await changePortableEntries([...entries]);
      try {
        await saveArchive({ ...archive, state: 'restored' });
        draftWriteArchiveId = null;
      } catch (error) {
        // Retain the isolated copy and put back the pre-action active values.
        const previous = new Map(current);
        await changePortableEntries([...entries.keys()].map(key => [key, previous.get(key) ?? null]));
        throw error;
      }
    });
  } finally { isolationActive = false; }
};
