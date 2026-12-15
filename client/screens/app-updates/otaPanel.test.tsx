import { AnimatedButton } from '@/components/AnimatedButton';
import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import * as Updates from 'expo-updates';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { checkpointDatabaseToDisk } from '@/utils/database';
import { lockForOtaApply } from '@/utils/otaSafety';
import { downloadOtaUpdate, recordRunningUpdate } from '@/utils/otaUpdate';
import { OtaUpdatePanel } from './index';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

jest.mock('expo-updates', () => ({
  __esModule: true,
  useUpdates: jest.fn(),
  isEnabled: true, isEmbeddedLaunch: false, updateId: 'running-old-id', reloadAsync: jest.fn(),
  manifest: { extra: { warehouseUpdate: { notes: '上次更新的说明' } } },
}));
jest.mock('@/utils/database', () => ({ checkpointDatabaseToDisk: jest.fn() }));
jest.mock('@/utils/otaSafety', () => ({ lockForOtaApply: jest.fn(() => jest.fn()) }));
jest.mock('@/utils/otaUpdate', () => ({
  ...jest.requireActual('@/utils/otaUpdate'),
  markOtaReload: async () => undefined,
  downloadOtaUpdate: jest.fn(async () => 'latest'),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light }),
}));
jest.mock('@/components/AnimatedButton', () => ({ AnimatedButton: (props: object) => require('react').createElement(require('react-native').Pressable, props) }));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  jest.mocked(Updates.useUpdates).mockReturnValue({ isUpdatePending: false } as never);
  jest.mocked(lockForOtaApply).mockImplementation(() => jest.fn());
});
afterEach(() => { jest.restoreAllMocks(); });

const release = (updateId: string, notes?: string) => ({
  type: 'new', updateId, manifest: { id: updateId, extra: { warehouseUpdate: { notes } } },
});

async function render() {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => { tree = TestRenderer.create(<OtaUpdatePanel />); });
  return tree;
}
const text = (tree: TestRenderer.ReactTestRenderer) => tree.root.findAllByType(Text).map(node => node.props.children).flat().join(' ');

test('apply is absent until downloaded and active ID remains the running version', async () => {
  const started = '2025-01-02T03:04:05Z';
  await recordRunningUpdate(started);
  const tree = await render();
  expect(text(tree)).not.toContain('立即应用');
  expect(text(tree)).toContain('running-');
  expect(text(tree)).toContain(new Date(started).toLocaleString());
  expect(text(tree)).not.toContain('上次更新的说明');
  expect(text(tree)).not.toContain('应用后将重新加载');
  expect(text(tree)).not.toContain('已是最新版本');
  await act(async () => tree.unmount());
});
test('shows only the active download, then the downloaded notes, and clears them on the next launch', async () => {
  const next = release('new-release', '本次更新的说明');
  const stale = release('stale-pending', '旧待应用包的说明');
  const state = jest.mocked(Updates.useUpdates);
  state.mockReturnValue({ isChecking: true, isUpdatePending: true, downloadedUpdate: stale } as never);
  let tree = await render();
  expect(text(tree)).toContain('正在检查版本');
  expect(text(tree)).not.toMatch(/说明|待应用|立即应用/);
  state.mockReturnValue({ isDownloading: true, isUpdateAvailable: true, availableUpdate: next,
    isUpdatePending: true, downloadedUpdate: stale } as never);
  await act(async () => { tree.update(<OtaUpdatePanel />); });
  expect(text(tree)).toContain('本次更新的说明');
  expect(text(tree)).not.toMatch(/上次更新的说明|旧待应用包的说明|立即应用/);
  state.mockReturnValue({ isUpdatePending: true, downloadedUpdate: next, availableUpdate: stale } as never);
  await act(async () => { tree.update(<OtaUpdatePanel />); });
  expect(text(tree)).toContain('本次更新的说明');
  expect(text(tree)).not.toMatch(/上次更新的说明|旧待应用包的说明/);
  expect(text(tree)).toContain('立即应用');
  await act(async () => { tree.unmount(); });

  jest.replaceProperty(Updates, 'updateId', next.updateId);
  jest.replaceProperty(Updates, 'manifest', next.manifest as never);
  const started = '2025-02-03T04:05:06Z';
  await recordRunningUpdate(started);
  tree = await render();
  expect(text(tree)).toContain('new-rele');
  expect(text(tree)).toContain(new Date(started).toLocaleString());
  expect(text(tree)).not.toMatch(/说明|待应用|立即应用/);
  await act(async () => { tree.unmount(); });
});

test.each([
  undefined,
  release('running-old-id', '上次更新的说明'),
  { ...release('older', '更早的说明'), createdAt: new Date('2025-01-01') },
  { ...release('rollback-id', '撤回说明'), type: 'rollback' },
  release('no-notes'),
])('never falls back to installed notes for an unconfirmed download %#', async availableUpdate => {
  jest.mocked(Updates.useUpdates).mockReturnValue({ isDownloading: true, isUpdateAvailable: true, availableUpdate,
    currentlyRunning: { createdAt: new Date('2025-01-02') } } as never);
  const tree = await render();
  expect(text(tree)).toContain('正在下载更新资源');
  expect(text(tree)).not.toMatch(/说明|立即应用/);
  await act(async () => tree.unmount());
});
test('shows resource download status until the native update is ready to apply', async () => {
  let finish!: (result: 'downloaded') => void;
  jest.mocked(downloadOtaUpdate).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const tree = await render();
  await act(async () => { tree.root.findByType(AnimatedButton).props.onPress(); });
  expect(text(tree)).toContain('正在检查版本');
  expect(text(tree)).not.toContain('上次更新的说明');
  for (const downloadProgress of [0.01, 0.99, 1]) {
    jest.mocked(Updates.useUpdates).mockReturnValue({ isDownloading: true, downloadProgress, isUpdatePending: false } as never);
    await act(async () => { tree.update(<OtaUpdatePanel />); });
    expect(text(tree)).toContain('正在下载更新资源');
    expect(text(tree)).not.toMatch(/%|正在检查版本|已下载，待应用|立即应用/);
  }
  await act(async () => { finish('downloaded'); });
  expect(text(tree)).not.toContain('立即应用');
  jest.mocked(Updates.useUpdates).mockReturnValue({ isDownloading: false, isUpdatePending: true, downloadedUpdate: { type: 'new', updateId: 'new-release' } } as never);
  await act(async () => { tree.update(<OtaUpdatePanel />); });
  expect(text(tree)).toContain('已下载，待应用');
  expect(text(tree)).not.toContain('上次更新的说明');
  expect(text(tree)).toContain('立即应用');
  await act(async () => tree.unmount());
});
test('reports a failed download and allows checking again', async () => {
  jest.mocked(downloadOtaUpdate).mockRejectedValueOnce(new Error('下载热更新超时，请重试。'));
  const tree = await render();
  await act(async () => { tree.root.findByType(AnimatedButton).props.onPress(); });
  expect(text(tree)).toContain('下载热更新超时，请重试。');
  expect(text(tree)).not.toContain('立即应用');
  await act(async () => { tree.root.findByType(AnimatedButton).props.onPress(); });
  expect(text(tree)).toContain('当前已是最新版本');
  expect(text(tree)).not.toMatch(/超时|上次更新的说明/);
  await act(async () => tree.unmount());
});
test('keeps a timed-out native download from showing notes or blocking another check', async () => {
  jest.mocked(Updates.useUpdates).mockReturnValue({
    isDownloading: true, isUpdateAvailable: true, availableUpdate: release('incomplete', '未完成包的说明'),
    isUpdatePending: true, downloadedUpdate: release('older', '旧包的说明'),
  } as never);
  jest.mocked(downloadOtaUpdate).mockRejectedValueOnce(new Error('下载热更新超时，请重试。'));
  const tree = await render();
  await act(async () => { tree.root.findByType(AnimatedButton).props.onPress(); });
  expect(text(tree)).toContain('下载热更新超时');
  expect(text(tree)).not.toMatch(/说明|正在下载|立即应用/);
  expect(tree.root.findByType(AnimatedButton).props.disabled).toBeFalsy();
  await act(async () => tree.unmount());
});

test('does not show another release’s activation time or notes when launched from the APK', async () => {
  await recordRunningUpdate('2025-01-02T03:04:05Z');
  jest.replaceProperty(Updates, 'isEmbeddedLaunch', true);
  const tree = await render();
  expect(text(tree)).toContain('APK 内置版本');
  expect(text(tree)).not.toMatch(/生效时间|说明|立即应用/);
  await act(async () => tree.unmount());
});
test('already applied ID cannot expose another apply button despite native pending flag', async () => {
  jest.mocked(Updates.useUpdates).mockReturnValue({ isUpdatePending: true, downloadedUpdate: { type: 'new', updateId: 'running-old-id' } } as never);
  const tree = await render();
  expect(text(tree)).not.toContain('立即应用');
  expect(text(tree)).not.toContain('已下载，待应用');
  await act(async () => tree.unmount());
});
test('apply waits for database checkpoint before reload', async () => {
  jest.mocked(Updates.useUpdates).mockReturnValue({ isUpdatePending: true, downloadedUpdate: { type: 'new', updateId: 'new-release', manifest: { id: 'new-release' } } } as never);
  let resolve!: () => void;
  jest.mocked(checkpointDatabaseToDisk).mockImplementation(() => new Promise<void>(done => { resolve = done; }));
  const tree = await render();
  await act(async () => { tree.root.findAllByType(AnimatedButton)[1].props.onPress(); });
  expect(Updates.reloadAsync).not.toHaveBeenCalled();
  expect(text(tree)).toContain('正在保存数据并应用更新');
  expect(text(tree)).not.toMatch(/已下载，待应用|上次更新的说明/);
  await act(async () => resolve());
  expect(Updates.reloadAsync).toHaveBeenCalledTimes(1);
  await act(async () => tree.unmount());
});
test('active submissions block reload and display the complete reason', async () => {
  jest.mocked(Updates.useUpdates).mockReturnValue({ isUpdatePending: true, downloadedUpdate: { type: 'new', updateId: 'new-release', manifest: { id: 'new-release' } } } as never);
  jest.mocked(lockForOtaApply).mockImplementation(() => { throw new Error('正在提交打印，请稍后应用'); });
  const tree = await render();
  await act(async () => { tree.root.findAllByType(AnimatedButton)[1].props.onPress(); });
  expect(Updates.reloadAsync).not.toHaveBeenCalled();
  expect(text(tree)).toContain('正在提交打印，请稍后应用');
  await act(async () => tree.unmount());
});
