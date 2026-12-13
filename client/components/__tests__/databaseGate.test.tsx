import TestRenderer, { act } from 'react-test-renderer';
import { ActivityIndicator, AppState, Platform, Text, TouchableOpacity, type AppStateStatus } from 'react-native';
import { getDocumentAsync } from 'expo-document-picker';
import { Stack } from 'expo-router';
import RootLayout from '@/app/_layout';
import { OtaStartup } from '@/components/OtaStartup';
import {
  checkpointDatabaseInBackground,
  ensureDatabaseConnectionReady,
  importDatabaseFile,
  initDatabase,
} from '@/utils/database';
import { maybeRunAutoNasBackup } from '@/utils/autoNasBackup';
import { resumeFeedbackAfterAppActive } from '@/utils/feedback';

jest.mock('../../global.css', () => ({}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
// OTA native behavior is tested in OtaStartup.test.tsx; here only verify its gate.
jest.mock('@/components/OtaStartup', () => ({ OtaStartup: jest.fn(() => null) }));
jest.mock('expo-router', () => ({
  Stack: Object.assign(
    jest.fn(({ children }: { children: import('react').ReactNode }) => children),
    { Screen: jest.fn(() => null) },
  ),
}));
jest.mock('expo-splash-screen', () => ({
  setOptions: jest.fn(),
  preventAutoHideAsync: jest.fn(async () => undefined),
  hideAsync: jest.fn(async () => undefined),
}));
jest.mock('@/components/Provider', () => ({
  Provider: ({ children }: { children: import('react').ReactNode }) => children,
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light }),
}));
jest.mock('@/utils/database', () => ({
  initDatabase: jest.fn(),
  importDatabaseFile: jest.fn(),
  checkpointDatabaseInBackground: jest.fn(async () => undefined),
  ensureDatabaseConnectionReady: jest.fn(async () => undefined),
}));
jest.mock('@/utils/feedback', () => ({
  initSoundSetting: jest.fn(async () => undefined),
  pauseFeedbackForAppInactive: jest.fn(async () => undefined),
  resumeFeedbackAfterAppActive: jest.fn(async () => undefined),
}));
jest.mock('@/utils/autoNasBackup', () => ({
  AUTO_NAS_BACKUP_CHECK_INTERVAL_MS: 60_000,
  maybeRunAutoNasBackup: jest.fn(async () => ({ status: 'skipped', reason: 'not-due' })),
}));
jest.mock('@/utils/syncConnection', () => ({ setSyncConnectionActive: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

let renderer: TestRenderer.ReactTestRenderer | undefined;
let previousAppState: typeof AppState.currentState;
const listeners = new Set<(state: AppStateStatus) => void>();
const initialize = jest.mocked(initDatabase);
const pickDocument = jest.mocked(getDocumentAsync);
const importBackup = jest.mocked(importDatabaseFile);
const asset = { name: '仓库备份.db', uri: 'file:///cache/warehouse.db' };
const hasText = (value: string) => renderer!.root.findAllByType(Text)
  .some(node => node.props.children === value);
const press = async (text: string) => {
  const button = renderer!.root.findAllByType(TouchableOpacity).find(node =>
    node.findAllByType(Text).some(label => label.props.children === text));
  expect(button).toBeDefined();
  await act(async () => { button!.props.onPress(); });
};
const pressRetry = () => press('重试初始化');
const mountAndInitialize = async () => {
  await act(async () => { renderer = TestRenderer.create(<RootLayout />); });
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
};
const expectDatabaseLifecycleInactive = () => {
  expect(OtaStartup).not.toHaveBeenCalled();
  expect(AppState.addEventListener).not.toHaveBeenCalled();
  expect(listeners.size).toBe(0);
  expect(ensureDatabaseConnectionReady).not.toHaveBeenCalled();
  expect(checkpointDatabaseInBackground).not.toHaveBeenCalled();
  expect(maybeRunAutoNasBackup).not.toHaveBeenCalled();
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers();
  jest.clearAllMocks();
  initialize.mockReset().mockResolvedValue(undefined);
  pickDocument.mockReset().mockResolvedValue({ canceled: true, assets: null });
  importBackup.mockReset();
  previousAppState = AppState.currentState;
  AppState.currentState = 'active';
  listeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.add(listener);
    return { remove: () => { listeners.delete(listener); } };
  });
});

afterEach(async () => {
  if (renderer) await act(async () => { renderer!.unmount(); });
  renderer = undefined;
  AppState.currentState = previousAppState;
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

it('starts a new initialization after a native lock error and keeps database lifecycle work gated until retry succeeds', async () => {
  const retry = deferred();
  const lockMessage = 'NativeStatement.finalizeAsync: database is locked';
  initialize.mockRejectedValueOnce(new Error(lockMessage)).mockReturnValueOnce(retry.promise);

  await mountAndInitialize();
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(hasText('数据库初始化失败')).toBe(true);
  expect(hasText(lockMessage)).toBe(true);
  expect(renderer!.root.findAllByType(Stack)).toHaveLength(0);
  expectDatabaseLifecycleInactive();

  await pressRetry();
  expect(initialize).toHaveBeenCalledTimes(2);
  expect(hasText('正在初始化数据库')).toBe(true);
  expect(hasText(lockMessage)).toBe(false);
  expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(1);
  expect(renderer!.root.findAllByType(TouchableOpacity)).toHaveLength(0);
  expect(renderer!.root.findAllByType(Stack)).toHaveLength(0);

  await act(async () => { await jest.advanceTimersByTimeAsync(120_000); });
  expectDatabaseLifecycleInactive();
  expect(initialize).toHaveBeenCalledTimes(2);

  await act(async () => { retry.resolve(); });
  expect(renderer!.root.findAllByType(Stack)).toHaveLength(1);
  expect(hasText('数据库初始化失败')).toBe(false);
  expect(renderer!.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(1);
  expect(maybeRunAutoNasBackup).toHaveBeenCalledWith('app-ready');
  expect(OtaStartup).toHaveBeenCalled();
});

it('checks backup on resume without waiting for sound initialization to finish', async () => {
  await mountAndInitialize();
  const sound = deferred();
  jest.mocked(resumeFeedbackAfterAppActive).mockReturnValueOnce(sound.promise);
  try {
    await act(async () => { listeners.forEach(listener => listener('background')); });
    await act(async () => { listeners.forEach(listener => listener('active')); });
    expect(resumeFeedbackAfterAppActive).toHaveBeenCalledTimes(1);
    expect(maybeRunAutoNasBackup).toHaveBeenCalledWith('app-active');
  } finally {
    sound.resolve();
  }
});

it('keeps retry available after another initialization failure and admits the app on a later success', async () => {
  initialize
    .mockRejectedValueOnce(new Error('first database lock'))
    .mockRejectedValueOnce(new Error('second database lock'));

  await mountAndInitialize();
  await pressRetry();
  expect(initialize).toHaveBeenCalledTimes(2);
  expect(hasText('数据库初始化失败')).toBe(true);
  expect(hasText('second database lock')).toBe(true);
  expect(hasText('first database lock')).toBe(false);
  expectDatabaseLifecycleInactive();

  await pressRetry();
  expect(initialize).toHaveBeenCalledTimes(3);
  expect(renderer!.root.findAllByType(Stack)).toHaveLength(1);
  expect(hasText('重试初始化')).toBe(false);
  expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
});

it('requires confirmation before replacing the database and opens the app after startup recovery', async () => {
  initialize.mockRejectedValueOnce(new Error('数据库损坏'));
  pickDocument.mockResolvedValue({ canceled: false, assets: [asset] });
  let completeRestore!: (result: Awaited<ReturnType<typeof importDatabaseFile>>) => void;
  importBackup.mockReturnValue(new Promise(resolve => { completeRestore = resolve; }));

  await mountAndInitialize();
  await press('从备份恢复');
  expect(hasText(asset.name)).toBe(true);
  expect(importBackup).not.toHaveBeenCalled();
  await press('确认恢复');
  expect(importBackup).toHaveBeenCalledWith(asset, { recoverAtStartup: true });
  expect(hasText('正在恢复数据库')).toBe(true);
  expect(renderer!.root.findAllByType(TouchableOpacity)).toHaveLength(0);
  expectDatabaseLifecycleInactive();

  await act(async () => { completeRestore({ success: true, message: '数据库已恢复', needRestart: false }); });
  expect(initialize).toHaveBeenCalledTimes(2);
  expect(renderer!.root.findAllByType(Stack)).toHaveLength(1);
  expect(OtaStartup).toHaveBeenCalled();
});

it('allows cancellation, reports an invalid backup and leaves startup actions available', async () => {
  initialize.mockRejectedValueOnce(new Error('数据库损坏'));
  pickDocument.mockResolvedValue({ canceled: false, assets: [asset] });
  importBackup.mockResolvedValue({ success: false, message: '数据库表 入库记录 缺少字段: warehouse_name' });

  await mountAndInitialize();
  await press('从备份恢复');
  await press('取消');
  expect(hasText(asset.name)).toBe(false);
  expect(importBackup).not.toHaveBeenCalled();

  await press('从备份恢复');
  await press('确认恢复');
  expect(hasText('数据库表 入库记录 缺少字段: warehouse_name')).toBe(true);
  expect(hasText('从备份恢复')).toBe(true);
  expect(hasText('重试初始化')).toBe(true);
  expectDatabaseLifecycleInactive();
});

it('continues to offer only initialization retry on Web', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  initialize.mockRejectedValueOnce(new Error('初始化失败'));

  await mountAndInitialize();
  expect(hasText('重试初始化')).toBe(true);
  expect(hasText('从备份恢复')).toBe(false);
});
