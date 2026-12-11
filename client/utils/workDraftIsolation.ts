import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/constants/config';
import { beginOtaSensitiveOperation } from './otaSafety';
import { changePortableEntries, getPortableEntries, listPortableEntries } from './portableSettings';

const ARCHIVE_PREFIX = '@database_restore_work_copy_v1:';
const PENDING_KEY = '@database_restore_work_copy_pending_v1';
let isolationActive = false;
let draftWriteArchiveId: string | null = null;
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
}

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
    if (isolationActive || draftWriteArchiveId) return await serializeStorageOperation(operation);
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
      (archive.storage !== undefined && archive.storage !== 'sqlite') ||
    !['isolated', 'restored', 'rolled-back'].includes(archive.state || '')) {
    throw new Error('恢复前作业副本格式无效，未改变当前作业');
  }
  return archive as IsolatedWorkDraft;
};

const saveArchive = async (archive: IsolatedWorkDraft): Promise<void> => {
  await AsyncStorage.setItem(`${ARCHIVE_PREFIX}${archive.id}`, JSON.stringify(archive));
};

const readDraftEntries = async (keys: readonly string[]): Promise<[string, string | null][]> => {
  const portableKeys = keys.filter(isArchivedStorageKey);
  const localKeys = keys.filter(key => !isArchivedStorageKey(key));
  const [portable, local] = await Promise.all([
    draftWriteArchiveId
      ? readArchive(draftWriteArchiveId).then(archive => [...archive.entries, ...archive.lateEntries])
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
          ? readArchive(draftWriteArchiveId).then(archive => [...archive.entries, ...archive.lateEntries])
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
    if (!draftWriteArchiveId) {
      await changePortableEntries(keys.filter(isArchivedStorageKey).map(key => [key, null]));
    }
    const local = keys.filter(key => !isArchivedStorageKey(key));
    if (local.length) await AsyncStorage.multiRemove(local);
  }),
};

const finishPendingIsolation = async (id: string): Promise<IsolatedWorkDraft> => {
  const archive = await readArchive(id);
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
export const recoverInterruptedWorkDraftIsolation = async (): Promise<void> => {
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
      await finishPendingIsolation(id);
    });
  } finally { isolationActive = false; }
};

/** Save the complete original values before replacing the active database. */
export const beginWorkDraftIsolation = async (databaseFileName: string): Promise<string> => {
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
export const releaseWorkDraftIsolationAttempt = (): void => { isolationActive = false; };

/** Only use after the original database has been restored successfully. */
export const rollbackWorkDraftIsolation = async (
  id: string,
  access = portableDraftDatabase,
  commitDatabaseRecovery?: () => Promise<void>,
): Promise<void> => {
  try {
    await serializeStorageOperation(async () => {
      const archive = await readArchive(id);
      const current = await captureActiveEntries(access);
      const entries = new Map([...archive.entries, ...current, ...archive.lateEntries]);
      await access.changeEntries([...entries]);
      // A pending SQLite recovery can still replace these rows. Keep the archive visible until it cannot.
      await commitDatabaseRecovery?.();
      await saveArchive({ ...archive, state: 'rolled-back' });
      draftWriteArchiveId = null;
      await AsyncStorage.removeItem(PENDING_KEY);
    });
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
