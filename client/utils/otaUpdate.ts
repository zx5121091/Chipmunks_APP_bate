import { ANDROID_VERSION_CODE, APP_VERSION } from '@/constants/version';
import * as Updates from 'expo-updates';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'warehouse.ota.applied.v1';
const RETURN_HOME_KEY = 'warehouse.ota.return-home';
export async function markOtaReload(): Promise<void> { await AsyncStorage.setItem(RETURN_HOME_KEY, '1'); }
export async function clearOtaReloadMarker(): Promise<void> { await AsyncStorage.removeItem(RETURN_HOME_KEY); }
export async function consumeOtaReturnHome(): Promise<boolean> {
  const pending = await AsyncStorage.getItem(RETURN_HOME_KEY);
  if (pending) await AsyncStorage.removeItem(RETURN_HOME_KEY);
  return pending === '1';
}
export type AppliedUpdate = { id: string; appliedAt: string; notes: string };
export const updateNotes = (manifest: unknown): string => {
  const wrapper = manifest as { manifest?: unknown } | undefined;
  const value = (wrapper?.manifest || manifest) as { extra?: { warehouseUpdate?: { notes?: string } } } | undefined;
  const notes = value?.extra?.warehouseUpdate?.notes;
  return typeof notes === 'string' ? notes : '';
};
type UpdateIdentity = { updateId?: string | null; createdAt?: Date | null };
const isCurrentOrOlderUpdate = (candidate: UpdateIdentity, running: UpdateIdentity): boolean => {
  if (candidate.updateId && candidate.updateId === running.updateId) return true;
  return Boolean(candidate.createdAt && running.createdAt && candidate.createdAt.getTime() <= running.createdAt.getTime());
};

type OtaCandidate = { type?: string; updateId?: string; createdAt?: Date; manifest?: unknown };
function newerUpdate(candidate?: OtaCandidate, running?: UpdateIdentity) {
  if (!candidate?.updateId || candidate.type === 'rollback') return null;
  return isCurrentOrOlderUpdate(candidate, {
    updateId: running?.updateId || Updates.updateId,
    createdAt: running?.createdAt || Updates.createdAt,
  }) ? null : candidate;
}
export function getPendingOtaUpdate(state: {
  isUpdatePending: boolean; downloadedUpdate?: OtaCandidate; currentlyRunning?: UpdateIdentity;
}) {
  return state.isUpdatePending ? newerUpdate(state.downloadedUpdate, state.currentlyRunning) : null;
}
export function getDownloadingOtaUpdate(state: ReturnType<typeof Updates.useUpdates>) {
  return state.isDownloading && state.isUpdateAvailable
    ? newerUpdate(state.availableUpdate, state.currentlyRunning) : null;
}
let noticeQueue: Promise<unknown> = Promise.resolve();
export function claimOtaNotice(kind: 'ready' | 'applied', id: string): Promise<boolean> {
  const operation = noticeQueue.catch(() => undefined).then(async () => {
    const key = `warehouse.ota.notice.${kind}.v1`;
    if (await AsyncStorage.getItem(key) === id) return false;
    await AsyncStorage.setItem(key, id);
    return true;
  });
  noticeQueue = operation;
  return operation;
}
export async function recordRunningUpdate(startedAt = new Date().toISOString()): Promise<AppliedUpdate | null> {
  if (!Updates.isEnabled || Updates.isEmbeddedLaunch || !Updates.updateId) return null;
  const previous = await AsyncStorage.getItem(KEY);
  let parsed: AppliedUpdate | null = null;
  try { parsed = previous ? JSON.parse(previous) : null; } catch { /* Replace damaged display metadata. */ }
  if (parsed?.id === Updates.updateId) return null;
  const value = { id: Updates.updateId, appliedAt: startedAt, notes: updateNotes(Updates.manifest) };
  await AsyncStorage.setItem(KEY, JSON.stringify(value));
  return value;
}
export async function readAppliedUpdate(): Promise<AppliedUpdate | null> {
  const value = await AsyncStorage.getItem(KEY);
  try { return value ? JSON.parse(value) : null; } catch { return null; }
}
export async function readRunningOtaAppliedAt(): Promise<number | undefined> {
  if (!Updates.isEnabled || Updates.isEmbeddedLaunch || !Updates.updateId) return;
  const applied = await readAppliedUpdate();
  if (applied?.id !== Updates.updateId || typeof applied.appliedAt !== 'string') return;
  const timestamp = Date.parse(applied.appliedAt);
  if (timestamp > 0 && timestamp <= Date.now()) return timestamp;
}
let checking: Promise<'downloaded' | 'latest'> | null = null;

async function withOtaDeadline<T>(
  operation: Promise<T>, timeoutMs: number, message: string, cancel?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
      cancel?.();
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function verifyOtaCompatibility(runtime: string): Promise<void> {
  const controller = new AbortController();
  const loadStatus = async () => {
    const response = await fetch(
      `https://erp.chipmunks.fun/app-updates/status?runtime=${encodeURIComponent(runtime)}&apkVersion=${encodeURIComponent(APP_VERSION)}&apkBuild=${ANDROID_VERSION_CODE}`,
      { signal: controller.signal },
    );
    if (!response.ok) throw new Error('无法确认热更新兼容性，请重试。');
    return await response.json() as { requiresApk?: boolean; otherRuntime?: boolean };
  };
  const status = await withOtaDeadline(loadStatus(), 10_000, '检查热更新兼容性超时，请重试。', () => controller.abort());
  if (status.requiresApk) throw new Error('服务器上的热更新需要新版 APK，请先检查 APK 更新。');
  if (status.otherRuntime) throw new Error('服务器上的热更新适用于其他 APK 运行环境，请检查 APK 更新。');
}

export function downloadOtaUpdate(): Promise<'downloaded' | 'latest'> {
  if (!Updates.isEnabled) return Promise.reject(new Error('请先安装启用热更新的新 APK；WEB 预览不支持热更新。'));
  if (!checking) {
    checking = (async () => {
      const result = await withOtaDeadline(Updates.checkForUpdateAsync(), 15_000, '检查热更新超时，请重试。');
      const rollbackMessage = '服务器已撤回热更新，请重新检查当前版本。';
      if (result.isRollBackToEmbedded) throw new Error(rollbackMessage);
      if (result.isAvailable) {
        const manifest = result.manifest as { id?: string; createdAt?: string } | undefined;
        const candidate = { updateId: manifest?.id, createdAt: manifest?.createdAt ? new Date(manifest.createdAt) : undefined };
        // The native launch timestamp is available even with empty app storage.
        if (isCurrentOrOlderUpdate(candidate, Updates)) return 'latest' as const;
        const fetched = await withOtaDeadline(Updates.fetchUpdateAsync(), 120_000, '下载热更新超时，请重试。');
        if (fetched.isRollBackToEmbedded) throw new Error(rollbackMessage);
        return fetched.isNew ? 'downloaded' as const : 'latest' as const;
      }
      if (Updates.runtimeVersion) {
        await verifyOtaCompatibility(Updates.runtimeVersion);
      }
      return 'latest' as const;
    })().finally(() => { checking = null; });
  }
  return checking;
}
