import TestRenderer, { act } from 'react-test-renderer';
import { AppState, Keyboard, Text, TextInput, TouchableOpacity, Linking, StyleSheet, View, ScrollView } from 'react-native';
import SettingsToolsScreen from '../index';
import { describeBackupDiagnostic, readBackupDiagnostic } from '@/utils/backupDiagnostic';
import { saveSyncConnectionConfig, type SyncConnectionSnapshot } from '@/utils/syncConnection';
import { verifySyncPairingConnection } from '@/utils/syncPairing';

const mockParams = { section: 'sync' };
let mockResume!: () => void;
let mockLeave!: () => void;
const mockBack = jest.fn();
const mockLongDiagnosticValue = 'backup-' + 'long-file-name-'.repeat(30) + '.db';
const savedConfig = { ip: '192.168.1.8', port: '8080', pairingKey: 'test-key' };
let mockSnapshot: SyncConnectionSnapshot;
jest.mock('expo-router', () => ({ useFocusEffect: (fn: () => () => void) => require('react').useEffect(() => {
  mockResume = () => { mockLeave = fn(); };
  mockResume();
  return () => mockLeave();
}, [fn]) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeSearchParams: () => mockParams,
  useSafeRouter: () => ({ back: mockBack, canGoBack: () => true }) }));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/hooks/useHardwareBack', () => ({ useHardwareBack: jest.fn() }));
jest.mock('@/components/WarehouseScanInput', () => ({ WarehouseScanInput: 'Scanner' }));
jest.mock('@/components/SyncPairingCamera', () => ({ SyncPairingCamera: 'Camera' }));
jest.mock('@/utils/syncPairing', () => ({
  ...jest.requireActual('@/utils/syncPairing'), verifySyncPairingConnection: jest.fn(async () => undefined),
}));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('expo-intent-launcher', () => ({ startActivityAsync: jest.fn(async () => { throw Error('unsupported'); }) }));
jest.mock('@/utils/syncConnection', () => ({
  getSyncConnectionSnapshot: () => mockSnapshot, subscribeSyncConnection: () => () => undefined,
  refreshSyncConnection: jest.fn(async () => undefined), saveSyncConnectionConfig: jest.fn(async () => undefined),
}));
jest.mock('@/utils/backupDiagnostic', () => ({ readBackupDiagnostic: jest.fn(), describeBackupDiagnostic: jest.fn(() => ({
  label: '备份异常', latestSuccessText: '2026-11-01 10:00', errors: ['网络错误：' + '详细原因'.repeat(40)],
  rows: [['后台说明', '完整后台信息'], ['后台文件', mockLongDiagnosticValue]],
})) }));

let root: TestRenderer.ReactTestRenderer;
const press = async (label: string) => {
  const button = root.root.findAllByType(TouchableOpacity).find(node => node.props.accessibilityLabel === label ||
    node.findAllByType(Text).some(text => text.props.children === label));
  expect(button).toBeDefined();
  await act(async () => { await button!.props.onPress(); });
};
beforeEach(() => {
  jest.clearAllMocks();
  mockSnapshot = { config: savedConfig, status: 'success' };
  jest.mocked(verifySyncPairingConnection).mockResolvedValue(undefined);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.mocked(readBackupDiagnostic).mockResolvedValue({ foreground: null, background: null, success: null });
});
afterEach(async () => { await act(async () => { root?.unmount(); }); jest.restoreAllMocks(); });

it.each(['sync', 'nas', 'background'])('returns from %s to the existing settings screen', async section => {
  mockParams.section = section;
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('返回设置');
  expect(mockBack).toHaveBeenCalledTimes(1);
});

const code = (key?: string) => JSON.stringify({ type: 'palm-warehouse-sync', v: 1, ip: '192.168.1.9', port: 8080, ...(key ? { key } : {}) });
const syncStatus = () => root.root.findAllByType(Text).map(node => node.props.children)
  .filter(value => ['未配置', '待检测', '检测中', '已连接', '未连接'].includes(value));
it.each([
  [null, 'idle', '未配置'],
  [savedConfig, 'idle', '待检测'],
  [savedConfig, 'testing', '检测中'],
  [savedConfig, 'disconnected', '未连接'],
  [savedConfig, 'error', '未连接'],
] as const)('uses the saved connection status %j / %s as %s', async (config, status, expected) => {
  mockParams.section = 'sync';
  mockSnapshot = { config, status };
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  expect(syncStatus()).toEqual([expected]);
});
it('does not show the saved connection for an edited IP, port or pairing key', async () => {
  mockParams.section = 'sync';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('手动配置');
  const fields = root.root.findAllByType(TextInput);
  expect(syncStatus()).toEqual(['已连接']);
  for (const [index, value, original] of [
    [0, '192.168.1.9', savedConfig.ip], [1, '8081', savedConfig.port], [2, 'new-key', savedConfig.pairingKey],
  ] as const) {
    await act(async () => { fields[index].props.onChangeText(value); });
    expect(syncStatus()).toEqual(['待检测']);
    await act(async () => { fields[index].props.onChangeText(original); });
    expect(syncStatus()).toEqual(['已连接']);
  }
  await act(async () => { fields[0].props.onChangeText(''); });
  expect(syncStatus()).toEqual(['未配置']);
  expect(verifySyncPairingConnection).not.toHaveBeenCalled();
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
});
it('connects a scanner code without carrying over the old pairing key', async () => {
  mockParams.section = 'sync';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await act(async () => { root.root.findByType('Scanner').props.onChangeText(code()); });
  expect(verifySyncPairingConnection).toHaveBeenCalledWith({ ip: '192.168.1.9', port: '8080' });
  expect(saveSyncConnectionConfig).toHaveBeenCalledWith({ ip: '192.168.1.9', port: '8080' });
});
it('does not replace the saved connection if verification fails', async () => {
  mockParams.section = 'sync';
  jest.mocked(verifySyncPairingConnection).mockRejectedValueOnce(Error('配对密钥不匹配'));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await act(async () => { root.root.findByType('Scanner').props.onChangeText(code('new-key')); });
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
  expect(syncStatus()).toEqual(['未连接']);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '配对密钥不匹配')).toBe(true);
  await press('手动配置');
  await act(async () => { root.root.findAllByType(TextInput)[0].props.onChangeText('192.168.1.10'); });
  expect(syncStatus()).toEqual(['待检测']);
});
it('does not reuse an old success after a failed check or hide a later monitor result', async () => {
  mockParams.section = 'sync';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('手动配置');
  jest.mocked(verifySyncPairingConnection).mockRejectedValueOnce(Error('无法连接电脑'));
  await press('检测连接');
  expect(syncStatus()).toEqual(['未连接']);
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
  mockSnapshot = { config: savedConfig, status: 'testing' };
  await act(async () => { root.update(<SettingsToolsScreen />); });
  expect(syncStatus()).toEqual(['检测中']);
  mockSnapshot = { config: savedConfig, status: 'success' };
  await act(async () => { root.update(<SettingsToolsScreen />); });
  expect(syncStatus()).toEqual(['已连接']);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '无法连接电脑')).toBe(false);
});
it('keeps a configuration write failure separate from the connectivity result', async () => {
  mockParams.section = 'sync';
  jest.mocked(saveSyncConnectionConfig).mockRejectedValueOnce(Error('保存失败'));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('手动配置');
  await press('检测连接');
  expect(syncStatus()).toEqual(['已连接']);
  expect(root.root.findAllByType(Text).some(node => node.props.children === '保存失败')).toBe(true);
});
it('waits for a complete scanner frame and does not save after leaving the page', async () => {
  mockParams.section = 'sync';
  let finish!: () => void;
  jest.mocked(verifySyncPairingConnection).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await act(async () => { root.root.findByType('Scanner').props.onChangeText(code().slice(0, 40)); });
  expect(verifySyncPairingConnection).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType('Scanner').props.onChangeText(code()); });
  await act(async () => { root.unmount(); });
  await act(async () => { finish(); });
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
});
it('clears a partial pairing scan when leaving and returning to the settings tool', async () => {
  mockParams.section = 'sync';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  const scanner = () => root!.root.findByType('Scanner');
  await act(async () => { scanner().props.onChangeText(code().slice(0, 40)); });
  expect(scanner().props.value).toBe(code().slice(0, 40));

  await act(async () => { mockLeave(); });
  expect(scanner().props.value).toBe('');
  await act(async () => { mockResume(); });
  expect(scanner().props.value).toBe('');
  expect(verifySyncPairingConnection).not.toHaveBeenCalled();
});
it.each(['first pairing', 'switching computers'])('shows testing and ignores duplicate scans during %s', async scenario => {
  mockParams.section = 'sync';
  if (scenario === 'first pairing') mockSnapshot = { config: null, status: 'idle' };
  let finish!: () => void;
  jest.mocked(verifySyncPairingConnection).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await act(async () => { root.root.findByType('Scanner').props.onChangeText(code('new-key')); root.root.findByType('Scanner').props.onChangeText(code('new-key')); });
  expect(verifySyncPairingConnection).toHaveBeenCalledTimes(1);
  expect(syncStatus()).toEqual(['检测中']);
  await act(async () => { finish(); });
  expect(saveSyncConnectionConfig).toHaveBeenCalledTimes(1);
  await act(async () => { root.root.findByType('Scanner').props.onActionPress(); });
  await act(async () => { root.root.findByType('Camera').props.onScan(code('camera-key')); });
  expect(saveSyncConnectionConfig).toHaveBeenLastCalledWith({ ip: '192.168.1.9', port: '8080', pairingKey: 'camera-key' });
});
it('loads saved pairing key and passes it through connection detection', async () => {
  mockParams.section = 'sync';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('手动配置');
  const fields = root.root.findAllByType(TextInput);
  expect(fields[2].props.secureTextEntry).toBe(true);
  expect(fields[2].props.value).toBe('test-key');
  await act(async () => { fields[0].props.onChangeText('192.168.1.9'); });
  await press('检测连接');
  expect(saveSyncConnectionConfig).toHaveBeenCalledWith({ ip: '192.168.1.9', port: '8080', pairingKey: 'test-key' });
});
it('shows validation beside the manual fields and a connection failure beside the detection button', async () => {
  mockParams.section = 'sync';
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('手动配置');
  const editIp = async (value: string) => {
    await act(async () => {
      root.root.findAllByType(TextInput).find(input => input.props.accessibilityLabel === '电脑 IP')!.props.onChangeText(value);
    });
  };
  const textOrder = () => root.root.findAllByType(Text).map(node => node.props.children);
  const alerts = () => root.root.findAllByType(Text).filter(node => node.props.accessibilityRole === 'alert');
  await editIp('test/ip');
  await press('检测连接');
  const [invalidAddress] = alerts();
  expect(invalidAddress.props.children).toContain('电脑地址');
  expect(textOrder().indexOf(invalidAddress.props.children)).toBeGreaterThan(textOrder().indexOf('端口'));
  expect(textOrder().indexOf(invalidAddress.props.children)).toBeLessThan(textOrder().indexOf('配对密钥（选填）'));
  expect(dismiss).toHaveBeenCalled();
  expect(verifySyncPairingConnection).not.toHaveBeenCalled();
  await editIp('192.168.1.9');
  expect(alerts()).toHaveLength(0);
  jest.mocked(verifySyncPairingConnection).mockRejectedValueOnce(Error('无法连接电脑'));
  await press('检测连接');
  expect(alerts().map(node => node.props.children)).toEqual(['无法连接电脑']);
  expect(syncStatus()).toEqual(['未连接']);
  expect(textOrder().indexOf('无法连接电脑')).toBe(textOrder().indexOf('检测连接') + 1);
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
  await press('检测连接');
  expect(alerts().map(node => node.props.children)).toEqual(['已连接电脑，配置已保存']);
  expect(saveSyncConnectionConfig).toHaveBeenCalledTimes(1);
});
it('shows complete failures before expanding diagnostics and permits refresh after a read failure', async () => {
  mockParams.section = 'nas';
  jest.mocked(readBackupDiagnostic).mockRejectedValueOnce(Error('read failed'));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  expect(root.root.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert')?.props.children)
    .toBe('读取备份状态失败，请点击刷新重试');
  await press('刷新状态');
  expect(root.root.findAllByType(Text).some(node => node.props.accessibilityRole === 'alert')).toBe(false);
  const error = root.root.findAllByType(Text).find(node => String(node.props.children).startsWith('网络错误：'));
  expect(error?.props.numberOfLines).toBeUndefined();
  expect(root.root.findAllByType(Text).some(node => node.props.children === '完整后台信息')).toBe(false);
  await press('查看详细诊断');
  expect(root.root.findAllByType(Text).some(node => node.props.children === '完整后台信息')).toBe(true);
  expect(StyleSheet.flatten(root.root.findByType(ScrollView).props.contentContainerStyle)).toMatchObject({ width: '100%', maxWidth: 448 });
  const fileName = root.root.findAllByType(Text).find(node => node.props.children === mockLongDiagnosticValue);
  expect(fileName?.props.selectable).toBe(true);
  expect(fileName?.props.numberOfLines).toBeUndefined();
  expect(StyleSheet.flatten(fileName?.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
  expect(root.root.findAllByType(View).some(view => StyleSheet.flatten(view.props.style)?.flexDirection === 'row'
    && view.findAllByType(Text).some(text => text.props.children === mockLongDiagnosticValue))).toBe(true);
  await press('收起详细诊断');
  expect(root.root.findAllByType(Text).some(node => node.props.children === mockLongDiagnosticValue)).toBe(false);
});
it('marks the previous NAS result and shows a failed refresh beside the button below the open details', async () => {
  mockParams.section = 'nas';
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('查看详细诊断');
  jest.mocked(readBackupDiagnostic).mockRejectedValueOnce(Error('read failed'));
  await press('刷新状态');
  const textOrder = () => root.root.findAllByType(Text).map(node => node.props.children);
  const alerts = () => root.root.findAllByType(Text).filter(node => node.props.accessibilityRole === 'alert');
  expect(textOrder()).toContain('上次诊断结果：备份异常');
  expect(alerts()).toHaveLength(1);
  const message = alerts()[0].props.children;
  expect(message).toContain('本次刷新失败');
  expect(textOrder().indexOf(message)).toBeGreaterThan(textOrder().indexOf(mockLongDiagnosticValue));
  expect(textOrder().indexOf(message)).toBe(textOrder().indexOf('刷新状态') - 1);
  await press('刷新状态');
  expect(alerts()).toHaveLength(0);
  expect(textOrder()).toEqual(expect.arrayContaining(['备份异常', mockLongDiagnosticValue]));
  expect(textOrder()).not.toContain('上次诊断结果：备份异常');
});
it('keeps the successful manual diagnostic when the initial read fails late', async () => {
  mockParams.section = 'nas';
  let failInitial!: (reason: Error) => void;
  jest.mocked(readBackupDiagnostic).mockImplementationOnce(() => new Promise((_resolve, reject) => { failInitial = reject; }));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  await press('刷新状态');
  await act(async () => { failInitial(Error('late')); });
  expect(root.root.findAllByType(Text).some(node => node.props.children === '备份异常')).toBe(true);
  expect(root.root.findAllByType(Text).some(node => node.props.accessibilityRole === 'alert')).toBe(false);
});

it('shows the pre-update explanation without expanding details and reads the next result while the page is open', async () => {
  const previousState = AppState.currentState;
  jest.useFakeTimers();
  try {
    mockParams.section = 'nas';
    AppState.currentState = 'active';
    const note = '上次后台备份失败于更新前，正在等待下次自动备份。';
    const pending = { label: '等待后台备份', note, errors: [], rows: [], latestSuccessText: '暂无', awaitingResult: true };
    jest.mocked(describeBackupDiagnostic).mockReturnValueOnce(pending)
      .mockReturnValueOnce({ ...pending, label: '今日已备份', note: undefined, awaitingResult: false });
    await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
    const visible = (value: string) => root.root.findAllByType(Text).some(node => node.props.children === value);
    expect(visible(note)).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(visible('今日已备份')).toBe(true);
    expect(visible(note)).toBe(false);
    await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
    expect(readBackupDiagnostic).toHaveBeenCalledTimes(2);
    jest.mocked(describeBackupDiagnostic).mockReturnValueOnce(pending);
    await press('刷新状态');
    await act(async () => { mockLeave(); await jest.advanceTimersByTimeAsync(15_000); });
    expect(readBackupDiagnostic).toHaveBeenCalledTimes(3);
  } finally {
    AppState.currentState = previousState;
    jest.useRealTimers();
  }
});

it('lets a new visit pair immediately and ignores the old verification while the new check is active', async () => {
  mockParams.section = 'sync';
  let finishOld!: () => void;
  let finishNew!: () => void;
  jest.mocked(verifySyncPairingConnection)
    .mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  const scanner = () => root.root.findByType('Scanner');
  await act(async () => { scanner().props.onChangeText(code('old')); });
  await act(async () => { mockLeave(); mockResume(); });
  expect(scanner().props.processing).toBe(false);
  await act(async () => { scanner().props.onChangeText(code('new')); });
  await act(async () => { finishOld(); });
  expect(scanner().props.processing).toBe(true);
  expect(saveSyncConnectionConfig).not.toHaveBeenCalled();
  await act(async () => { finishNew(); });
  expect(saveSyncConnectionConfig).toHaveBeenCalledTimes(1);
  expect(saveSyncConnectionConfig).toHaveBeenCalledWith(expect.objectContaining({ pairingKey: 'new' }));
});
it('opens system app settings as fallback when the battery settings activity is unavailable', async () => {
  mockParams.section = 'background';
  const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  await act(async () => { root = TestRenderer.create(<SettingsToolsScreen />); });
  const button = root.root.findAllByType(TouchableOpacity).find(node => node.findAllByType(Text)
    .some(text => ['打开电池优化设置', '打开应用设置'].includes(text.props.children)));
  await act(async () => { button!.props.onPress(); await Promise.resolve(); await Promise.resolve(); });
  expect(open).toHaveBeenCalledTimes(1);
});
