import TestRenderer, { act } from 'react-test-renderer';
import { Dimensions, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import WarehouseManagementScreen from '../index';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppModalActions } from '@/components/AppModalActions';
import { AnimatedButton } from '@/components/AnimatedButton';
import { AppIcon } from '@/components/AppIcon';
import * as database from '@/utils/database';

jest.mock('@/utils/feedback', () => ({ feedbackDeleted: jest.fn() }));
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => ({ back: jest.fn() }) }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
jest.mock('@/components/AppModal', () => ({ AppModal: require('react-native').Modal }));
jest.mock('@/components/AppMotion', () => ({ MotionSurface: 'ModalSurface' }));
jest.mock('@/components/AppModalHeader', () => ({ AppModalHeader: 'Header' }));
jest.mock('@/components/AppModalActions', () => ({ AppModalActions: 'Actions' }));
jest.mock('@/components/AnimatedButton', () => ({ AnimatedButton: 'Button' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/syncConnection', () => ({ refreshSyncConnection: jest.fn() }));
jest.mock('@/components/CustomAlert', () => {
  const alert = { showError: jest.fn(), showSuccess: jest.fn(), showWarning: jest.fn(), showConfirm: jest.fn(), AlertComponent: null };
  return { useCustomAlert: () => alert };
});
jest.mock('@/utils/database', () => ({ getAllWarehouses: jest.fn(), addWarehouse: jest.fn(), updateWarehouse: jest.fn(), deleteWarehouse: jest.fn(), reorderWarehouses: jest.fn() }));

let root: TestRenderer.ReactTestRenderer | undefined;
const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  jest.mocked(database.getAllWarehouses).mockResolvedValue([]);
  jest.mocked(database.addWarehouse).mockResolvedValue('NEW');
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  Dimensions.set({ window: originalWindow, screen: originalScreen });
});

it('explains the protected ERP warehouse before opening a delete confirmation', async () => {
  const { showConfirm, showWarning } = jest.requireMock('@/components/CustomAlert').useCustomAlert();
  jest.mocked(database.getAllWarehouses).mockResolvedValue([
    { id: 'erp', name: '无锡仓库', is_default: false }, { id: 'custom', name: '普通仓', is_default: false },
  ]);
  await act(async () => { root = TestRenderer.create(<WarehouseManagementScreen />); });
  const buttons = root!.root.findAllByType(AnimatedButton).filter(node => node.props.accessibilityLabel?.startsWith('删除'));
  expect(buttons).toHaveLength(2);
  expect(StyleSheet.flatten(buttons[0].props.containerStyle).width).toBeGreaterThanOrEqual(48);
  expect(StyleSheet.flatten(buttons[0].props.style).minHeight).toBeGreaterThanOrEqual(48);
  const icon = StyleSheet.flatten(buttons[0].props.children.props.style);
  expect(icon.width).toBeLessThan(48);
  expect(icon.borderRadius).toBe(icon.width / 2);
  await act(async () => { buttons[0].props.onPress(); });
  expect(showWarning).toHaveBeenCalledWith(expect.stringContaining('ERP'));
  expect(showConfirm).not.toHaveBeenCalled();
  await act(async () => { buttons[1].props.onPress(); });
  expect(showConfirm).toHaveBeenCalledWith('确认删除', expect.stringContaining('普通仓'), expect.any(Function), true);
  expect(database.deleteWarehouse).not.toHaveBeenCalled();
});

it('keeps warehouse arrows on 48 dp targets and saves only moves inside the list', async () => {
  const size = { width: 320, height: 480, fontScale: 1.3, scale: 1 };
  Dimensions.set({ window: size, screen: size });
  jest.mocked(database.getAllWarehouses).mockResolvedValue([
    { id: 'first', name: '甲仓', is_default: false }, { id: 'last', name: '乙仓', is_default: true },
  ]);
  await act(async () => { root = TestRenderer.create(<WarehouseManagementScreen />); });
  const arrow = (label: string) => root!.root.findAllByType(AnimatedButton)
    .find(button => button.props.accessibilityLabel === label)!;
  for (const [label, name, disabled] of [
    ['上移甲仓', 'arrow-up', true], ['下移甲仓', 'arrow-down', false],
    ['上移乙仓', 'arrow-up', false], ['下移乙仓', 'arrow-down', true],
  ] as const) {
    const button = arrow(label);
    expect(button.props.disabled).toBe(disabled);
    expect(StyleSheet.flatten(button.props.containerStyle).width).toBe(48);
    expect(StyleSheet.flatten(button.props.style).minHeight).toBe(48);
    const circle = button.props.children;
    expect(circle.props.children.type).toBe(AppIcon);
    expect(circle.props.children.props.name).toBe(name);
    const icon = StyleSheet.flatten(circle.props.style);
    expect(icon.borderRadius).toBe(icon.width / 2);
    expect(icon.opacity ?? 1).toBe(disabled ? 0.4 : 1);
  }
  await act(async () => { arrow('上移甲仓').props.onPress(); arrow('下移乙仓').props.onPress(); });
  expect(database.reorderWarehouses).not.toHaveBeenCalled();
  await act(async () => { await arrow('下移甲仓').props.onPress(); });
  expect(database.reorderWarehouses).toHaveBeenCalledWith(['last', 'first']);
  expect(arrow('下移甲仓').props.disabled).toBe(true);
  expect(arrow('上移乙仓').props.disabled).toBe(true);
  await act(async () => { await arrow('上移甲仓').props.onPress(); });
  expect(database.reorderWarehouses).toHaveBeenLastCalledWith(['first', 'last']);
});

it.each([
  { width: 320, height: 480, fontScale: 1.3 },
  { width: 768, height: 1024, fontScale: 1 },
])('sizes the warehouse form to its content and preserves fields/save when a short window needs scrolling at $width dp', async viewport => {
  const size = { ...viewport, scale: 1 };
  Dimensions.set({ window: size, screen: size });
  await act(async () => { root = TestRenderer.create(<WarehouseManagementScreen />); });
  const add = root!.root.findByType(AnimatedButton);
  expect(StyleSheet.flatten(add.props.containerStyle)).toMatchObject({ alignSelf: 'center', minWidth: '60%', maxWidth: '100%' });
  expect(StyleSheet.flatten(add.props.style)).toMatchObject({ width: 'auto', minWidth: 48, minHeight: 48 });
  await act(async () => { add.props.onPress(); });
  const card = root!.root.findByType(AppModalCard);
  expect(card.props.size).toBe('auto');
  expect(card.props.stretchBody).toBeUndefined();
  expect(root!.root.findAllByType(AppModalViewport)).toHaveLength(1);
  const form = card.findByType(ScrollView);
  expect(form.props.testID).toBe('app-modal-card-scroll');
  let ancestor = form.parent;
  while (ancestor) { expect(ancestor.type).not.toBe(ScrollView); ancestor = ancestor.parent; }
  const name = () => root!.root.findAllByType(TextInput).find(node => node.props.placeholder === '请输入仓库名称')!;
  const description = () => root!.root.findAllByType(TextInput).find(node => node.props.placeholder === '可选，用于备注仓库信息')!;
  await act(async () => { name().props.onChangeText('苏州仓库'); });
  await act(async () => { description().props.onChangeText('长描述与业务字段保持原值'); });
  const beforeResize = name();
  const frame = root!.root.findAllByType(View).find(node => node.props.testID === 'app-modal-viewport')!;
  await act(async () => { frame.props.onLayout({ nativeEvent: { layout: { height: 240 } } }); });
  expect(name()).toBe(beforeResize);
  expect(name().props.value).toBe('苏州仓库');
  const surface = root!.root.findByType('ModalSurface' as React.ElementType);
  expect(StyleSheet.flatten(surface.props.style).height).toBeUndefined();
  expect(StyleSheet.flatten(surface.props.style).maxHeight).toBe(240);
  const footer = card.props.footer as React.ReactElement<React.ComponentProps<typeof AppModalActions>>;
  expect(footer.props.primaryLabel).toBe('保存');
  let finish!: (id: string) => void;
  jest.mocked(database.addWarehouse).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { footer.props.onPrimaryPress(); });
  expect(card.props.closeDisabled).toBe(true);
  expect(card.props.footer.props.primaryLabel).toBe('保存中');
  expect(name()).toBe(beforeResize);
  await act(async () => { finish('NEW'); });
  expect(database.addWarehouse).toHaveBeenCalledWith({ name: '苏州仓库', description: '长描述与业务字段保持原值', is_default: false });
});
