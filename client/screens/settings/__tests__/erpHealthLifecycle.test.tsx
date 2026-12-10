import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { UiListItem } from '@/components/UiRedesign';
import { BackendApiError, BackendNetworkError, backendJsonRequest } from '@/utils/backendApi';
import { ERP_ACCOUNTS } from '@/utils/erpAccounts';
import SettingsScreen from '../index';
import { readBackupDiagnostic } from '@/utils/backupDiagnostic';
import { listIsolatedWorkDrafts } from '@/utils/workDraftIsolation';

let mockFocused = true;
const mockNavigation = { addListener: () => () => undefined };
const mockRouter = { push: jest.fn(), back: jest.fn() };
const mockAlert = { showError: jest.fn(), close: jest.fn(), AlertComponent: null };
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    require('react').useEffect(() => mockFocused ? effect() : undefined, [effect, mockFocused]),
  useNavigation: () => mockNavigation,
}));
jest.mock('expo-router/react-navigation', () => ({ useIsFocused: () => mockFocused }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/CustomAlert', () => ({ useCustomAlert: () => mockAlert }));
jest.mock('@/utils/toast', () => ({ useToast: () => ({ ToastContainer: () => null }) }));
jest.mock('@/utils/feedback', () => ({ initSoundSetting: jest.fn(), setSoundEnabled: jest.fn(), isSoundEnabled: () => true, subscribeSoundSetting: () => () => undefined }));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/database', () => ({
  STORAGE_KEYS: { SYNC_CONFIG: 'mock-sync-config', SOUND_ENABLED: 'mock-sound' },
  getConfigStats: jest.fn(async () => ({ rules: 0, customFields: 0, inventoryBindings: 0, warehouses: 0 })),
}));
jest.mock('@/utils/workDraftIsolation', () => ({ listIsolatedWorkDrafts: jest.fn(async () => []) }));
jest.mock('@/utils/nasBackup', () => ({}));
jest.mock('@/utils/backupDiagnostic', () => ({ readBackupDiagnostic: jest.fn(async () => null) }));
jest.mock('@/utils/heartbeat', () => ({}));
jest.mock('@/utils/backendApi', () => ({
  ...jest.requireActual('@/utils/backendApi'), buildErpProxyPath: (value: string) => value, backendJsonRequest: jest.fn(),
}));
jest.mock('@/utils/erpAccounts', () => ({
  ERP_ACCOUNTS: [
    { key: 'shanghai-chipmunk', name: '测试上海账套', backendBaseUrl: 'https://shanghai.invalid' },
    { key: 'wuxi-duneng', name: '测试无锡账套', backendBaseUrl: 'https://wuxi.invalid' },
  ],
  isErpAccountAvailable: () => true,
}));
jest.mock('@/utils/syncConnection', () => {
  const snapshot = { status: 'idle', config: null };
  return {
    getSyncConnectionSnapshot: () => snapshot,
    subscribeSyncConnection: () => () => undefined,
    refreshSyncConnection: jest.fn(async () => undefined),
  };
});
jest.mock('@/screens/app-updates', () => ({ OtaUpdatePanel: () => null }));
jest.mock('expo-updates', () => ({}));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-intent-launcher', () => ({}));

const request = jest.mocked(backendJsonRequest);
const networkFailure = () => new BackendNetworkError('https://test.invalid/health', new Error('请求超时（8秒）'));
const advanceTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const listeners = new Set<(state: AppStateStatus) => void>();
let originalAppState: typeof AppState.currentState;
let root: TestRenderer.ReactTestRenderer | undefined;
let testTime = Date.UTC(2026, 10, 17);

const healthy = (account: (typeof ERP_ACCOUNTS)[number]) => ({
  accountKey: account.key,
  success: true,
  appKeyConfigured: true,
  appSecretConfigured: true,
  openTokenConfigured: true,
});

function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<unknown>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

async function appState(state: AppStateStatus) {
  await act(async () => {
    AppState.currentState = state;
    for (const listener of listeners) listener(state);
  });
}

async function mount(updatesOnly = false) {
  await act(async () => { root = TestRenderer.create(<SettingsScreen updatesOnly={updatesOnly} />); });
}

const item = (title: string) => root!.root.findAllByType(UiListItem).find(node => node.props.title === title)!;
const statusSubtitle = () => item('ERP对接').props.subtitle;
const accountSubtitle = (name: string) => {
  const row = item(name);
  return row.findAllByType(Text).find(node => node.props.children === row.props.subtitle)!;
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers().setSystemTime(testTime += 60 * 60 * 1000);
  mockFocused = true;
  originalAppState = AppState.currentState;
  AppState.currentState = 'active';
  request.mockReset();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
    if (event === 'change') listeners.add(listener);
    return { remove: () => { listeners.delete(listener); } };
  });
});

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  listeners.clear();
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('allows a manual check when focus arrives before an active app state', async () => {
  AppState.currentState = 'background';
  request.mockImplementation(() => new Promise(() => undefined));
  await mount();
  expect(statusSubtitle()).toBe('尚未检测服务器配置与凭证状态');
  expect(request).not.toHaveBeenCalled();

  await act(async () => { item('ERP对接').props.onPress(); });
  expect(item('重新检测ERP').props.disabled).toBe(false);
  await act(async () => { item('重新检测ERP').props.onPress(); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(statusSubtitle()).toBe('正在检测服务器配置与凭证状态');
});

it('reruns a pending two-account check on return to the foreground and ignores old responses', async () => {
  const first = ERP_ACCOUNTS.map(() => deferred());
  const resumed = ERP_ACCOUNTS.map(() => deferred());
  [...first, ...resumed].forEach(result => request.mockReturnValueOnce(result.promise));

  AppState.currentState = null;
  await mount();
  expect(statusSubtitle()).toBe('正在检测服务器配置与凭证状态');
  expect(request).toHaveBeenCalledTimes(2);
  ERP_ACCOUNTS.forEach((account, index) => {
    expect(request).toHaveBeenNthCalledWith(index + 1, '/api/erp/health', expect.objectContaining({
      baseUrl: account.backendBaseUrl,
      erpAccountKey: account.key,
      timeoutMs: 8_000,
    }));
  });
  const oldSignals = request.mock.calls.map(([, options]) => options?.signal);
  await appState('active');
  expect(request).toHaveBeenCalledTimes(2);
  expect(oldSignals.every(signal => signal?.aborted === false)).toBe(true);
  await appState('background');
  await appState('active');
  expect(request).toHaveBeenCalledTimes(4);
  expect(oldSignals.every(signal => signal?.aborted)).toBe(true);

  await act(async () => { resumed.forEach((result, index) => result.resolve(healthy(ERP_ACCOUNTS[index]))); });
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
  await act(async () => { first.forEach(result => result.resolve({ success: false })); });
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
});

it('aborts a check on navigation blur and does not probe in the background of another screen', async () => {
  request.mockImplementation(() => new Promise(() => undefined));
  await mount();
  expect(request).toHaveBeenCalledTimes(2);
  const signals = request.mock.calls.map(([, options]) => options?.signal);
  await act(async () => {
    mockFocused = false;
    root!.update(<SettingsScreen />);
  });
  expect(signals.every(signal => signal?.aborted)).toBe(true);

  await appState('background');
  await appState('active');
  expect(request).toHaveBeenCalledTimes(2);
});

it('skips ERP and settings diagnostics on the application-update-only route', async () => {
  jest.mocked(readBackupDiagnostic).mockClear();
  jest.mocked(listIsolatedWorkDrafts).mockClear();
  await mount(true);
  await act(async () => { jest.advanceTimersByTime(1); });
  await appState('background');
  await appState('active');
  expect(request).not.toHaveBeenCalled();
  expect(readBackupDiagnostic).not.toHaveBeenCalled();
  expect(listIsolatedWorkDrafts).not.toHaveBeenCalled();
});

it('keeps the healthy account visible and lets the operator retry after the other account times out', async () => {
  const [first, second] = ERP_ACCOUNTS;
  const slow = deferred();
  request.mockResolvedValueOnce(healthy(first)).mockReturnValueOnce(slow.promise);
  await mount();

  await act(async () => { item('ERP对接').props.onPress(); });
  expect(item(first.name).props.rightText).toBe('正常');
  expect(accountSubtitle(first.name).props.numberOfLines).toBe(1);
  expect(accountSubtitle(second.name).props.numberOfLines).toBe(1);
  expect(statusSubtitle()).toBe('正在检测服务器配置与凭证状态');

  await act(async () => { slow.reject(networkFailure()); });
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：1/2 套正常');
  expect(item(second.name).props.rightText).toBe('异常');
  expect(item(second.name).props.subtitle).toContain('超时');
  expect(accountSubtitle(second.name).props.numberOfLines).toBeUndefined();
  expect(item('重新检测ERP').props.disabled).toBe(false);

  request.mockResolvedValueOnce(healthy(first)).mockResolvedValueOnce(healthy(second));
  await act(async () => { item('重新检测ERP').props.onPress(); });
  expect(request).toHaveBeenCalledTimes(4);
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
  expect(accountSubtitle(second.name).props.numberOfLines).toBe(1);
  await advanceTime(60_000);
  expect(request).toHaveBeenCalledTimes(4);
});

it('shows every maintenance warning in the affected account subtitle', async () => {
  const [first, second] = ERP_ACCOUNTS;
  request.mockResolvedValueOnce({
    ...healthy(first), tokenAutoRefreshEnabled: true, refreshTokenConfigured: true, refreshTokenExpired: true,
    lastTokenRefreshError: 'failed', lastTokenRefreshErrorAt: new Date().toISOString(), messageReady: false,
  }).mockResolvedValueOnce(healthy(second));
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });

  expect(accountSubtitle(first.name).props.children).toBe('配置与凭证可用 · 刷新Token已过期、最近自动续期失败、消息密钥未配置');
  expect(accountSubtitle(first.name).props.numberOfLines).toBeUndefined();
  expect(accountSubtitle(second.name).props.numberOfLines).toBe(1);
});

it('recovers both failed accounts on manual retry in the same app session', async () => {
  request.mockRejectedValue(networkFailure());
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });
  for (const account of ERP_ACCOUNTS) expect(item(account.name).props.rightText).toBe('异常');
  expect(item('重新检测ERP').props.disabled).toBe(false);
  ERP_ACCOUNTS.forEach(account => request.mockResolvedValueOnce(healthy(account)));
  await act(async () => { item('重新检测ERP').props.onPress(); });
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
});

it('recovers on the same page after overnight sleep across two shifts without rechecking a recovered account', async () => {
  const [first, second] = ERP_ACCOUNTS;
  const offline = new Set<string>();
  request.mockImplementation(async (_, options) => {
    const account = ERP_ACCOUNTS.find(value => value.key === options?.erpAccountKey)!;
    if (offline.has(account.key)) throw networkFailure();
    return healthy(account);
  });
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });
  for (let shift = 0; shift < 2; shift++) {
    expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
    request.mockClear();
    await appState('background');
    await advanceTime(12 * 60 * 60 * 1000);
    expect(request).toHaveBeenCalledTimes(0);
    ERP_ACCOUNTS.forEach(account => offline.add(account.key));
    await appState('active');
    expect(request).toHaveBeenCalledTimes(2);
    ERP_ACCOUNTS.forEach(account => expect(item(account.name).props.rightText).toBe('异常'));
    offline.delete(first.key);
    await advanceTime(3_000);
    expect(item(first.name).props.rightText).toBe('正常');
    expect(item(second.name).props.rightText).toBe('异常');
    offline.clear();
    await advanceTime(12_000);
    expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
    expect(request.mock.calls.map(([, options]) => options?.erpAccountKey))
      .toEqual([first.key, second.key, first.key, second.key, second.key]);
  }
});

it('checks both accounts on wake if the system clock moved behind the last successful check', async () => {
  request.mockImplementation(async (_, options) => healthy(ERP_ACCOUNTS.find(account => account.key === options?.erpAccountKey)!));
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });
  await act(async () => { item('重新检测ERP').props.onPress(); });
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
  request.mockClear();
  await appState('background');
  jest.setSystemTime(Date.now() - 60 * 60 * 1000);
  await appState('active');
  expect(request.mock.calls.map(([, options]) => options?.erpAccountKey)).toEqual(ERP_ACCOUNTS.map(account => account.key));
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
});

it.each([429, 502, 503, 504])('retries temporary ERP health HTTP status %i', async status => {
  const [first] = ERP_ACCOUNTS;
  let firstAttempts = 0;
  request.mockImplementation(async (_, options) => {
    const account = ERP_ACCOUNTS.find(value => value.key === options?.erpAccountKey)!;
    if (account.key === first.key && firstAttempts++ === 0) {
      throw new BackendApiError('临时不可用', status, {});
    }
    return healthy(account);
  });
  await mount();
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：1/2 套正常');
  await advanceTime(3_000);
  expect(request).toHaveBeenCalledTimes(3);
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
});

it('honors Retry-After for a temporary ERP health response', async () => {
  const [first] = ERP_ACCOUNTS;
  let firstAttempts = 0;
  request.mockImplementation(async (_, options) => {
    const account = ERP_ACCOUNTS.find(value => value.key === options?.erpAccountKey)!;
    if (account.key === first.key && firstAttempts++ === 0) {
      throw new BackendApiError('稍后重试', 429, {}, 10_000);
    }
    return healthy(account);
  });
  await mount();
  await advanceTime(9_999);
  expect(request).toHaveBeenCalledTimes(2);
  await advanceTime(1);
  expect(request).toHaveBeenCalledTimes(3);
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
});

it('describes the check as configuration and credential status instead of a live ERP query', async () => {
  request.mockImplementation(async (_, options) => healthy(
    ERP_ACCOUNTS.find(account => account.key === options?.erpAccountKey)!
  ));
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });
  expect(item('重新检测ERP').props.subtitle)
    .toBe('仅检查服务器配置与凭证状态，不验证实时畅捷通业务查询');
  expect(statusSubtitle()).toBe('服务器配置与凭证状态：2/2 套正常');
  expect(accountSubtitle(ERP_ACCOUNTS[0].name).props.children).toBe('配置与凭证正常 · 消息正常');
});

it('limits retries when offline and never repeats a server authorization rejection', async () => {
  const [first, second] = ERP_ACCOUNTS;
  request.mockImplementation(async (_, options) => {
    if (options?.erpAccountKey === first.key) throw new BackendApiError('Unauthorized', 401, {});
    throw networkFailure();
  });
  await mount();
  await act(async () => { item('ERP对接').props.onPress(); });
  await advanceTime(24 * 60 * 60 * 1000);
  expect(request.mock.calls.map(([, options]) => options?.erpAccountKey))
    .toEqual([first.key, second.key, second.key, second.key, second.key]);
  expect(item(first.name).props.rightText).toBe('异常');
  expect(item(second.name).props.rightText).toBe('异常');
  expect(item('重新检测ERP').props.disabled).toBe(false);
});

it('cancels delayed retries on lock and navigation away, and refreshes immediately on wake', async () => {
  request.mockRejectedValue(networkFailure());
  await mount();
  await appState('background');
  await advanceTime(60_000);
  expect(request).toHaveBeenCalledTimes(2);
  await appState('active');
  expect(request).toHaveBeenCalledTimes(4);
  await act(async () => {
    mockFocused = false;
    root!.update(<SettingsScreen />);
  });
  await advanceTime(60_000);
  expect(request).toHaveBeenCalledTimes(4);
});
