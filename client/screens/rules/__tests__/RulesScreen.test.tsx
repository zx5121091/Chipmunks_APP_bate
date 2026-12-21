import TestRenderer, { act } from 'react-test-renderer';
import { AppState, BackHandler, FlatList, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, UIManager } from 'react-native';
import { usePreventRemove } from 'expo-router/react-navigation';
import { Gesture, GestureDetector, PointerType, State } from 'react-native-gesture-handler';
import RulesScreen from '../index';
import { RuleSamplePanel } from '../RuleSamplePanel';
import { RuleOptionPicker } from '../RuleOptionPicker';
import { RuleFolderManager } from '../RuleFolderManager';
import { RuleRowActions } from '../RuleRowActions';
import { SupplierManager } from '@/screens/inventory-binding/SupplierManager';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalHeader } from '@/components/AppModalHeader';
import { AppSegmentedOptions } from '@/components/AppSegmentedOptions';
import { UiSwitch } from '@/components/UiSwitch';
import * as database from '@/utils/database';
import { suggestRuleSeparators } from '@/utils/ruleConditions';

const mockScrollTo = jest.fn();
let mockRouteParams: { editRuleId?: string; returnTo?: string } = {};
const mockRouter = { back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
const mockDispatch = jest.fn();
const mockBackHandlers = new Set<() => boolean | null | undefined>();
const hardwareBack = () => Array.from(mockBackHandlers).reverse().some(handler => handler());
jest.mock('@/utils/feedback', () => ({ feedbackDeleted: jest.fn() }));
jest.mock('react-native/Libraries/Components/ScrollView/ScrollView', () => {
  const React = require('react') as typeof import('react');
  const MockScrollView = React.forwardRef(function MockScrollView(props: import('react-native').ScrollViewProps, ref) {
      React.useImperativeHandle(ref, () => ({ scrollTo: mockScrollTo }));
      return React.createElement('MockScrollView', props, props.children);
  });
  return { __esModule: true, default: Object.assign(MockScrollView, { Context: React.createContext(null) }) };
});
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
  useNavigation: () => ({ dispatch: mockDispatch }),
}));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter, useSafeSearchParams: () => mockRouteParams }));
jest.mock('@/screens/inventory-binding/SupplierManager', () => ({ SupplierManager: 'SupplierPanel' }));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AppModalHeader', () => ({ AppModalHeader: 'Header' }));
jest.mock('@/components/AppModalActions', () => ({ AppModalActions: 'Actions' }));
jest.mock('../RuleSamplePanel', () => ({ RuleSamplePanel: 'Sample' }));
jest.mock('../RuleFolderManager', () => ({ RuleFolderManager: 'FolderManager' }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/components/CustomAlert', () => {
  const alert = { showToast: jest.fn(), showAlert: jest.fn(), showConfirm: jest.fn(), showError: jest.fn(), showSuccess: jest.fn(), showWarning: jest.fn(),
    AlertComponent: require('react').createElement('RuleFeedback') };
  return { useCustomAlert: () => alert };
});
jest.mock('@/utils/database', () => ({ ...jest.requireActual('@/utils/database'),
  getAllRules: jest.fn(), getAllRuleFolders: jest.fn(), moveRulesToFolder: jest.fn(),
  addRule: jest.fn(), updateRule: jest.fn(), deleteRule: jest.fn(), setRulesDisplayOrder: jest.fn(),
}));
let root: TestRenderer.ReactTestRenderer;
const originalMeasure = Object.getOwnPropertyDescriptor(UIManager, 'measureInWindow');
const button = (label: string) => root.root.findAllByType(TouchableOpacity).find(item => item.props.accessibilityLabel === label)!;
const press = async (label: string) => { await act(async () => { button(label).props.onPress(); }); };
const input = async (label: string, value: string) => {
  await act(async () => { root.root.findAllByType(TextInput).find(item => item.props.accessibilityLabel === label)!.props.onChangeText(value); });
};
const sample = () => root.root.findByType(RuleSamplePanel);
const finishSection = () => act(async () => {
  const actions = root.root.findByType(AppModalActions);
  expect(actions.props.primaryLabel).toBe('完成');
  actions.props.onPrimaryPress();
});
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  mockBackHandlers.clear();
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    mockBackHandlers.add(handler);
    return { remove: () => mockBackHandlers.delete(handler) };
  });
  mockRouteParams = {};
  mockRouter.canGoBack.mockReturnValue(true);
  Object.defineProperty(UIManager, 'measureInWindow', {
    configurable: true,
    value: jest.fn((_node, callback) => callback(0, 100, 360, 500)),
  });
  jest.spyOn(require('react-native'), 'findNodeHandle').mockReturnValue(1);
  jest.mocked(database.getAllRules).mockResolvedValue([]);
  jest.mocked(database.getAllRuleFolders).mockResolvedValue([]);
  jest.mocked(database.addRule).mockResolvedValue('new');
  await act(async () => { root = TestRenderer.create(<RulesScreen />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  jest.restoreAllMocks();
  if (originalMeasure) Object.defineProperty(UIManager, 'measureInWindow', originalMeasure);
  else Reflect.deleteProperty(UIManager, 'measureInWindow');
  jest.useRealTimers();
});

const beginSorting = async () => {
  const rules: database.QRCodeRule[] = ['A', 'B', 'C'].map(id => ({
    id, name: id, description: '', separator: '/', fieldOrder: ['model', 'quantity'],
    isActive: true, created_at: '', updated_at: '',
  }));
  jest.mocked(database.getAllRules).mockResolvedValue(rules);
  await act(async () => {
    root.unmount();
    root = TestRenderer.create(<RulesScreen />);
  });
  await press('管理解析规则');
  await act(async () => { root.root.findByType(RuleFolderManager).props.onSortRules(); });
  return root.root.findAllByType(GestureDetector)[0].props.gesture as ReturnType<typeof Gesture.Pan>;
};

const panEvent = {
  handlerTag: 0, state: State.ACTIVE, oldState: State.BEGAN, numberOfPointers: 1,
  pointerType: PointerType.TOUCH, x: 0, y: 0, absoluteX: 0, absoluteY: 0,
  translationX: 0, translationY: 0, velocityX: 0, velocityY: 0,
};

it('returns to the first row after adding a rule while preserving the existing list order', async () => {
  const oldRule: database.QRCodeRule = {
    id: 'old', name: 'Old rule', description: '', separator: '/', fieldOrder: ['model', 'quantity'],
    isActive: true, created_at: '', updated_at: '', displayOrder: 1,
  };
  jest.mocked(database.getAllRules).mockResolvedValue([oldRule]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  await act(async () => {
    root.root.findByType(FlatList).props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 600 } } });
  });
  jest.mocked(database.addRule).mockImplementationOnce(async () => {
    jest.mocked(database.getAllRules).mockResolvedValue([
      { ...oldRule, id: 'new', name: 'New top rule', displayOrder: 1 },
      { ...oldRule, displayOrder: 2 },
    ]);
    return 'new';
  });
  expect(StyleSheet.flatten(button('新增解析规则').props.style).minHeight).toBeGreaterThanOrEqual(48);
  await press('新增解析规则');
  await input('规则名称', 'New top rule');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  mockScrollTo.mockClear();
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(root.root.findByType(FlatList).props.data.map((rule: database.QRCodeRule) => rule.id)).toEqual(['new', 'old']);
  expect(mockScrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 0, animated: false }));
});

it('unlocks scrolling on cancelled drag and app backgrounding', async () => {
  let onAppState: ((state: string) => void) | undefined;
  const remove = jest.fn();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, callback) => {
    onAppState = callback;
    return { remove };
  });
  const gesture = await beginSorting();
  const list = () => root.root.findAllByType(ScrollView)[0];
  await act(async () => { gesture.handlers.onStart?.(panEvent); });
  expect(list().props.scrollEnabled).toBe(false);
  expect(button('完成排序').props.disabled).toBe(true);
  await act(async () => { gesture.handlers.onFinalize?.({ ...panEvent, state: State.CANCELLED }, false); });
  expect(list().props.scrollEnabled).toBe(true);
  expect(button('完成排序').props.disabled).toBe(false);
  await act(async () => { gesture.handlers.onStart?.(panEvent); });
  await act(async () => { onAppState?.('background'); });
  expect(list().props.scrollEnabled).toBe(true);
  await act(async () => { gesture.handlers.onUpdate?.({ ...panEvent, translationY: 300 }); });
  await press('完成排序');
  expect(database.setRulesDisplayOrder).toHaveBeenCalledWith(['A', 'B', 'C']);
});

it('saves only once while pending and lets the user retry after a failed save', async () => {
  await beginSorting();
  let rejectSave!: (reason: Error) => void;
  jest.mocked(database.setRulesDisplayOrder).mockImplementationOnce(() => new Promise((_resolve, reject) => {
    rejectSave = reject;
  }));
  await press('完成排序');
  expect(button('完成排序').props.disabled).toBe(true);
  expect(button('完成排序').props.accessibilityState.busy).toBe(true);
  expect(button('取消排序').props.disabled).toBe(true);
  await press('完成排序');
  expect(database.setRulesDisplayOrder).toHaveBeenCalledTimes(1);
  await act(async () => { rejectSave(new Error('保存失败')); });
  expect(button('完成排序').props.disabled).toBe(false);
  expect(button('完成排序').props.accessibilityState.busy).toBe(false);
  jest.mocked(database.setRulesDisplayOrder).mockResolvedValueOnce();
  await press('完成排序');
  expect(database.setRulesDisplayOrder).toHaveBeenCalledTimes(2);
});

it('reverses edge scrolling without crossing the centre and stops timers when unmounted', async () => {
  jest.useFakeTimers();
  const scheduleInterval = jest.spyOn(global, 'setInterval');
  const cancelInterval = jest.spyOn(global, 'clearInterval');
  const gesture = await beginSorting();
  const list = root.root.findAllByType(ScrollView)[0];
  await act(async () => {
    list.props.onLayout({ nativeEvent: { layout: { height: 500 } } });
    list.props.onContentSizeChange(360, 2000);
    list.props.onScroll({ nativeEvent: { contentOffset: { y: 200 } } });
    jest.advanceTimersByTime(100);
    gesture.handlers.onStart?.(panEvent);
  });
  await act(async () => { gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 580 }); });
  await act(async () => { jest.advanceTimersByTime(16); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 210, animated: false });
  await act(async () => { gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 110 }); });
  await act(async () => { jest.advanceTimersByTime(16); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 190, animated: false });
  await act(async () => {
    list.props.onScroll({ nativeEvent: { contentOffset: { y: 1495 } } });
    gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 580 });
    jest.advanceTimersByTime(16);
  });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 1500, animated: false });
  await act(async () => { gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 350 }); });
  mockScrollTo.mockClear();
  await act(async () => { jest.advanceTimersByTime(100); });
  expect(mockScrollTo).not.toHaveBeenCalled();
  await act(async () => {
    gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 110 });
    gesture.handlers.onFinalize?.({ ...panEvent, state: State.CANCELLED }, false);
  });
  expect(root.root.findAllByType(ScrollView)[0].props.scrollEnabled).toBe(true);
  await act(async () => { jest.advanceTimersByTime(100); });
  expect(mockScrollTo).not.toHaveBeenCalled();
  await act(async () => {
    gesture.handlers.onStart?.(panEvent);
    gesture.handlers.onUpdate?.({ ...panEvent, absoluteY: 580 });
  });
  const edgeTimer = scheduleInterval.mock.results.at(-1)!.value;
  await act(async () => { root.unmount(); });
  expect(cancelInterval).toHaveBeenCalledWith(edgeTimer);
  mockScrollTo.mockClear();
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(mockScrollTo).not.toHaveBeenCalled();
});

it('cancels a reordered draft without persisting it', async () => {
  const gesture = await beginSorting();
  await act(async () => {
    gesture.handlers.onStart?.(panEvent);
    gesture.handlers.onUpdate?.({ ...panEvent, translationY: 180 });
    gesture.handlers.onFinalize?.({ ...panEvent, state: State.CANCELLED }, false);
  });
  await press('取消排序');
  expect(database.setRulesDisplayOrder).not.toHaveBeenCalled();
});

it('shows an inline required-name error for empty and whitespace names and clears it after correction', async () => {
  await press('新增解析规则');
  const save = async () => { await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); }); };
  const errors = () => root.root.findAllByType(Text).filter(item => item.props.accessibilityRole === 'alert');
  await save();
  expect(errors()[0].props.children).toBe('解析规则名称为必填项');
  expect(database.addRule).not.toHaveBeenCalled();
  await input('规则名称', '   ');
  await save();
  expect(errors()).toHaveLength(1);
  await input('规则名称', '有效名称');
  expect(errors()).toHaveLength(0);
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await save();
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: '有效名称' }));
});

it('shows save failures inside the active editor and scrolls to the fields or the sample', async () => {
  await press('新增解析规则');
  await input('规则名称', '保留的草稿');
  const editor = () => root.root.findByType(Modal);
  const issue = () => editor().findAllByType(Text).find(node => node.props.accessibilityRole === 'alert');
  const save = () => act(async () => { await editor().findByType(AppModalActions).props.onPrimaryPress(); });
  const feedback = 'RuleFeedback' as unknown as React.ElementType;
  expect(editor().findByType(feedback)).toBe(root.root.findByType(feedback));
  await save();
  expect(editor().findByType(AppModalHeader).props.title).toBe('手动字段顺序');
  expect(issue()?.props.children).toBe('请至少选择2个字段');
  await act(async () => { issue()!.props.onLayout({ nativeEvent: { layout: { y: 0 } } }); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 0, animated: false });
  expect(database.addRule).not.toHaveBeenCalled();
  await finishSection();

  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await act(async () => { sample().props.onSampleChange('MODEL/100/EXTRA'); });
  await save();
  expect(issue()?.props.children).toContain('样本校验未通过');
  await act(async () => { issue()!.props.onLayout({ nativeEvent: { layout: { y: 412 } } }); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 412, animated: false });
  expect(database.addRule).not.toHaveBeenCalled();
  await act(async () => { sample().props.onSampleChange('MODEL/100'); });
  expect(issue()).toBeUndefined();
  await save();
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: '保留的草稿' }));
  expect(require('@/components/CustomAlert').useCustomAlert().showSuccess).toHaveBeenCalledWith('规则已添加');
});

it('returns to the terminator setting with an editable draft when a custom terminator is empty', async () => {
  await press('新增解析规则');
  await input('规则名称', '末尾设置');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await press('分隔符与结束符');
  await act(async () => { root.root.findByType(AppSegmentedOptions).props.onChange('custom'); });
  await finishSection();
  const save = () => act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  await save();
  const editor = root.root.findByType(Modal);
  expect(editor.findByType(AppModalHeader).props.title).toBe('分隔符与结束符');
  const issue = () => editor.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert');
  expect(issue()?.props.children).toContain('请输入自定义结束符');
  await act(async () => { issue()!.props.onLayout({ nativeEvent: { layout: { y: 326 } } }); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 326, animated: false });
  await input('规则结束符', 'END');
  expect(issue()).toBeUndefined();
  await finishSection();
  await save();
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: '末尾设置', terminator: 'END' }));
});

it('keeps low-frequency controls secondary and saves new-rule prefixes with the sample after returning', async () => {
  await press('新增解析规则');
  await input('规则名称', 'New');
  expect(root.root.findAllByType(TextInput).map(item => item.props.accessibilityLabel)).not.toContain('识别条件关键字');
  await act(async () => { sample().props.onSeparatorSelect(';'); sample().props.onSampleChange('PN:A;100'); });
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await press('字段前缀');
  expect(root.root.findAllByType(RuleSamplePanel)).toHaveLength(0);
  await input('第1段前缀', 'PN:');
  await finishSection();
  expect(sample().props.sample).toBe('PN:A;100');
  expect(sample().props.rule.fieldPrefixes).toEqual({ model: 'PN:' });
  await press('选择规则供应商');
  await act(async () => { root.root.findByType(SupplierManager).props.onSelect('Supplier', 'supplier-1'); });
  await press('识别条件');
  await press('选择条件字段');
  await act(async () => { root.root.findByType(RuleOptionPicker).props.onSelect('1'); });
  await input('识别条件关键字', 'PN:');
  await press('添加识别条件');
  await finishSection();
  expect(sample().props.rule.matchConditions).toEqual([{ fieldIndex: 0, keyword: 'PN:', operator: 'contains' }]);
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({
    name: 'New', fieldOrder: ['model', 'quantity'], fieldPrefixes: { model: 'PN:' }, supplierName: 'Supplier', supplierId: 'supplier-1',
  }));
  expect(database.updateRule).not.toHaveBeenCalled();
});

it('automatically fills recognized prefixes while assigning sample fields', async () => {
  await press('新增解析规则');
  await input('规则名称', '带前缀样本');
  await act(async () => {
    sample().props.onSeparatorSelect(';');
    sample().props.onSampleChange('PART NO.:QM4051PW;QTY:8000 PCS');
  });
  await act(async () => { sample().props.onAssign(0, 'model', 2, 'PART NO.:QM4051PW'); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2, 'QTY:8000 PCS'); });
  expect(sample().props.rule.fieldPrefixes).toEqual({ model: 'PART NO.:', quantity: 'QTY:' });
});

it('keeps uncertain model and package prefixes intact when assigning and saving', async () => {
  const raw = 'PA+12;SOP(EP)8;3000';
  await press('新增解析规则');
  await input('规则名称', '保留型号和封装');
  await act(async () => { sample().props.onSeparatorSelect(';'); sample().props.onSampleChange(raw); });
  for (const [index, field] of ['model', 'package', 'quantity'].entries()) {
    await act(async () => { sample().props.onAssign(index, field, 3, raw.split(';')[index]); });
  }
  expect(sample().props.rule.fieldPrefixes).toEqual({});
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  const saved = jest.mocked(database.addRule).mock.calls[0][0];
  await editSavedRule({ ...saved, id: 'preserved', created_at: '', updated_at: '' });
  expect(database.parseWithRule(raw, sample().props.rule).standardFields).toEqual({
    model: 'PA+12', package: 'SOP(EP)8', quantity: '3000',
  });
  expect(database.inspectQRCodeRule('PB+12;SOIC(EP)8;3000', sample().props.rule).matched).toBe(true);
});

it.each([' / ', ' :: '])('shows and saves all characters of a custom separator %j', async separator => {
  const raw = ['M/AB', 'LOT', '3000'].join(separator);
  await press('新增解析规则');
  await input('规则名称', '空格复合分隔符');
  await press('分隔符与结束符');
  await press('分隔符：自定义');
  await input('自定义分隔符', separator);
  const visible = separator.replace(/ /g, '【空格】');
  expect(root.root.findAllByType(Text).some(node => Array.isArray(node.props.children) &&
    node.props.children.join('') === `实际分隔符：${visible}`)).toBe(true);
  await finishSection();
  await act(async () => { sample().props.onSampleChange(raw); });
  for (const [index, field] of ['model', 'batch', 'quantity'].entries()) {
    await act(async () => { sample().props.onAssign(index, field, 3, raw.split(separator)[index]); });
  }
  expect(sample().props.rule.separator).toBe(separator);
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  const saved = jest.mocked(database.addRule).mock.calls[0][0];
  expect(saved.separator).toBe(separator);
  await editSavedRule({ ...saved, id: 'space', created_at: '', updated_at: '' });
  expect(sample().props.rule.separator).toBe(separator);
  expect(database.inspectQRCodeRule(raw, sample().props.rule)).toMatchObject({
    matched: true, values: ['M/AB', 'LOT', '3000'],
  });
});

it('continues to save rules without quantity for stock queries', async () => {
  await press('新增解析规则');
  await input('规则名称', '查库存');
  await act(async () => { sample().props.onSampleChange('ABC/LOT'); });
  await act(async () => { sample().props.onAssign(0, 'model', 2, 'ABC'); });
  await act(async () => { sample().props.onAssign(1, 'batch', 2, 'LOT'); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ fieldOrder: ['model', 'batch'] }));
});

it.each([
  ['{}', '{…}', '{MODEL}{100}'],
  ['\t', '制表符', 'MODEL\t100'],
  ['\x1D', 'GS', 'MODEL\x1D100'],
  ['\r\n', '回车换行', 'MODEL\r\n100'],
  [' ', '空格', 'MODEL 100'],
] as const)('displays %j consistently and keeps its raw value when saving and editing', async (separator, label, raw) => {
  await press('新增解析规则');
  await input('规则名称', '分隔符测试');
  await act(async () => { sample().props.onSeparatorSelect(separator); });
  await press('分隔符与结束符');
  const preset = `分隔符：${label}`;
  expect(button(preset).props.accessibilityState.checked).toBe(true);
  await press('分隔符：/');
  await press(preset);
  await finishSection();
  expect(button('分隔符与结束符').findAllByType(Text).map(node => node.props.children))
    .toContain(`${label} · 自动处理末尾`);
  await act(async () => { sample().props.onSampleChange(raw); });
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  expect(database.inspectQRCodeRule(raw, sample().props.rule)).toMatchObject({ matched: true, values: ['MODEL', '100'] });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  const saved = jest.mocked(database.addRule).mock.calls[0][0];
  expect(saved.separator).toBe(separator);
  expect(saved.description).toContain(label);
  await editSavedRule({ ...saved, id: 'saved-separator', created_at: '', updated_at: '' });
  expect(sample().props.rule.separator).toBe(separator);
  expect(root.root.findAllByType(Text).some(node => Array.isArray(node.props.children) &&
    node.props.children.join('').startsWith(`分隔符：${label} · 2 段`))).toBe(true);
  await press('分隔符与结束符');
  expect(button(preset).props.accessibilityState.checked).toBe(true);
});

it('keeps a literal GS custom separator distinct from the GS control character', async () => {
  await editSavedRule({ id: 'literal', name: '自定义字母', separator: 'GS', description: '',
    fieldOrder: ['model', 'quantity'], isActive: true, created_at: '', updated_at: '' });
  await press('分隔符与结束符');
  expect(button('分隔符：自定义').props.accessibilityState.checked).toBe(true);
  expect(button('分隔符：GS').props.accessibilityState.checked).toBe(false);
  await finishSection();
  expect(sample().props.rule.separator).toBe('GS');
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith('literal', expect.objectContaining({ separator: 'GS' }));
});

it('saves the suggested closing brace itself and reads the 13 original fields after reopening', async () => {
  const raw = 'B}A250825029}TPT75176A-VS1R}MSOP8}250825A64}3000}2535}TAPD12026N}250825A64005N}MSL3}3040000136-BDA}CN}JP}';
  await press('新增解析规则');
  await input('规则名称', '单个右大括号');
  const [suggestion] = suggestRuleSeparators(raw, [sample().props.rule.separator]);
  expect(suggestion).toEqual({ value: '}', label: '}', fieldCount: 13 });
  await act(async () => {
    sample().props.onSampleChange(raw);
    sample().props.onSeparatorSelect(suggestion.value);
  });
  const parts = raw.split('}');
  for (const [index, field] of [[2, 'model'], [3, 'package'], [5, 'quantity']] as const) {
    await act(async () => { sample().props.onAssign(index, field, suggestion.fieldCount, parts[index]); });
  }
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ separator: '}', terminator: '' }));
  const saved = { ...jest.mocked(database.addRule).mock.calls[0][0], id: 'brace', created_at: '', updated_at: '' };
  await editSavedRule(saved);
  const reopened = sample().props.rule;
  expect(reopened.separator).toBe('}');
  expect(reopened.fieldOrder).toHaveLength(13);
  for (const scan of [raw, raw.slice(0, -1), raw + '\r\n']) {
    const matched = await database.detectRule(scan, [reopened]);
    expect(matched?.id).toBe('brace');
    expect(database.inspectQRCodeRule(scan, reopened).parts).toEqual(parts.slice(0, 13));
    expect(database.parseWithRule(scan, reopened).standardFields).toEqual({
      model: 'TPT75176A-VS1R', package: 'MSOP8', quantity: '3000',
    });
  }
});

it('saves a recommended percent separator as a custom value and restores it when editing', async () => {
  const content = 'NSI6801EB-DSWFR%H20B55%2634%1000%SOW6%NSI2636068%F%NSI2636068X39%S%NSI6801EB-DSWFRC%';
  await press('新增解析规则');
  await input('规则名称', '百分号分段测试');
  await act(async () => {
    sample().props.onSampleChange(content);
    sample().props.onSeparatorSelect('%');
  });
  await act(async () => { sample().props.onAssign(0, 'model', 10, 'NSI6801EB-DSWFR'); });
  await act(async () => { sample().props.onAssign(3, 'quantity', 10, '1000'); });
  expect(sample().props.rule.separator).toBe('%');
  expect(database.inspectQRCodeRule(content, sample().props.rule)).toMatchObject({ matched: true });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ separator: '%' }));

  const saved: database.QRCodeRule = {
    ...jest.mocked(database.addRule).mock.calls[0][0],
    id: 'percent-rule', created_at: '', updated_at: '',
  };
  jest.mocked(database.getAllRules).mockResolvedValue([saved]);
  mockRouteParams = { editRuleId: saved.id };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(sample().props.rule.separator).toBe('%');
  expect(sample().props.rule.fieldOrder).toEqual(saved.fieldOrder);
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith(saved.id, expect.objectContaining({ separator: '%' }));
});

it('keeps the rule draft while choosing a supplier and can clear the formal association', async () => {
  await press('新增解析规则');
  await input('规则名称', '草稿名称');
  await act(async () => { sample().props.onSampleChange('MODEL/100'); sample().props.onAssign(0, 'model', 2); });
  await press('选择规则供应商');
  // Keep the editor beneath the supplier surface so returning never flashes the rule list.
  expect(root.root.findByType(Modal).props.visible).toBe(true);
  await act(async () => { root.root.findByType(SupplierManager).props.onSelect('极海科技', 'supplier-apm'); });
  expect(sample().props.sample).toBe('MODEL/100');
  expect(sample().props.rule).toMatchObject({ name: '草稿名称', supplierName: '极海科技', supplierId: 'supplier-apm' });
  await press('选择规则供应商');
  await act(async () => { root.root.findByType(SupplierManager).props.onClose(); });
  expect(sample().props.rule.supplierId).toBe('supplier-apm');
  await press('选择规则供应商');
  await act(async () => { root.root.findByType(SupplierManager).props.onSelect(''); });
  expect(sample().props.rule).toMatchObject({ supplierId: '', supplierName: '' });
});

it('opens a diagnosis-linked rule once, keeps legacy supplier notes unassociated, and saves them unchanged', async () => {
  const legacy: database.QRCodeRule = {
    id: 'legacy-rule', name: '旧规则', description: '', separator: '/',
    fieldOrder: ['model', 'quantity'], supplierName: '旧备注',
    isActive: true, created_at: '', updated_at: '',
  };
  jest.mocked(database.getAllRules).mockResolvedValue([legacy]);
  mockRouteParams = { editRuleId: legacy.id };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(root.root.findByType(Modal).props.visible).toBe(true);
  expect(button('选择规则供应商').props.accessibilityValue.text).toBe('旧备注，历史备注未关联');
  expect(sample().props.rule).toMatchObject({ supplierId: '', supplierName: '旧备注' });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith(legacy.id, expect.objectContaining({ supplierId: '', supplierName: '旧备注' }));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 220)); });
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(mockRouter.back).not.toHaveBeenCalled();
});

const openRuleFromDiagnostics = async () => {
  const rule: database.QRCodeRule = {
    id: 'diagnosed-rule', name: '需要调整的规则', description: '', separator: '/',
    fieldOrder: ['model', 'quantity'], isActive: true, created_at: '', updated_at: '',
  };
  jest.mocked(database.getAllRules).mockResolvedValue([rule]);
  mockRouteParams = { editRuleId: rule.id, returnTo: 'rule-diagnostics' };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  return rule;
};

it('returns directly to the existing diagnosis only after the linked rule saves successfully', async () => {
  const rule = await openRuleFromDiagnostics();
  await input('规则名称', '已修复的规则');
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith(rule.id, expect.objectContaining({ name: '已修复的规则' }));
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(sample().props.rule.name).toBe('已修复的规则');
});

it('stays in the diagnosis-linked editor on validation or database save failure', async () => {
  await openRuleFromDiagnostics();
  await input('规则名称', '');
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByType(AppModalActions)).toHaveLength(1);
  await input('规则名称', '保留的修改');
  jest.mocked(database.updateRule).mockRejectedValueOnce(new Error('数据库暂不可写'));
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByType(AppModalActions)).toHaveLength(1);
  expect(sample().props.rule.name).toBe('保留的修改');
  expect(root.root.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert')?.props.children).toBe('数据库暂不可写');
});

it.each(['取消按钮', '标题关闭', '安卓返回'])('returns to diagnosis through %s without saving', async (method) => {
  await openRuleFromDiagnostics();
  await act(async () => {
    if (method === '取消按钮') root.root.findByType(AppModalActions).props.onSecondaryPress();
    else if (method === '标题关闭') root.root.findByType(AppModalHeader).props.onClose();
    else expect(hardwareBack()).toBe(true);
  });
  expect(database.updateRule).not.toHaveBeenCalled();
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(sample().props.rule.name).toBe('需要调整的规则');
});

it('returns from a nested section to the editor before leaving diagnosis editing', async () => {
  await openRuleFromDiagnostics();
  await press('识别条件');
  await act(async () => { expect(hardwareBack()).toBe(true); });
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(root.root.findByType(AppModalActions).props.primaryLabel).toBe('保存');
  await act(async () => { hardwareBack(); hardwareBack(); });
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

it('opens diagnosis when a direct editor link has no previous screen to return to', async () => {
  await openRuleFromDiagnostics();
  mockRouter.canGoBack.mockReturnValue(false);
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(mockRouter.replace).toHaveBeenCalledWith('/rule-diagnostics');
});

it('does not reveal the rule list while a diagnosis-linked editor is loading or closing', async () => {
  const rule: database.QRCodeRule = { id: 'slow', name: '慢速读取规则', description: '', separator: '/',
    fieldOrder: ['model', 'quantity'], isActive: true, created_at: '', updated_at: '' };
  let resolve!: (rules: database.QRCodeRule[]) => void;
  jest.mocked(database.getAllRules).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  mockRouteParams = { editRuleId: rule.id, returnTo: 'rule-diagnostics' };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByProps({ accessibilityLabel: '正在加载解析规则' }).length).toBeGreaterThan(0);
  await act(async () => { resolve([rule]); });
  const editor = sample();
  expect(editor.props.rule.name).toBe(rule.name);
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(sample()).toBe(editor);
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
});

it('keeps the inline rule draft mounted while choosing a supplier', async () => {
  await openRuleFromDiagnostics();
  await input('规则名称', '保留草稿');
  await act(async () => { sample().props.onSampleChange('APM/100'); });
  await press('选择规则供应商');
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  await act(async () => { root.root.findByType(SupplierManager).props.onSelect('极海科技', 'supplier-apm'); });
  expect(sample().props.sample).toBe('APM/100');
  expect(sample().props.rule).toMatchObject({ name: '保留草稿', supplierName: '极海科技', supplierId: 'supplier-apm' });
});

it('blocks page removal and back while saving the inline editor, then releases after failure', async () => {
  await openRuleFromDiagnostics();
  let reject!: (error: Error) => void;
  jest.mocked(database.updateRule).mockReturnValueOnce(new Promise((_resolve, fail) => { reject = fail; }));
  const header = root.root.findByType(AppModalHeader);
  let save!: Promise<void>;
  await act(async () => { save = root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(root.root.findByType(AppModalHeader)).toBe(header);
  expect(header.props.closeDisabled).toBe(true);
  expect(root.root.findByType(AppModalActions).props.primaryDisabled).toBe(true);
  expect(jest.mocked(usePreventRemove)).toHaveBeenLastCalledWith(true, expect.any(Function));
  await act(async () => {
    expect(hardwareBack()).toBe(true);
    root.root.findByType(AppModalActions).props.onSecondaryPress();
  });
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(sample().props.rule.name).toBe('需要调整的规则');
  await act(async () => { reject(new Error('保存失败')); await save; });
  expect(root.root.findByType(AppModalHeader)).toBe(header);
  expect(header.props.closeDisabled).toBe(false);
  expect(jest.mocked(usePreventRemove)).toHaveBeenLastCalledWith(false, expect.any(Function));
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

it('allows returning from a missing diagnosis-linked rule without showing the rule list', async () => {
  mockRouteParams = { editRuleId: 'missing', returnTo: 'rule-diagnostics' };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
  await act(async () => { root.root.findByType(AppModalHeader).props.onClose(); });
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
});

it('reports a removed diagnosis-linked rule without opening an unrelated rule', async () => {
  mockRouteParams = { editRuleId: 'missing' };
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(require('@/components/CustomAlert').useCustomAlert().showError).toHaveBeenCalledWith('该解析规则已删除或不存在，请返回诊断页重新检查');
  expect(root.root.findAllByType(Modal)).toHaveLength(0);
});

it('does not report overlap for rules that share a separator but have different segment counts', async () => {
  const existing: database.QRCodeRule = { id: 'existing', name: 'Existing', description: '', separator: ';',
    fieldOrder: ['model', 'batch', 'quantity', 'ignore:1', 'ignore:2', 'ignore:3'], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([existing]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });

  await press('新增解析规则');
  await input('规则名称', 'Eight segments');
  await act(async () => { sample().props.onSeparatorSelect(';'); });
  await act(async () => { sample().props.onAssign(0, 'model', 8); });
  await act(async () => { sample().props.onAssign(1, 'package', 8); });
  await act(async () => { sample().props.onAssign(2, 'quantity', 8); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });

  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({
    fieldOrder: expect.arrayContaining(['model', 'package', 'quantity']),
  }));
});

it('saves same-shape rules without a sample and leaves only an inline recommendation', async () => {
  const existing: database.QRCodeRule = { id: 'existing', name: 'Existing', description: '', separator: '/',
    fieldOrder: ['model', 'batch', 'quantity'], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([existing]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });

  await press('新增解析规则');
  await input('规则名称', 'Same shape');
  await act(async () => { sample().props.onAssign(0, 'model', 3); });
  await act(async () => { sample().props.onAssign(1, 'package', 3); });
  await act(async () => { sample().props.onAssign(2, 'quantity', 3); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });

  const alertMock = require('@/components/CustomAlert').useCustomAlert();
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: 'Same shape' }));
  expect(alertMock.showAlert).not.toHaveBeenCalled();
});

it('does not show a conflict dialog when sample prefixes uniquely select the draft rule', async () => {
  const existing: database.QRCodeRule = { id: 'generic', name: 'Generic', description: '', separator: '/',
    fieldOrder: ['model', 'batch', 'quantity'], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([existing]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });

  await press('新增解析规则');
  await input('规则名称', 'Prefixed');
  await act(async () => { sample().props.onSampleChange('PN:MODEL/LOT/100'); });
  await act(async () => { sample().props.onAssign(0, 'model', 3, 'PN:MODEL'); });
  await act(async () => { sample().props.onAssign(1, 'batch', 3, 'LOT'); });
  await act(async () => { sample().props.onAssign(2, 'quantity', 3, '100'); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });

  const alertMock = require('@/components/CustomAlert').useCustomAlert();
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: 'Prefixed', fieldPrefixes: { model: 'PN:' } }));
  expect(alertMock.showAlert).not.toHaveBeenCalled();
});

it('shows a conflict dialog only when the sample cannot distinguish equal-priority rules', async () => {
  const existing: database.QRCodeRule = { id: 'existing', name: 'Existing', description: '', separator: '/',
    fieldOrder: ['model', 'batch', 'quantity'], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([existing]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });

  await press('新增解析规则');
  await input('规则名称', 'Ambiguous');
  await act(async () => { sample().props.onSampleChange('MODEL/LOT/100'); });
  await act(async () => { sample().props.onAssign(0, 'model', 3, 'MODEL'); });
  await act(async () => { sample().props.onAssign(1, 'package', 3, 'LOT'); });
  await act(async () => { sample().props.onAssign(2, 'quantity', 3, '100'); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });

  const alertMock = require('@/components/CustomAlert').useCustomAlert();
  expect(database.addRule).not.toHaveBeenCalled();
  expect(alertMock.showAlert).toHaveBeenCalledWith(
    '规则冲突',
    expect.stringContaining('Existing'),
    expect.any(Array),
    'warning'
  );
  const [, , choices] = alertMock.showAlert.mock.lastCall;
  expect(choices.map((choice: { text: string }) => choice.text)).toEqual(['返回检查', '仍然保存']);
  jest.mocked(database.getAllRules).mockRejectedValueOnce(new Error('列表暂时无法读取'));
  await act(async () => { choices[1].onPress(); });
  expect(database.addRule).toHaveBeenCalledTimes(1);
  expect(alertMock.showSuccess).toHaveBeenCalledWith('规则已添加');
  expect(alertMock.showError).toHaveBeenCalledWith('解析规则加载失败，请重试');
});

it('requires a unique rule name before saving', async () => {
  const existing: database.QRCodeRule = { id: 'existing', name: 'Existing Rule', description: '', separator: ';',
    fieldOrder: ['model', 'quantity'], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([existing]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });

  await press('新增解析规则');
  await input('规则名称', ' existing rule ');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });

  expect(root.root.findAllByType(Text).find(item => item.props.accessibilityRole === 'alert')?.props.children)
    .toBe('解析规则名称已存在，请更换名称');
  expect(database.addRule).not.toHaveBeenCalled();
});

it('preserves existing ignored prefixes and remaps conditions when moving fields on the secondary page', async () => {
  const rule: database.QRCodeRule = { id: 'old', name: 'Existing', description: '', separator: ';',
    fieldOrder: ['model', 'ignore:3', 'quantity'], fieldPrefixes: { 'ignore:3': 'PO:' },
    matchConditions: [{ fieldIndex: 1, keyword: 'PO-' }], isActive: true, created_at: '', updated_at: '' };
  jest.mocked(database.getAllRules).mockResolvedValue([rule]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  await act(async () => { root.root.findAllByType(TouchableOpacity).find(item => item.findAllByType(Text)
    .some(text => text.props.children === 'Existing'))!.props.onPress(); });
  await press('手动字段顺序');
  expect(button('上移第1段').props.disabled).toBe(true);
  expect(button('下移第3段').props.disabled).toBe(true);
  expect(button('上移第2段').props.disabled).toBe(false);
  expect(button('下移第2段').props.disabled).toBe(false);
  await press('上移第2段');
  await act(async () => { root.root.findAllByType(Modal).find(item => item.props.visible)!.props.onRequestClose(); });
  expect(sample().props.rule.fieldOrder).toEqual(rule.fieldOrder);
  expect(sample().props.rule.matchConditions).toEqual(rule.matchConditions);
  await press('手动字段顺序');
  await press('上移第2段');
  await finishSection();
  expect(sample().props.rule.fieldOrder).toEqual(['ignore:3', 'model', 'quantity']);
  expect(sample().props.rule.matchConditions[0].fieldIndex).toBe(0);
  expect(sample().props.rule.fieldPrefixes).toEqual({ 'ignore:3': 'PO:' });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith('old', expect.objectContaining({ fieldPrefixes: { 'ignore:3': 'PO:' } }));
});

const selectConditionOption = async (label: string, value: string) => {
  await press(label);
  await act(async () => { root.root.findByType(RuleOptionPicker).props.onSelect(value); });
};

const addPrefixCondition = async (keyword: string) => {
  await selectConditionOption('选择条件字段', '1');
  await selectConditionOption('选择匹配方式', 'startsWith');
  await input('识别条件关键字', keyword);
  await press('添加识别条件');
};

const editSavedRule = async (rule: database.QRCodeRule) => {
  jest.mocked(database.getAllRules).mockResolvedValue([rule]);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  await act(async () => { root.root.findAllByType(TouchableOpacity).find(item => item.findAllByType(Text)
    .some(text => text.props.children === rule.name))!.props.onPress(); });
};

it('edits existing prefixes without rewriting the rest of a rule with a custom separator', async () => {
  const rule: database.QRCodeRule = {
    id: 'prefix-rule', name: '旧前缀规则', description: '原有规则说明', separator: 'A(B',
    fieldOrder: ['model', 'quantity'], fieldPrefixes: { model: 'OLD:', quantity: 'QTY:' },
    supplierId: 'saved-supplier', supplierName: '原供应商', isActive: true, created_at: '', updated_at: '',
  };
  await editSavedRule(rule);
  await press('字段前缀');
  expect(root.root.findAllByType(TextInput).find(item => item.props.accessibilityLabel === '第1段前缀')?.props.value)
    .toBe('OLD:');
  await input('第1段前缀', 'PN:');
  await finishSection();
  await act(async () => { sample().props.onSampleChange('PN:MODEL-A(BQTY:100'); });
  expect(sample().props.rule.separator).toBe('A(B');
  expect(database.inspectQRCodeRule(sample().props.sample, sample().props.rule)).toMatchObject({
    matched: true, values: ['MODEL-', '100'],
  });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith(rule.id, { fieldPrefixes: { model: 'PN:', quantity: 'QTY:' } });
});

it('lets the operator choose the fields already defined by this rule for package recognition', async () => {
  const rule: database.QRCodeRule = { id: 'packaging', name: '包装规则', description: '', separator: '/',
    fieldOrder: ['model', 'ignore:1', 'batch', 'quantity', 'sourceNo'], packagingFields: ['sourceNo'],
    isActive: true, created_at: '', updated_at: '' };
  await editSavedRule(rule);
  await press('包装识别');
  const options = root.root.findAllByType(TouchableOpacity).filter(item => item.props.accessibilityRole === 'checkbox');
  expect(options.map(item => item.props.accessibilityLabel)).toEqual(['型号', '批次', '数量', '箱号']);
  expect(button('箱号').props.accessibilityState.checked).toBe(true);
  await press('型号');
  await press('批次');
  await finishSection();
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith('packaging', expect.objectContaining({
    packagingFields: ['sourceNo', 'model', 'batch'],
  }));
});

it('saves SF and OS alternatives from the real editor and matches only the model beginning', async () => {
  await press('新增解析规则');
  await input('规则名称', 'SF与OS');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await press('识别条件');
  await selectConditionOption('选择条件关系', 'any');
  await addPrefixCondition('SF');
  await addPrefixCondition('OS');
  await finishSection();
  const draft = sample().props.rule as database.QRCodeRule;
  expect(draft.conditionMode).toBe('any');
  for (const model of ['SF1234', 'OS5678', 'sf1234']) {
    expect(database.inspectQRCodeRule(`${model}/100`, draft).matched).toBe(true);
  }
  for (const model of ['XSF1234', 'XXOS5678', 'ABC']) {
    expect(database.inspectQRCodeRule(`${model}/100`, draft).matched).toBe(false);
  }
  await act(async () => { sample().props.onSampleChange('OS5678/100'); });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({
    conditionMode: 'any', matchConditions: [
      { fieldIndex: 0, keyword: 'SF', operator: 'startsWith' },
      { fieldIndex: 0, keyword: 'OS', operator: 'startsWith' },
    ],
  }));
});

it('keeps old conditions mandatory while adding SF or OS in the mixed alternative group', async () => {
  const rule: database.QRCodeRule = { id: 'mixed', name: 'Mixed', description: '', separator: '/',
    fieldOrder: ['model', 'package', 'quantity'], matchConditions: [{ fieldIndex: 1, keyword: 'SOP8', operator: 'equals' }],
    isActive: true, created_at: '', updated_at: '' };
  await editSavedRule(rule);
  expect(sample().props.rule.conditionMode).toBe('all');
  await press('识别条件');
  await selectConditionOption('选择条件关系', 'mixed');
  await addPrefixCondition('SF');
  await addPrefixCondition('OS');
  await finishSection();
  const draft = sample().props.rule as database.QRCodeRule;
  expect(draft.conditionMode).toBe('mixed');
  expect(draft.matchConditions?.slice(1).map(condition => condition.group)).toEqual(['any', 'any']);
  expect(database.inspectQRCodeRule('SF1234/SOP8/100', draft).matched).toBe(true);
  expect(database.inspectQRCodeRule('OS5678/SOP8/100', draft).matched).toBe(true);
  expect(database.inspectQRCodeRule('SF1234/QFN/100', draft).matched).toBe(false);
  expect(database.inspectQRCodeRule('XXOS5678/SOP8/100', draft).matched).toBe(false);
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateRule).toHaveBeenCalledWith('mixed', expect.objectContaining({ conditionMode: 'mixed', matchConditions: draft.matchConditions }));
});

it('reopens mixed groups and keeps group membership when moving fields or cancelling an edit', async () => {
  const rule: database.QRCodeRule = { id: 'grouped', name: 'Grouped', description: '', separator: '/',
    fieldOrder: ['model', 'quantity'], conditionMode: 'mixed',
    matchConditions: [{ fieldIndex: 0, keyword: 'SF', operator: 'startsWith', group: 'any' }],
    isActive: true, created_at: '', updated_at: '' };
  await editSavedRule(rule);
  await press('识别条件');
  await press('将条件1移到必须组');
  await press('将条件1移到任选组');
  await finishSection();
  await press('手动字段顺序');
  await press('下移第1段');
  await finishSection();
  expect(sample().props.rule.matchConditions).toEqual([{ ...rule.matchConditions![0], fieldIndex: 1 }]);
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(database.updateRule).not.toHaveBeenCalled();
});

it('can put a new condition into the mandatory group without losing the chosen mode', async () => {
  await press('新增解析规则');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await press('识别条件');
  await selectConditionOption('选择条件关系', 'mixed');
  await selectConditionOption('选择新增条件分组', 'all');
  await addPrefixCondition('SF');
  await finishSection();
  expect(sample().props.rule).toEqual(expect.objectContaining({
    conditionMode: 'mixed', matchConditions: [{ fieldIndex: 0, keyword: 'SF', operator: 'startsWith', group: 'all' }],
  }));
});

it('retains OR alternatives when switching an existing any rule to mixed mode', async () => {
  const rule: database.QRCodeRule = { id: 'any-to-mixed', name: 'AnyToMixed', description: '', separator: '/',
    fieldOrder: ['model', 'quantity'], conditionMode: 'any',
    matchConditions: [{ fieldIndex: 0, keyword: 'SF', operator: 'startsWith' }, { fieldIndex: 0, keyword: 'OS', operator: 'startsWith' }],
    isActive: true, created_at: '', updated_at: '' };
  await editSavedRule(rule);
  await press('识别条件');
  await selectConditionOption('选择条件关系', 'mixed');
  await finishSection();
  const draft = sample().props.rule as database.QRCodeRule;
  expect(draft.matchConditions?.map(condition => condition.group)).toEqual(['any', 'any']);
  expect(database.inspectQRCodeRule('SF1234/100', draft).matched).toBe(true);
  expect(database.inspectQRCodeRule('OS5678/100', draft).matched).toBe(true);
});

const manyRules = (count: number): database.QRCodeRule[] => Array.from({ length: count }, (_, index) => ({
  id: `many-${index}`, name: `Rule ${index}`, description: '', separator: '/',
  fieldOrder: ['model', 'batch', 'package', 'quantity', 'traceCode'], isActive: true,
  created_at: '', updated_at: '',
}));

const reloadScreenWithRules = async (rules: database.QRCodeRule[]) => {
  jest.mocked(database.getAllRules).mockResolvedValue(rules);
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
};

it.each([26, 260])('mounts only the first visible batch with %i configured rules', async count => {
  jest.useFakeTimers();
  await reloadScreenWithRules(manyRules(count));
  const list = root.root.findByType(FlatList);
  expect(list.props.data).toHaveLength(count);
  expect(root.root.findAllByType(TouchableOpacity).filter(item =>
    String(item.props.accessibilityLabel).startsWith('编辑规则Rule '))).toHaveLength(8);
  expect(list.props.getItemLayout).toBeUndefined();
  expect(root.root.findAllByType(GestureDetector)).toHaveLength(0);
  await act(async () => { jest.advanceTimersByTime(220); });
  expect(root.root.findAllByType(RuleSamplePanel)).toHaveLength(0);
});

it('keeps normal rule cards free of drag gestures while opening or typing in the editor', async () => {
  jest.useFakeTimers();
  await reloadScreenWithRules(manyRules(26));
  const firstRule = button('编辑规则Rule 0');
  await press('新增解析规则');
  expect(button('编辑规则Rule 0')).toBe(firstRule);
  await input('规则名称', 'New rule');
  expect(root.root.findAllByType(GestureDetector)).toHaveLength(0);
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  await act(async () => { jest.advanceTimersByTime(220); });
  expect(root.root.findAllByType(RuleSamplePanel)).toHaveLength(0);
  expect(root.root.findAllByType(TouchableOpacity).some(item => item.props.onLongPress)).toBe(false);
});

it('keeps sort gestures separate and restores the scrolled position when cancelling', async () => {
  jest.useFakeTimers();
  await reloadScreenWithRules(manyRules(26));
  let list = root.root.findByType(FlatList);
  await act(async () => {
    list.props.onLayout({ nativeEvent: { layout: { height: 600 } } });
    list.props.onScroll({ nativeEvent: { contentOffset: { y: 1200 } } });
  });
  await press('管理解析规则');
  await act(async () => { root.root.findByType(RuleFolderManager).props.onSortRules(); });
  expect(root.root.findAllByType(FlatList)).toHaveLength(0);
  expect(root.root.findAllByType(GestureDetector)).toHaveLength(26);
  const sortingList = root.root.findAllByType(ScrollView)[0];
  expect(sortingList.props.contentOffset).toEqual({ x: 0, y: 1200 });
  await act(async () => { sortingList.props.onScroll({ nativeEvent: { contentOffset: { y: 1400 } } }); });
  await press('取消排序');
  list = root.root.findByType(FlatList);
  expect(list.props.contentOffset).toEqual({ x: 0, y: 1400 });
  expect(list.props.initialNumToRender).toBeGreaterThan(8);
  expect(root.root.findAllByType(GestureDetector)).toHaveLength(0);
  expect(database.setRulesDisplayOrder).not.toHaveBeenCalled();
});

it('shows a loading indicator instead of an empty-rule message while reading rules', async () => {
  let resolve!: (rules: database.QRCodeRule[]) => void;
  jest.mocked(database.getAllRules).mockReturnValue(new Promise(complete => { resolve = complete; }));
  await act(async () => { root.unmount(); root = TestRenderer.create(<RulesScreen />); });
  expect(root.root.findAllByProps({ accessibilityLabel: '正在加载解析规则' }).length).toBeGreaterThan(0);
  await act(async () => { resolve([]); });
  expect(root.root.findAllByProps({ accessibilityLabel: '正在加载解析规则' })).toHaveLength(0);
  expect(root.root.findByType(FlatList).props.ListEmptyComponent.props.title).toBe('暂无解析规则');
});

const folderFixture: database.QRCodeRuleFolder = {
  id: 'dongwei-folder', name: '东微常用标签', created_at: '', updated_at: '', displayOrder: 1,
};
const groupedRules = (): database.QRCodeRule[] => ['A', 'B', 'C', 'D'].map((id, index) => ({
  id, name: id, description: '', separator: '/', fieldOrder: ['model', 'quantity'],
  folderId: index % 2 ? folderFixture.id : undefined,
  isActive: true, created_at: '', updated_at: '',
}));
const loadFolders = async () => {
  jest.mocked(database.getAllRuleFolders).mockResolvedValue([folderFixture]);
  await reloadScreenWithRules(groupedRules());
};

it('uses the compact switch to toggle the selected rule once without opening its editor or management menu', async () => {
  const rule = groupedRules()[0];
  await reloadScreenWithRules([rule]);
  expect(root.root.findByType(UiSwitch).props).toMatchObject({ size: 'compact', value: true });
  jest.mocked(database.updateRule).mockImplementationOnce(async () => {
    jest.mocked(database.getAllRules).mockResolvedValue([{ ...rule, isActive: false }]);
  });
  const control = () => root.root.findAll(node => node.props.accessibilityRole === 'switch' &&
    node.props.accessibilityLabel === '启用规则A' && typeof node.props.onPress === 'function').at(-1)!;
  await act(async () => { control().props.onPress(); });
  expect(database.updateRule).toHaveBeenCalledTimes(1);
  expect(database.updateRule).toHaveBeenLastCalledWith('A', { isActive: false });
  expect(root.root.findByType(UiSwitch).props.value).toBe(false);
  expect(root.root.findAllByType(RuleSamplePanel)).toHaveLength(0);
  expect(root.root.findByType(RuleRowActions).props.visible).toBe(false);
  await act(async () => { control().props.onPress(); });
  expect(database.updateRule).toHaveBeenCalledTimes(2);
  expect(database.updateRule).toHaveBeenLastCalledWith('A', { isActive: true });
});

it('opens only the selected folder, restores the root scroll position, and handles Android back one level at a time', async () => {
  await loadFolders();
  const list = () => root.root.findByType(FlatList);
  expect(list().props.data.map((entry: { id: string }) => entry.id)).toEqual([folderFixture.id, 'A', 'C']);
  await act(async () => { list().props.onScroll({ nativeEvent: { contentOffset: { y: 120 } } }); });
  await press(`打开文件夹${folderFixture.name}`);
  expect(list().props.data.map((entry: { id: string }) => entry.id)).toEqual(['B', 'D']);
  expect(button('返回规则列表')).toBeDefined();
  await act(async () => { expect(hardwareBack()).toBe(true); });
  expect(list().props.data.map((entry: { id: string }) => entry.id)).toEqual([folderFixture.id, 'A', 'C']);
  expect(list().props.contentOffset).toEqual({ x: 0, y: 120 });
  expect(mockRouter.back).not.toHaveBeenCalled();
  await act(async () => { expect(hardwareBack()).toBe(false); });
});

it('defaults a new rule to the current folder and keeps folder selection independent of supplier association', async () => {
  await loadFolders();
  await press(`打开文件夹${folderFixture.name}`);
  await press('新增解析规则');
  expect(sample().props.rule.folderId).toBe(folderFixture.id);
  await input('规则名称', '文件夹内新增');
  await act(async () => { sample().props.onAssign(0, 'model', 2); });
  await act(async () => { sample().props.onAssign(1, 'quantity', 2); });
  await press('选择规则文件夹');
  await act(async () => { root.root.findAllByType(RuleOptionPicker).find(picker =>
    picker.props.title === '选择规则文件夹')!.props.onSelect(''); });
  expect(sample().props.rule).toMatchObject({ folderId: '', supplierId: '', supplierName: '' });
  await act(async () => { await root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addRule).toHaveBeenCalledWith(expect.objectContaining({ name: '文件夹内新增', folderId: '' }));
});

it('sorts only the current folder and merges its order into the complete rule order', async () => {
  await loadFolders();
  await press(`打开文件夹${folderFixture.name}`);
  await press('管理解析规则');
  expect(root.root.findByType(RuleFolderManager).props.currentFolderId).toBe(folderFixture.id);
  await act(async () => { root.root.findByType(RuleFolderManager).props.onSortRules(); });
  expect(root.root.findAllByType(GestureDetector)).toHaveLength(2);
  const gesture = root.root.findAllByType(GestureDetector)[0].props.gesture as ReturnType<typeof Gesture.Pan>;
  await act(async () => {
    gesture.handlers.onStart?.(panEvent);
    gesture.handlers.onUpdate?.({ ...panEvent, translationY: 180 });
    gesture.handlers.onFinalize?.({ ...panEvent, state: State.CANCELLED }, false);
  });
  await press('完成排序');
  expect(database.setRulesDisplayOrder).toHaveBeenCalledWith(['A', 'D', 'C', 'B']);
  expect(root.root.findByType(FlatList).props.data.map((rule: database.QRCodeRule) => rule.id)).toEqual(['B', 'D']);
});

it('moves a rule from inside a folder and can return it to the ungrouped list', async () => {
  const secondFolder = { ...folderFixture, id: 'sea-folder', name: '极海', displayOrder: 2 };
  jest.mocked(database.getAllRuleFolders).mockResolvedValue([folderFixture, secondFolder]);
  await reloadScreenWithRules(groupedRules());
  const displayedIds = () => root.root.findByType(FlatList).props.data.map((item: { id: string }) => item.id);
  await press(`打开文件夹${folderFixture.name}`);
  await press('管理规则B');
  await press('移动到文件夹');
  const actions = () => root.root.findByType(RuleRowActions);
  await act(async () => { actions().findByType(AppModalActions).props.onPrimaryPress(); });
  expect(actions().props.title).toBe('管理规则');
  await press('移动到文件夹');
  await act(async () => { actions().props.onClose(); });
  expect(actions().props.visible).toBe(false);
  expect(database.moveRulesToFolder).not.toHaveBeenCalled();
  await press('管理规则B');
  await press('移动到文件夹');
  expect(actions().props.options.map((item: { value: string }) => item.value)).toEqual(['', secondFolder.id]);
  const choose = (value: string) => act(async () => {
    await actions().props.options.find((item: { value: string }) => item.value === value).onPress();
  });
  jest.mocked(database.moveRulesToFolder).mockRejectedValueOnce(new Error('移动失败测试'));
  await choose(secondFolder.id);
  expect(database.moveRulesToFolder).toHaveBeenCalledWith(['B'], secondFolder.id);
  expect(displayedIds()).toEqual(['B', 'D']);
  expect(actions().props.visible).toBe(true);
  expect(require('@/components/CustomAlert').useCustomAlert().showError).toHaveBeenCalledWith('移动失败测试');
  jest.mocked(database.moveRulesToFolder).mockResolvedValueOnce();
  jest.mocked(database.getAllRules).mockResolvedValue(groupedRules().map(rule => rule.id === 'B' ? { ...rule, folderId: secondFolder.id } : rule));
  await choose(secondFolder.id);
  expect(displayedIds()).toEqual(['D']);
  await press('返回规则列表');
  await press(`打开文件夹${secondFolder.name}`);
  expect(displayedIds()).toEqual(['B']);
  await press('管理规则B');
  await press('移动到文件夹');
  expect(actions().props.options[0]).toMatchObject({ value: '', label: '移回未分组' });
  jest.mocked(database.moveRulesToFolder).mockResolvedValueOnce();
  jest.mocked(database.getAllRules).mockRejectedValueOnce(new Error('列表刷新失败'));
  await choose('');
  expect(database.moveRulesToFolder).toHaveBeenLastCalledWith(['B'], null);
  expect(actions().props.visible).toBe(false);
  expect(displayedIds()).toEqual([]);
  await press('返回规则列表');
  expect(displayedIds()).toEqual([folderFixture.id, secondFolder.id, 'A', 'B', 'C']);
});

it('requires a separate confirmation before deleting a rule through its menu', async () => {
  await loadFolders();
  await press('管理规则A');
  await press('删除规则');
  expect(database.deleteRule).not.toHaveBeenCalled();
  const confirm = require('@/components/CustomAlert').useCustomAlert().showConfirm;
  expect(confirm).toHaveBeenCalledWith('确认删除', expect.stringContaining('A'), expect.any(Function), true);
  await act(async () => { await confirm.mock.calls[0][2](); });
  expect(database.deleteRule).toHaveBeenCalledWith('A');
});
