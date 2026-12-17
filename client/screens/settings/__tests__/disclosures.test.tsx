import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Dimensions, StyleSheet, ScrollView, Text, TouchableOpacity, type AppStateStatus } from 'react-native';
import SettingsScreen from '../index';
import { AnimatedButton } from '@/components/AnimatedButton';
import { Colors, getStatusTextColors } from '@/constants/theme';
import type { SyncConnectionSnapshot } from '@/utils/syncConnection';
import { UiListItem } from '@/components/UiRedesign';
import { MotionCollapse } from '@/components/AppMotion';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalActions } from '@/components/AppModalActions';
import type { AlertButtonType } from '@/components/CustomAlert';
import { importBackupData, importDatabaseFile, isBackupDataShape } from '@/utils/database';
import { listIsolatedWorkDrafts } from '@/utils/workDraftIsolation';
import { reloadAsync } from 'expo-updates';
import { getDocumentAsync } from 'expo-document-picker';
import { readAsStringAsync } from 'expo-file-system/legacy';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { createRealtimeDatabaseBackupFile, uploadDatabaseBackupToNas } from '@/utils/nasBackup';
import { readBackupDiagnostic } from '@/utils/backupDiagnostic';
import { feedbackBackupResult, setSoundEnabled } from '@/utils/feedback';

// Keep the actual settings groups and shared disclosure/button components.
// Stub navigation without starting native storage and network checks.
let mockBlurListener: (() => void) | undefined;
let mockFocused = true;
const mockNavigation = {
  addListener: (event: string, listener: () => void) => {
    if (event === 'blur') mockBlurListener = listener;
    return () => { mockBlurListener = undefined; };
  },
};
jest.mock('expo-router', () => ({
  useFocusEffect: (effect: () => void | (() => void)) =>
    require('react').useEffect(() => mockFocused ? effect() : undefined, [effect, mockFocused]),
  useNavigation: () => mockNavigation,
}));
jest.mock('expo-router/react-navigation', () => ({ useIsFocused: () => mockFocused }));
const mockPush = jest.fn();
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => ({ push: mockPush }) }));
let mockDarkTheme = false;
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({
  theme: require('@/constants/theme').Colors[mockDarkTheme ? 'dark' : 'light'], isDark: mockDarkTheme,
}) }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
const mockShowAlert = jest.fn((_title: string, _message: string, _buttons: AlertButtonType[]) => undefined);
const mockShowConfirm = jest.fn((_title: string, _message: string, _onConfirm: () => Promise<void>) => undefined);
const mockCloseAlert = jest.fn();
const mockShowError = jest.fn();
const mockShowSuccess = jest.fn();
jest.mock('@/components/CustomAlert', () => ({ useCustomAlert: () => ({
  showAlert: mockShowAlert, showConfirm: mockShowConfirm, showError: mockShowError, showSuccess: mockShowSuccess, close: mockCloseAlert, AlertComponent: null,
}) }));
jest.mock('@/utils/feedback', () => ({ feedbackBackupResult: jest.fn(), initSoundSetting: jest.fn(), setSoundEnabled: jest.fn(), isSoundEnabled: () => true, subscribeSoundSetting: () => () => undefined }));
jest.mock('@/utils/database', () => ({
  STORAGE_KEYS: { SYNC_CONFIG: 'sync-config' }, importDatabaseFile: jest.fn(),
  importBackupData: jest.fn(), isBackupDataShape: jest.fn(),
  getConfigStats: async () => ({ rules: 0, inventoryBindings: 0, customFields: 0, warehouses: 0 }),
}));
jest.mock('@/utils/workDraftIsolation', () => ({
  listIsolatedWorkDrafts: jest.fn(async () => [{
    id: 'draft-1', createdAt: '2026-11-27T10:00:00.000Z', databaseFileName: 'snapshot.db', entries: [], lateEntries: [],
  }]),
}));
jest.mock('@/utils/nasBackup', () => ({ createRealtimeDatabaseBackupFile: jest.fn(), uploadDatabaseBackupToNas: jest.fn() }));
jest.mock('@/utils/backupDiagnostic', () => ({
  readBackupDiagnostic: jest.fn(async () => ({ foreground: null, background: null, success: null })),
  describeBackupDiagnostic: () => ({ label: '暂无成功记录' }),
}));
jest.mock('@/utils/heartbeat', () => ({}));
jest.mock('@/utils/backendApi', () => ({ buildErpProxyPath: (value: string) => value }));
jest.mock('@/utils/erpAccounts', () => ({
  ERP_ACCOUNTS: [{ key: 'shanghai-chipmunk', name: '测试账套' }],
  isErpAccountAvailable: () => false,
}));
let mockSyncSnapshot: SyncConnectionSnapshot;
jest.mock('@/utils/syncConnection', () => ({
  getSyncConnectionSnapshot: () => mockSyncSnapshot, subscribeSyncConnection: () => () => undefined, refreshSyncConnection: jest.fn(),
}));
jest.mock('expo-updates', () => ({ reloadAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({ readAsStringAsync: jest.fn(), EncodingType: { UTF8: 'utf8' } }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }));
jest.mock('expo-intent-launcher', () => ({}));

let root: TestRenderer.ReactTestRenderer | undefined;
const initialAppState = AppState.currentState;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers();
  jest.clearAllMocks();
  AppState.currentState = 'active';
  mockFocused = true;
  mockSyncSnapshot = { config: null, status: 'idle' };
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  AppState.currentState = initialAppState;
  jest.useRealTimers();
});

const item = (title: string) => root!.root.findAllByType(UiListItem).find(node => node.props.title === title)!;
const press = (title: string) => item(title).findByType(TouchableOpacity).props.onPress();
const textVisible = (text: string) => root!.root.findAllByType(Text).some(node => node.props.children === text);

const syncConfig = { ip: '192.0.2.1', port: '8080' };
const syncColors = getStatusTextColors(Colors.light);
it.each([
  [null, 'idle', '未配置', Colors.light.textSecondary],
  [syncConfig, 'idle', '待检测', Colors.light.textSecondary],
  [syncConfig, 'testing', '检测中', syncColors.warning],
  [syncConfig, 'success', '已连接', syncColors.success],
  [syncConfig, 'disconnected', '未连接', syncColors.error],
  [syncConfig, 'error', '未连接', syncColors.error],
] as const)('shows sync assistant %j / %s as %s in settings', async (config, status, rightText, color) => {
  mockSyncSnapshot = { config, status };
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  expect(item('同步助手').props).toMatchObject({ rightText, color });
});

const confirmManualBackup = async () => {
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { press('备份与恢复'); });
  await act(async () => { await press('备份数据库'); });
  expect(createRealtimeDatabaseBackupFile).not.toHaveBeenCalled();
  expect(feedbackBackupResult).not.toHaveBeenCalled();
  await act(async () => { await mockShowConfirm.mock.lastCall![2](); });
};

it.each([
  [true, 'opened', 'success', '分享窗口已打开。如已另存，请到所选位置核对文件。'],
  [false, 'opened', 'warning', '分享窗口已打开。如已另存，请到所选位置核对文件。'],
  [true, 'failed', 'warning', '文件分享失败：分享被中断'],
  [false, 'failed', 'error', '文件分享失败：分享被中断'],
  [true, 'unavailable', 'warning', '本机不支持文件分享。'],
  [false, 'unavailable', 'error', '本机不支持文件分享。'],
  [true, 'probe-failed', 'warning', '文件分享失败：分享服务异常'],
] as const)('reports manual NAS receipt %s independently of sharing %s', async (uploaded, sharing, icon, shareMessage) => {
  const localFilePath = 'file:///app/backups/local.db';
  jest.mocked(createRealtimeDatabaseBackupFile).mockResolvedValueOnce({ localFilePath });
  if (uploaded) {
    jest.mocked(uploadDatabaseBackupToNas).mockResolvedValueOnce({ fileName: 'NAS-01.db', remoteUrl: 'https://nas.test/backup/NAS-01.db' });
  } else {
    jest.mocked(uploadDatabaseBackupToNas).mockRejectedValueOnce(new Error('网络断开'));
  }
  if (sharing === 'probe-failed') {
    jest.mocked(isAvailableAsync).mockRejectedValueOnce(new Error('分享服务异常'));
  } else {
    jest.mocked(isAvailableAsync).mockResolvedValueOnce(sharing !== 'unavailable');
  }
  if (sharing === 'failed') jest.mocked(shareAsync).mockRejectedValueOnce(new Error('分享被中断'));
  if (sharing === 'opened') jest.mocked(shareAsync).mockResolvedValueOnce(undefined);

  await confirmManualBackup();

  expect(jest.mocked(feedbackBackupResult).mock.calls).toEqual([[uploaded ? 'uploaded' : 'localOnly']]);
  expect(uploadDatabaseBackupToNas).toHaveBeenCalledWith(localFilePath, { source: 'manual-export' });
  expect(shareAsync).toHaveBeenCalledTimes(sharing === 'failed' || sharing === 'opened' ? 1 : 0);
  const nasMessage = uploaded ? '已备份到 NAS：NAS-01.db' : 'NAS 备份失败：网络断开';
  expect(mockShowAlert).toHaveBeenLastCalledWith('数据库备份结果',
    `${nasMessage}\n\n应用内副本已生成。${shareMessage}`, [{ text: '确定' }], icon);
});

it('keeps an unsuccessful snapshot out of the NAS and share flows', async () => {
  jest.mocked(createRealtimeDatabaseBackupFile).mockRejectedValueOnce(new Error('快照失败'));
  await confirmManualBackup();
  expect(mockShowError).toHaveBeenCalledWith('快照失败');
  expect(jest.mocked(feedbackBackupResult).mock.calls).toEqual([['failed']]);
  expect(uploadDatabaseBackupToNas).not.toHaveBeenCalled();
  expect(isAvailableAsync).not.toHaveBeenCalled();
});

it.each(['resumed', 'left', 'expired'] as const)('only announces a share receipt on a fresh return to settings (%s)', async mode => {
  const subscribe = AppState.addEventListener;
  const listeners = new Set<(state: AppStateStatus) => void>();
  AppState.addEventListener = (event, listener) => {
    if (event === 'change') listeners.add(listener);
    return { remove: () => { listeners.delete(listener); } };
  };
  const change = (state: AppStateStatus) => {
    AppState.currentState = state;
    listeners.forEach(listener => listener(state));
  };
  try {
    jest.mocked(createRealtimeDatabaseBackupFile).mockResolvedValueOnce({ localFilePath: 'file:///test.db' });
    jest.mocked(uploadDatabaseBackupToNas).mockRejectedValueOnce(Error('离线'));
    jest.mocked(isAvailableAsync).mockResolvedValueOnce(true);
    jest.mocked(shareAsync).mockImplementationOnce(async () => { change('background'); });
    await confirmManualBackup();
    expect(feedbackBackupResult).not.toHaveBeenCalled();
    await act(async () => {
      if (mode === 'left') mockBlurListener!();
      if (mode === 'expired') jest.advanceTimersByTime(6000);
      change('active');
    });
    await act(async () => { change('background'); change('active'); });
    expect(jest.mocked(feedbackBackupResult).mock.calls).toEqual(mode === 'resumed' ? [['localOnly']] : []);
  } finally {
    AppState.addEventListener = subscribe;
  }
});

it('tells the operator when a sound change could not be saved', async () => {
  jest.mocked(setSoundEnabled).mockImplementationOnce(async (_enabled, onSaveError) => { onSaveError?.(); });
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { press('作业与物料'); });
  await act(async () => { item('操作提示音').props.onSwitchChange(false); });
  expect(mockShowError).toHaveBeenCalledWith('操作提示音设置未保存，请重试');
});

it('keeps manual restart instructions inside the mandatory dialog when restarting fails', async () => {
  const asset = { uri: 'file:///cache/selected-file', name: 'snapshot.db' };
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [asset] });
  jest.mocked(importDatabaseFile).mockResolvedValueOnce({ success: true, message: '', needRestart: true, missingPortableSettings: true });
  jest.mocked(reloadAsync).mockRejectedValueOnce(Error('unavailable'));
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { press('备份与恢复'); });
  await act(async () => { await press('恢复数据库'); });
  expect(mockShowAlert).toHaveBeenLastCalledWith('确认恢复数据库', expect.stringContaining('snapshot.db'), expect.any(Array), 'error');
  expect(importDatabaseFile).not.toHaveBeenCalled();
  const actions = mockShowAlert.mock.calls.at(-1)![2];
  await act(async () => { await actions.find(action => action.text === '导入')!.onPress!(); });
  const restart = () => root!.root.findAllByType(AppModalCard).find(card => card.props.title === '需要重启应用')!;
  expect(restart().props.subtitle).toContain('这份旧数据库未包含');
  await act(async () => { await restart().findByType(AppModalActions).props.onPrimaryPress(); });
  expect(restart().props.subtitle).toContain('从最近任务中关闭掌上仓库');
  expect(restart().props.onClose).toBeUndefined();
  expect(importDatabaseFile).toHaveBeenCalledTimes(1);
  expect(importDatabaseFile).toHaveBeenCalledWith(asset);
});

it('uses the database restore entry to import old JSON without replacing business data', async () => {
  const backup = { rules: [], customFields: [], warehouses: [], soundEnabled: false };
  const asset = { uri: 'file:///cache/selected-file', name: '配置备份.JSON' };
  jest.mocked(getDocumentAsync).mockResolvedValueOnce({ canceled: false, assets: [asset] });
  jest.mocked(readAsStringAsync).mockResolvedValueOnce(JSON.stringify(backup));
  jest.mocked(isBackupDataShape).mockReturnValueOnce(true);
  jest.mocked(importBackupData).mockResolvedValueOnce({ success: true, message: '' });
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { press('备份与恢复'); });
  expect(item('备份数据库')).toBeDefined();
  expect(item('备份配置')).toBeUndefined();
  expect(item('恢复配置')).toBeUndefined();
  await act(async () => { await press('恢复数据库'); });
  expect(mockShowAlert).toHaveBeenLastCalledWith('导入旧配置文件', expect.stringContaining('业务记录会保留'), expect.any(Array), 'error');
  expect(importBackupData).not.toHaveBeenCalled();
  const actions = mockShowAlert.mock.calls.at(-1)![2];
  await act(async () => { await actions.find(action => action.text === '导入')!.onPress!(); });
  expect(importBackupData).toHaveBeenCalledWith(backup);
  expect(importDatabaseFile).not.toHaveBeenCalled();
  expect(mockShowSuccess).toHaveBeenCalledWith(expect.stringContaining('旧配置已恢复'));
});

it('opens every settings group immediately, including after repeated cross-group and batched presses', async () => {
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  const titles = ['作业与物料', 'ERP对接', '扫码规则', '备份与恢复', '关于掌上仓库'];
  for (let round = 0; round < 5; round++) {
    for (const title of titles) {
      await act(async () => { press(title); });
      expect(item(title).props.expanded).toBe(true);
      const disclosures = root!.root.findAllByType(MotionCollapse).filter(node => node.props.open);
      expect(disclosures).toHaveLength(1);
      expect(disclosures[0].findAllByType(Text).length).toBeGreaterThan(0);
      await act(async () => { press(title); });
      expect(root!.root.findAllByType(MotionCollapse).every(node => !node.props.open)).toBe(true);
    }
  }
  // Do not advance timers or complete animations between presses.
  await act(async () => { for (let i = 0; i < 21; i++) press('扫码规则'); });
  expect(textVisible('解析规则')).toBe(true);
  expect(textVisible('前缀配置')).toBe(false);
  await act(async () => { press('解析规则'); });
  expect(mockPush).toHaveBeenCalledWith('/rules');
  await act(async () => { press('作业与物料'); });
  expect(textVisible('解析规则')).toBe(false);
  expect(textVisible('物料绑定')).toBe(true);
  await act(async () => { press('物料绑定'); });
  expect(mockPush).toHaveBeenCalledWith('/inventory-binding');
  await act(async () => { press('内部标签管理'); });
  expect(mockPush).toHaveBeenCalledWith('/internal-labels');
});

it('closes the restore-copy dialog when leaving settings so it does not reopen on return', async () => {
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { jest.advanceTimersByTime(1); });
  await act(async () => { press('备份与恢复'); });
  await act(async () => { press('恢复前作业副本'); });
  expect(root!.root.findAllByType(AppModalCard).some(card => card.props.title === '恢复前作业副本')).toBe(true);

  await act(async () => { mockBlurListener!(); mockFocused = false; root!.update(<SettingsScreen />); });
  const restoreDialog = () => root!.root.findAllByType(AppModal).find(modal => modal.props.visible);
  expect(restoreDialog()).toBeUndefined();
  expect(mockCloseAlert).toHaveBeenCalled();

  await act(async () => { mockFocused = true; root!.update(<SettingsScreen />); });
  expect(restoreDialog()).toBeUndefined();
  expect(listIsolatedWorkDrafts).toHaveBeenCalled();
});

it('restores the group and scroll offset after a child route, and resets both on a fresh tab visit', async () => {
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  const scrollTo = jest.spyOn(root!.root.findByType(ScrollView).instance as ScrollView, 'scrollTo')
    .mockImplementation(() => undefined);
  await act(async () => { press('作业与物料'); });
  expect(textVisible('物料绑定')).toBe(true);

  await act(async () => { root!.update(<SettingsScreen />); });
  expect(item('作业与物料').props.expanded).toBe(true);

  await act(async () => { press('物料绑定'); });
  expect(mockBlurListener).toBeDefined();
  await act(async () => {
    root!.root.findByType(ScrollView).props.onScroll({ nativeEvent: { contentOffset: { y: 240 } } });
    mockBlurListener!(); mockFocused = false; root!.update(<SettingsScreen />);
  });
  await act(async () => { mockFocused = true; root!.update(<SettingsScreen />); });
  await act(async () => { jest.advanceTimersByTime(32); });
  expect(textVisible('物料绑定')).toBe(true);
  expect(scrollTo).toHaveBeenCalledWith({ y: 240, animated: false });
  await act(async () => { mockBlurListener!(); mockFocused = false; root!.update(<SettingsScreen tabSelected={false} />); });
  await act(async () => { mockFocused = true; root!.update(<SettingsScreen tabSelected />); await Promise.resolve(); });
  await act(async () => { jest.advanceTimersByTime(32); });
  expect(textVisible('物料绑定')).toBe(false);
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  scrollTo.mockRestore();
});

it('shows a NAS diagnostic read failure and clears it after a successful return visit', async () => {
  jest.mocked(readBackupDiagnostic).mockRejectedValueOnce(Error('unavailable'));
  await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
  await act(async () => { jest.advanceTimersByTime(1); press('备份与恢复'); });
  expect(item('NAS 备份诊断').props.rightText).toBe('读取失败');
  await act(async () => { mockBlurListener!(); mockFocused = false; root!.update(<SettingsScreen />); });
  await act(async () => { mockFocused = true; root!.update(<SettingsScreen />); });
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(item('NAS 备份诊断').props.rightText).toBe('暂无成功记录');
});

it('shares menu styles when a settings group opens and refreshes them with the viewport or theme', async () => {
  const window = Dimensions.get('window');
  const screen = Dimensions.get('screen');
  const narrow = { width: 320, height: 641, scale: 1, fontScale: 1 };
  const wide = { ...narrow, width: 768, height: 1024 };
  const setSize = (viewport: typeof narrow) => Dimensions.set({ window: viewport, screen: viewport });
  const factory = jest.spyOn(StyleSheet, 'create');
  const menuBuilds = () => factory.mock.calls.filter(([styles]) =>
    'section' in styles && 'pageHeader' in styles && 'iconBox' in styles).length;
  const menuStyle = () => StyleSheet.flatten(item('作业与物料').findByType(AnimatedButton).props.style);
  try {
    setSize(narrow);
    await act(async () => { root = TestRenderer.create(<SettingsScreen />); });
    const narrowStyle = menuStyle();
    expect(menuBuilds()).toBe(1);
    factory.mockClear();
    await act(async () => { press('扫码规则'); });
    expect(textVisible('解析规则')).toBe(true);
    expect(menuBuilds()).toBe(0);
    for (const size of [wide, { ...wide, height: 400 }, { ...wide, height: 400, fontScale: 1.3 },
      { ...wide, height: 400, fontScale: 1.3, scale: 2 }, narrow]) {
      factory.mockClear();
      await act(async () => { setSize(size); });
      expect(menuBuilds()).toBe(1);
      if (size === wide) expect(menuStyle().paddingHorizontal).toBeGreaterThan(narrowStyle.paddingHorizontal);
    }
    expect(menuStyle()).toEqual(narrowStyle);
    factory.mockClear();
    mockDarkTheme = true;
    await act(async () => { root!.update(<SettingsScreen />); });
    expect(menuBuilds()).toBe(1);
    expect(menuStyle().backgroundColor).toBe(Colors.dark.backgroundDefault);
  } finally {
    factory.mockRestore();
    mockDarkTheme = false;
    await act(async () => { Dimensions.set({ window, screen }); });
  }
});
