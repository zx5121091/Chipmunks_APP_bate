import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';

export const DATABASE_RESTORE_JOURNAL_KEY = '@database_restore_journal_v1';
const DATABASE_FILE_NAME = 'palm_warehouse_v2.db';
type RestorePaths = { databasePath: string; backupPath: string; hadOriginal: boolean; repairId?: string };
type RestoreJournal = RestorePaths & { version: 1; phase: 'preparing' | 'pending' | 'validated'; startedAtMs: number };
export const databaseRestoreCandidatePath = (databasePath: string, id: string) => `${databasePath}.restore-candidate-${id}`;
export const databaseRestoreMarkerPath = (databasePath: string) => `${databasePath}.restore-in-progress`;
const replacementPath = (databasePath: string) => `${databasePath}.restore-replacement`;
export type DatabaseRestoreRecovery = 'none' | 'live' | 'rolled-back' | 'repaired' | 'validated-cleanup';

let liveRestore = false;
let pendingOperation: Promise<unknown> = Promise.resolve();
const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = pendingOperation.catch(() => undefined).then(operation);
  pendingOperation = result;
  return result;
};

const validatePaths = (value: RestorePaths): void => {
  const directory = FileSystem.documentDirectory;
  if (!directory) throw new Error('数据库恢复保护失败：应用私有目录不可用');
  // React Native's URL implementation does not expose the file: URL components on Android.
  if (!/^file:\/\/\/(?!\/)[^?#\\]+\/$/.test(directory)) {
    throw new Error('数据库恢复保护失败：应用私有目录无效');
  }
  const expected = `${directory}SQLite/${DATABASE_FILE_NAME}`;
  // Exact paths, not a string prefix: traversal, alternate basenames and external files are rejected.
  if (value.databasePath !== expected || value.backupPath !== `${expected}.backup` ||
      typeof value.hadOriginal !== 'boolean' || (value.repairId !== undefined &&
        (typeof value.repairId !== 'string' || !/^[\da-z-]{1,64}$/.test(value.repairId)))) {
    throw new Error('数据库恢复保护记录的路径无效，已停止启动以保护现有数据');
  }
};

const readJournal = async (): Promise<RestoreJournal | null> => {
  const raw = await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY);
  if (raw === null) return null;
  let record: unknown;
  try {
    if (raw.length > 16 * 1024) throw new Error();
    record = JSON.parse(raw);
  } catch {
    throw new Error('数据库恢复保护记录损坏，已停止启动，请保留本机数据后检查');
  }
  if (!record || typeof record !== 'object' || !('version' in record) || record.version !== 1 ||
      !('databasePath' in record) || typeof record.databasePath !== 'string' ||
      !('backupPath' in record) || typeof record.backupPath !== 'string' ||
      !('hadOriginal' in record) || typeof record.hadOriginal !== 'boolean' ||
      !('phase' in record) || !['preparing', 'pending', 'validated'].includes(String(record.phase)) ||
      !('startedAtMs' in record) || typeof record.startedAtMs !== 'number' || !Number.isFinite(record.startedAtMs)) {
    throw new Error('数据库恢复保护记录无效，已停止启动，请保留本机数据后检查');
  }
  const journal = record as RestoreJournal;
  validatePaths(journal);
  return journal;
};

const requireCompleteBackup = async (backupPath: string): Promise<void> => {
  const backup = await FileSystem.getInfoAsync(backupPath);
  if (!backup.exists || backup.isDirectory || backup.size <= 0) {
    throw new Error('上次数据库恢复尚未完成，原库备份缺失或为空；已停止启动，避免创建空库覆盖数据');
  }
};

const markValidated = async (journal: RestoreJournal): Promise<void> => {
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, JSON.stringify({ ...journal, phase: 'validated' }));
};

const cleanupValidated = async (journal: RestoreJournal): Promise<void> => {
  // Never remove the only rollback copy before the durable phase transition above succeeds.
  await deleteStandaloneDatabase(journal.backupPath);
  if (journal.repairId) await deleteStandaloneDatabase(databaseRestoreCandidatePath(journal.databasePath, journal.repairId));
  await deleteStandaloneDatabase(replacementPath(journal.databasePath));
  await FileSystem.deleteAsync(databaseRestoreMarkerPath(journal.databasePath), { idempotent: true });
  await AsyncStorage.removeItem(DATABASE_RESTORE_JOURNAL_KEY);
};

const deleteStandaloneDatabase = async (path: string): Promise<void> => {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await FileSystem.deleteAsync(`${path}${suffix}`, { idempotent: true });
  }
};

/** Persist ownership and block native snapshots before any restore artifacts are written. */
export const beginDatabaseRestoreJournal = (paths: RestorePaths): Promise<void> => serialize(async () => {
  validatePaths(paths);
  if (liveRestore || await AsyncStorage.getItem(DATABASE_RESTORE_JOURNAL_KEY) !== null) {
    throw new Error('已有未完成的数据库恢复，请重启完成恢复检查后再试');
  }
  const journal: RestoreJournal = { ...paths, version: 1, phase: 'preparing', startedAtMs: Date.now() };
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, JSON.stringify(journal));
  liveRestore = true;
  await FileSystem.writeAsStringAsync(databaseRestoreMarkerPath(paths.databasePath), '1');
});

/** Call once the independent recovery source is complete, before replacing the live file. */
export const armDatabaseRestoreJournal = (): Promise<void> => serialize(async () => {
  const journal = await readJournal();
  if (!liveRestore || journal?.phase !== 'preparing') throw new Error('数据库恢复保护未准备就绪');
  if (journal.hadOriginal) await requireCompleteBackup(journal.backupPath);
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, JSON.stringify({ ...journal, phase: 'pending' }));
});

/** After preserving the old files, atomically supersede any older, unusable recovery record. */
export const beginDatabaseRepairJournal = (paths: RestorePaths & { repairId: string }): Promise<void> => serialize(async () => {
  validatePaths(paths);
  if (liveRestore) throw new Error('已有未完成的数据库恢复，请稍后再试');
  await requireCompleteBackup(databaseRestoreCandidatePath(paths.databasePath, paths.repairId));
  await FileSystem.writeAsStringAsync(databaseRestoreMarkerPath(paths.databasePath), '1');
  const journal: RestoreJournal = { ...paths, version: 1, phase: 'pending', startedAtMs: Date.now() };
  await AsyncStorage.setItem(DATABASE_RESTORE_JOURNAL_KEY, JSON.stringify(journal));
  liveRestore = true;
});

export const replaceDatabaseWithValidatedCopy = async (
  databasePath: string, source: string, validate: (path: string) => Promise<void>,
): Promise<void> => {
  const staged = replacementPath(databasePath);
  await deleteStandaloneDatabase(staged);
  await FileSystem.copyAsync({ from: source, to: staged });
  await validate(staged);
  await deleteStandaloneDatabase(databasePath);
  await FileSystem.moveAsync({ from: staged, to: databasePath });
};

/** Call only after the selected database is initialized and work-draft isolation is committed. */
export const completeDatabaseRestoreJournal = (): Promise<void> => serialize(async () => {
  const journal = await readJournal();
  if (!journal) { liveRestore = false; return; }
  await markValidated(journal);
  // Cleanup can be resumed on next startup without undoing an already validated database.
  try { await cleanupValidated(journal); } catch { /* Leave the durable validated journal for startup. */ }
  liveRestore = false;
});

/** A failed/interrupted restore must leave its persistent pending record for the next startup. */
export const releaseDatabaseRestoreJournal = (): void => { liveRestore = false; };

/** Run before SQLite is opened. Never permit schema initialization to mask an incomplete restore.
 *
 * LOW-3 note: the `repair` parameter here maps 1:1 to `validateRelationships` in
 * `validateRestoreFile` in database.ts — both mean "run full FK/relationship checks".
 * The different parameter names exist for historical reasons; treat them as synonyms.
 */
export const recoverInterruptedDatabaseRestore = (
  validateRecoveryFile: (path: string, repair: boolean) => Promise<void>,
  openRecoveredDatabase: (repair: boolean) => Promise<void>,
): Promise<DatabaseRestoreRecovery> => serialize(async () => {
  if (liveRestore) return 'live';
  const journal = await readJournal();
  if (!journal) return 'none';
  if (journal.phase !== 'pending') {
    await cleanupValidated(journal);
    return 'validated-cleanup';
  }

  const source = journal.repairId ? databaseRestoreCandidatePath(journal.databasePath, journal.repairId) : journal.backupPath;
  if (journal.repairId || journal.hadOriginal) {
    await requireCompleteBackup(source);
    await replaceDatabaseWithValidatedCopy(journal.databasePath, source, path => validateRecoveryFile(path, Boolean(journal.repairId)));
  } else await deleteStandaloneDatabase(journal.databasePath);
  await openRecoveredDatabase(Boolean(journal.repairId));
  await markValidated(journal);
  try { await cleanupValidated(journal); } catch { /* The validated record makes cleanup retryable. */ }
  return journal.repairId ? 'repaired' : 'rolled-back';
});
