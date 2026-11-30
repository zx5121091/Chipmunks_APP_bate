import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Updates from 'expo-updates';
import { claimOtaNotice, downloadOtaUpdate, getPendingOtaUpdate, readRunningOtaAppliedAt, recordRunningUpdate, updateNotes } from '../otaUpdate';
import { beginOtaSensitiveOperation, lockForOtaApply } from '../otaSafety';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-updates', () => ({
  __esModule: true, isEnabled: true, isEmbeddedLaunch: false, updateId: 'release-1', createdAt: null,
  runtimeVersion: undefined,
  manifest: { extra: { warehouseUpdate: { notes: 'fix' } } },
  checkForUpdateAsync: jest.fn(), fetchUpdateAsync: jest.fn(), reloadAsync: jest.fn(),
}));

beforeEach(async () => {
  jest.clearAllMocks();
  jest.mocked(Updates.fetchUpdateAsync).mockResolvedValue({ isNew: true } as never);
  await AsyncStorage.clear();
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

test('only a running update is recorded and notified once', async () => {
  const launch = new Date(Date.now() - 5000).toISOString();
  const first = await recordRunningUpdate(launch);
  expect(first).toMatchObject({ id: 'release-1', notes: 'fix' });
  expect(await recordRunningUpdate()).toBeNull();
  expect(await readRunningOtaAppliedAt()).toBe(Date.parse(launch));
});

test('backup diagnostics only use a valid activation time for the actual OTA', async () => {
  const first = await recordRunningUpdate();
  jest.replaceProperty(Updates, 'isEmbeddedLaunch', true);
  expect(await readRunningOtaAppliedAt()).toBeUndefined();
  jest.replaceProperty(Updates, 'isEmbeddedLaunch', false);
  for (const record of [{ ...first, id: 'another-update' }, { ...first, appliedAt: 'invalid' },
    { ...first, appliedAt: new Date(Date.now() + 60_000).toISOString() }]) {
    await AsyncStorage.setItem('warehouse.ota.applied.v1', JSON.stringify(record));
    expect(await readRunningOtaAppliedAt()).toBeUndefined();
  }
});
test('corrupt display history does not prevent recording actual runtime', async () => {
  await AsyncStorage.setItem('warehouse.ota.applied.v1', 'invalid');
  expect(await recordRunningUpdate()).toMatchObject({ id: 'release-1' });
});
test('downloading never reloads app or claims update has been applied', async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true } as never);
  await downloadOtaUpdate();
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
  expect(Updates.reloadAsync).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem('warehouse.ota.applied.v1')).toBeNull();
});
test('no update does not download', async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: false } as never);
  await downloadOtaUpdate();
  expect(Updates.fetchUpdateAsync).not.toHaveBeenCalled();
});

test('handles a release withdrawn or unavailable between the OTA check and the download', async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true } as never);
  jest.mocked(Updates.fetchUpdateAsync).mockResolvedValueOnce({ isNew: false, isRollBackToEmbedded: false } as never);
  await expect(downloadOtaUpdate()).resolves.toBe('latest');
  jest.mocked(Updates.fetchUpdateAsync).mockResolvedValueOnce({ isNew: false, isRollBackToEmbedded: true } as never);
  await expect(downloadOtaUpdate()).rejects.toThrow('撤回');
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValueOnce({ isAvailable: false, isRollBackToEmbedded: true } as never);
  await expect(downloadOtaUpdate()).rejects.toThrow('撤回');
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(2);
  expect(Updates.reloadAsync).not.toHaveBeenCalled();
});
test('failed downloads can be retried', async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ isAvailable: true } as never);
  await expect(downloadOtaUpdate()).rejects.toThrow('offline');
  await downloadOtaUpdate();
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
});

test('a stuck native check times out and cannot start a download after a retry', async () => {
  jest.useFakeTimers();
  let finishFirst!: (value: Awaited<ReturnType<typeof Updates.checkForUpdateAsync>>) => void;
  jest.mocked(Updates.checkForUpdateAsync)
    .mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce({ isAvailable: false } as never);

  const first = downloadOtaUpdate();
  expect(downloadOtaUpdate()).toBe(first);
  const timeout = expect(first).rejects.toThrow('检查热更新超时');
  await jest.advanceTimersByTimeAsync(15_000);
  await timeout;
  await expect(downloadOtaUpdate()).resolves.toBe('latest');
  finishFirst({ isAvailable: true } as never);
  await jest.advanceTimersByTimeAsync(0);
  expect(Updates.fetchUpdateAsync).not.toHaveBeenCalled();
});

test('a stuck native download times out and lets the next check run', async () => {
  jest.useFakeTimers();
  jest.mocked(Updates.checkForUpdateAsync)
    .mockResolvedValueOnce({ isAvailable: true } as never)
    .mockResolvedValueOnce({ isAvailable: false } as never);
  jest.mocked(Updates.fetchUpdateAsync).mockReturnValueOnce(new Promise(() => undefined));

  const timeout = expect(downloadOtaUpdate()).rejects.toThrow('下载热更新超时');
  await jest.advanceTimersByTimeAsync(120_000);
  await timeout;
  await expect(downloadOtaUpdate()).resolves.toBe('latest');
});

test('the status request covers a stalled body and reports an incompatible runtime on retry', async () => {
  jest.useFakeTimers();
  jest.replaceProperty(Updates, 'runtimeVersion', 'android-test');
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: false } as never);
  const fetchStatus = jest.spyOn(global, 'fetch')
    .mockResolvedValueOnce({ ok: true, json: () => new Promise(() => undefined) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ otherRuntime: true }) } as Response);

  const timeout = expect(downloadOtaUpdate()).rejects.toThrow('检查热更新兼容性超时');
  await jest.advanceTimersByTimeAsync(10_000);
  await timeout;
  expect(fetchStatus.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(fetchStatus.mock.calls[0][0]).toEqual(expect.stringContaining('apkBuild='));
  await expect(downloadOtaUpdate()).rejects.toThrow('适用于其他 APK 运行环境');
});
test('active saves or print submissions block applying until finished', () => {
  const finish = beginOtaSensitiveOperation();
  expect(() => lockForOtaApply()).toThrow('正在保存或同步');
  finish(); finish();
  const unlock = lockForOtaApply();
  expect(() => beginOtaSensitiveOperation()).toThrow('正在应用更新');
  const checkpointDone = beginOtaSensitiveOperation(true);
  checkpointDone(); unlock();
  beginOtaSensitiveOperation()();
});

test('native pending flag does not make the running update pending again', () => {
  expect(getPendingOtaUpdate({ isUpdatePending: true, downloadedUpdate: { updateId: 'release-1' } })).toBeNull();
});
test('only a different downloaded update can be applied', () => {
  expect(getPendingOtaUpdate({ isUpdatePending: true, downloadedUpdate: { updateId: 'release-2' } })?.updateId).toBe('release-2');
  expect(getPendingOtaUpdate({ isUpdatePending: false, downloadedUpdate: { updateId: 'release-2' } })).toBeNull();
});
test('older cached update is not offered for application', () => {
  expect(getPendingOtaUpdate({ isUpdatePending: true, currentlyRunning: { updateId: 'newer', createdAt: new Date('2026-11-02') }, downloadedUpdate: { updateId: 'older', createdAt: new Date('2026-11-01') } })).toBeNull();
});
test('same update returned by server is not fetched again', async () => {
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true, manifest: { id: 'release-1' } } as never);
  expect(await downloadOtaUpdate()).toBe('latest');
  expect(Updates.fetchUpdateAsync).not.toHaveBeenCalled();
});
test.each(['2026-11-09T15:23:19Z', '2026-11-09T15:35:30Z'])('embedded APK skips a remote update at %s with empty app storage', async createdAt => {
  jest.replaceProperty(Updates, 'isEmbeddedLaunch', true);
  jest.replaceProperty(Updates, 'updateId', 'fresh-embedded-apk');
  jest.replaceProperty(Updates, 'createdAt', new Date('2026-11-09T15:35:30Z'));
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true, manifest: { id: 'old-ota', createdAt } } as never);
  expect(await downloadOtaUpdate()).toBe('latest');
  expect(Updates.fetchUpdateAsync).not.toHaveBeenCalled();
  expect(getPendingOtaUpdate({ isUpdatePending: true, downloadedUpdate: { updateId: 'old-ota', createdAt: new Date(createdAt) } })).toBeNull();
  expect(await AsyncStorage.getAllKeys()).toEqual([]);
});
test('embedded APK can still fetch and offer a later update', async () => {
  const createdAt = '2026-11-10T00:00:00Z';
  jest.replaceProperty(Updates, 'isEmbeddedLaunch', true);
  jest.replaceProperty(Updates, 'updateId', 'fresh-embedded-apk');
  jest.replaceProperty(Updates, 'createdAt', new Date('2026-11-09T15:35:30Z'));
  jest.mocked(Updates.checkForUpdateAsync).mockResolvedValue({ isAvailable: true, manifest: { id: 'new-ota', createdAt } } as never);
  expect(await downloadOtaUpdate()).toBe('downloaded');
  expect(Updates.fetchUpdateAsync).toHaveBeenCalledTimes(1);
  expect(getPendingOtaUpdate({ isUpdatePending: true, downloadedUpdate: { updateId: 'new-ota', createdAt: new Date(createdAt) } })?.updateId).toBe('new-ota');
});
test('reminders are claimed once per version, including concurrent checks', async () => {
  expect(await Promise.all([claimOtaNotice('ready', 'id-1'), claimOtaNotice('ready', 'id-1')])).toEqual([true, false]);
  expect(await claimOtaNotice('ready', 'id-1')).toBe(false);
  expect(await claimOtaNotice('ready', 'id-2')).toBe(true);
  expect(await claimOtaNotice('applied', 'id-2')).toBe(true);
});
test('downloaded UpdateInfo wrapper displays manifest release notes', () => {
  expect(updateNotes({ manifest: { extra: { warehouseUpdate: { notes: 'downloaded notes' } } } })).toBe('downloaded notes');
});
