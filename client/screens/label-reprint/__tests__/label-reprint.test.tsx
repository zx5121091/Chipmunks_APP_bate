import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Animated, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaFrameContext } from 'react-native-safe-area-context';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppPillToast } from '@/components/AppPillToast';
import { AppPressable } from '@/components/AppPressable';
import { Colors, getStatusTextColors, Spacing } from '@/constants/theme';
import {
  activateInternalLabelCorrection, cancelInternalLabelCorrection, createInternalLabelTasks, findExistingInternalLabelPackage,
  loadInternalLabelTasks, queryInternalLabelStock, type InternalLabelStock,
} from '@/utils/internalLabels';
import LabelReprintScreen from '../index';
import { RelabelKeyboardInsets } from '@/components/RelabelKeyboardInsets';
import * as db from '@/utils/database';
import { feedbackAccountSwitched, feedbackError, feedbackPrintResult, feedbackQueryFailed } from '@/utils/feedback';
import { preflightRelabel } from '@/utils/labelReprint';
import { formatPrintTaskTime } from '@/utils/printTaskTime';
import {
  applyLabelQuantityCorrection, IgnoredLabelReprintScan,
  parseLabelCorrectionQuantity, prepareLabelReprint, submitLabelReprint, type LabelReprintTask,
} from '@/utils/labelReprint';

let mockFocus: () => (() => void) | undefined;
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/utils/portableSettings', () => {
  const storage = require('@react-native-async-storage/async-storage');
  return {
    PORTABLE_RELABEL_PREFIXES: jest.requireActual('@/utils/portableSettings').PORTABLE_RELABEL_PREFIXES,
    getPortableSetting: storage.getItem,
    setPortableSetting: storage.setItem,
    listPortableEntries: async (prefix: string) => storage.multiGet(
      (await storage.getAllKeys()).filter((key: string) => key.startsWith(prefix)),
    ),
    changePortableEntries: async (entries: [string, string | null][]) => {
      for (const [key, value] of entries) {
        if (value === null) await storage.removeItem(key);
        else await storage.setItem(key, value);
      }
    },
  };
});
let mockBlur: (() => void) | undefined;
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => (() => void) | undefined) => require('react').useEffect(() => {
    mockFocus = callback;
    mockBlur = callback();
    return () => mockBlur?.();
  }, [callback]),
}));
jest.mock('@/hooks/useTheme', () => {
  const theme = require('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }),
}));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/CustomAlert', () => ({ CustomAlert: 'Alert' }));
jest.mock('@/components/UiRedesign', () => ({ UiToolbarButton: 'Button', UiTabHeader: 'TabHeader' }));
jest.mock('@/components/WarehouseScanInput', () => ({ WarehouseScanInput: 'Scanner' }));
jest.mock('@/utils/feedback', () => ({ feedbackAccountSwitched: jest.fn(), feedbackPrintResult: jest.fn(), feedbackError: jest.fn(), feedbackQueryFailed: jest.fn() }));
jest.mock('@/utils/labelReprint', () => ({
  getApmLabelTemplate: jest.requireActual('@/utils/labelReprint').getApmLabelTemplate,
  resolveLabelReprintSupplier: jest.requireActual('@/utils/labelReprint').resolveLabelReprintSupplier,
  preflightRelabel: jest.fn(),
  prepareLabelReprint: jest.fn(), submitLabelReprint: jest.fn(),
  parseLabelCorrectionQuantity: jest.fn(), applyLabelQuantityCorrection: jest.fn(),
  LabelReprintValidationError: class extends Error { title = '无法补打'; },
  IgnoredLabelReprintScan: class extends Error {},
  getLabelPrintCopies: (job: { printedCopies?: number; status: string; internalAction?: string }) => job.printedCopies ?? (job.status === 'submitted' ? 2 : job.internalAction === 'create' ? 1 : 2),
}));
jest.mock('@/utils/internalLabels', () => ({
  activateInternalLabelCorrection: jest.fn(), cancelInternalLabelCorrection: jest.fn(),
  createInternalLabelTasks: jest.fn(), findExistingInternalLabelPackage: jest.fn(),
  loadInternalLabelTasks: jest.fn(), queryInternalLabelStock: jest.fn(),
}));

const task = (id: string, overrides: Partial<LabelReprintTask> = {}): LabelReprintTask => ({
  id, model: id, version: 'V1', batch: 'LOT-1', quantity: 250, traceNo: 'TRACE-1', boxNo: '',
  supplier: '南京沁恒微电子股份有限公司', sourceQr: ` ${id},250,TRACE-1 `,
  createdAt: '2026-10-14T08:00:00.000Z', updatedAt: '2026-10-14T08:00:00.000Z',
  status: 'pending', lastError: '', lastMessage: '', attemptCount: 0,
  record: { model: id, version: 'V1', batch: 'LOT-1', quantity: 250, production_date: '',
    trace_no: 'TRACE-1', source_no: '', supplier: '南京沁恒微电子股份有限公司', package: '', source_qr: ` ${id},250,TRACE-1 ` },
  ...overrides,
});

const defer = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
};

// Model Android's two selection points: focus, then the first focused layout.
// A keyboard resize or a newly visible "恢复" row can put that layout between keys.
async function typeAcrossLayout(input: TestRenderer.ReactTestInstance, keys: string, layout: () => void) {
  const initial = input.props.value as string;
  const nativeSelect = input.props.selectTextOnFocus;
  const setSelection = jest.fn();
  await act(async () => {
    input.props.onFocus?.({ currentTarget: { isFocused: () => true, setSelection } });
  });
  const selected = nativeSelect || setSelection.mock.calls.some(([start, end]) => start === 0 && end === initial.length);
  await act(async () => { input.props.onChangeText((selected ? '' : initial) + keys[0]); });
  expect(input.props.value).toBe(keys[0]);
  await act(async () => { layout(); });
  expect(input.props.value).toBe(keys[0]);
  const afterLayout = input.props.selectTextOnFocus ? '' : input.props.value;
  await act(async () => { input.props.onChangeText(afterLayout + keys[1]); });
  expect(input.props.value).toBe(keys);
  expect(setSelection).toHaveBeenCalledTimes(initial.length ? 1 : 0);
}

describe('label reprint page visit', () => {
  let root: TestRenderer.ReactTestRenderer;
  let windowDimensionsSpy: jest.SpyInstance;
  beforeEach(async () => {
    await AsyncStorage.clear();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    jest.clearAllMocks();
    windowDimensionsSpy = jest.spyOn(require('react-native'), 'useWindowDimensions')
      .mockReturnValue({ width: 320, height: 480, scale: 1, fontScale: 1 });
    jest.mocked(loadInternalLabelTasks).mockResolvedValue({ tasks: [], unreadableIds: [] });
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValue(false);
    jest.mocked(prepareLabelReprint).mockImplementation(async (raw) => task(raw.trim()));
    jest.mocked(submitLabelReprint).mockImplementation(async (prepared) => ({ ...prepared, status: 'submitted', printedCopies: prepared.internalAction === 'create' ? 1 : 2 }));
    jest.mocked(parseLabelCorrectionQuantity).mockImplementation((raw) => {
      const value = Number(raw);
      if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(value) || value <= 0) throw new Error('请输入大于 0 的整数');
      return value;
    });
    jest.mocked(applyLabelQuantityCorrection).mockImplementation(async (original, quantity) => {
      const traceNo = quantity === original.quantity || !original.traceNo ? original.traceNo : 'TRACE-2';
      const sourceQr = `${original.model},${quantity},${traceNo}`;
      return { ...original, quantity, traceNo, sourceQr,
        quantityCorrection: quantity === original.quantity ? undefined : { originalQuantity: original.quantity, originalTraceNo: original.traceNo },
        record: { ...original.record, quantity, trace_no: traceNo, source_qr: sourceQr } };
    });
    await act(async () => { root = TestRenderer.create(<LabelReprintScreen />); });
  });
  afterEach(async () => {
    await act(async () => { root.unmount(); });
    windowDimensionsSpy.mockRestore();
    jest.useRealTimers();
  });
  const scanners = () => root.root.findAllByType('Scanner' as unknown as React.ElementType);
  const scanner = () => scanners().find(({ props }) => props.actionLabel === '补打标签' || props.actionLabel === '扫描标签')!;
  const stockScanner = () => scanners().find(({ props }) => props.accessibilityLabel === '存货编码')!;
  const buttons = (label: string) => root.root.findAllByType('Button' as unknown as React.ElementType)
    .filter((node) => node.props.label === label || node.props.accessibilityLabel === label);
  // The screen mock preserves props but skips AnimatedButton's inner 100% width.
  const realButtonStyles = async (props: Record<string, unknown>) => {
    const ActualUiToolbarButton = jest.requireActual('@/components/UiRedesign').UiToolbarButton;
    let rendered!: TestRenderer.ReactTestRenderer;
    await act(async () => { rendered = TestRenderer.create(<ActualUiToolbarButton {...props} />); });
    try {
      return {
        slot: StyleSheet.flatten(rendered.root.findByType(Animated.View).props.style),
        touch: StyleSheet.flatten(rendered.root.findByType(TouchableOpacity).props.style),
      };
    } finally {
      await act(async () => { rendered.unmount(); });
    }
  };
  const checkInlineAction = async (label: string, maxWidth = '35%') => {
    expect(buttons(label)).toHaveLength(1);
    const { slot, touch } = await realButtonStyles(buttons(label)[0].props);
    expect(touch).toMatchObject({ width: 'auto', minWidth: 48, minHeight: 48 });
    expect(slot).toMatchObject({ flexGrow: 0, maxWidth });
    expect(slot.width).not.toBe('100%');
  };
  const choice = (label: string) => root.root.findAllByType(AppPressable)
    .find(node => node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === label)!;
  const text = () => root.root.findAllByType(Text).map((node) => node.props.children).flat().join('');
  const scan = async (raw: string) => {
    await act(async () => { scanner().props.onChangeText(raw); });
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: raw } }); });
  };
  const numberInput = (label: string) => root.root.findAllByType(TextInput)
    .find(node => node.props.accessibilityLabel === label)!;
  const rowText = (row: TestRenderer.ReactTestInstance) => row.findAllByType(Text).map(node => node.props.children);
  const recentRows = () => root.root.findAllByType(View).filter(row => row.props.testID === 'label-reprint-recent-task').map(rowText);
  const taskList = () => root.root.findByProps({ testID: 'label-reprint-task-list' });
  const listRows = () => taskList().findAllByType(View).filter(row => row.props.testID === 'label-reprint-task').map(rowText);

  it('highlights only the active scan mode, never the new-label shortcut', async () => {
    const selected = () => ['新建标签', '改标打印', '修改数量', '取消修改']
      .filter(label => buttons(label)[0]?.props.primary);
    expect(selected()).toEqual([]);
    expect(text()).toContain('补打模式');
    await act(async () => { buttons('新建标签')[0].props.onPress(); });
    expect(selected()).toEqual([]);
    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { buttons('改标打印')[0].props.onPress(); });
    expect(selected()).toEqual(['改标打印']);
    await act(async () => { buttons('退出改标打印')[0].props.onPress(); });
    await act(async () => { buttons('修改数量')[0].props.onPress(); });
    expect(selected()).toEqual(['取消修改']);
    await act(async () => { buttons('取消修改')[0].props.onPress(); });
    expect(selected()).toEqual([]);
    expect(scanner().props.actionLabel).toBe('补打标签');
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  function prepareApmSample() {
    const raw = 'APM32F402TBU7/CYAR3/QFN36/801204300036/478/2527/BT212607170031-3/ZAVTXH3KPS.02';
    const rule: db.QRCodeRule = { id: 'apm', name: '极海', description: '', separator: '/', isActive: true,
      fieldOrder: ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo'], created_at: '', updated_at: '' };
    const original = task('APM32F402TBU7', { version: '801204300036', supplier: '珠海极海半导体有限公司', sourceQr: raw,
      quantityEditContext: { rule, fields: db.parseWithRule(raw, rule).standardFields } });
    original.record = { ...original.record, supplier: original.supplier };
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(original);
    return { raw, rule, original };
  }

  it('preserves the first Android letter and digit when relabel inputs resize between keys', async () => {
    const { raw } = prepareApmSample();
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const lookup = jest.spyOn(db, 'getInventoryBindingsByModel').mockResolvedValue([]);
    try {
      await act(async () => { buttons('改标打印')[0].props.onPress(); });
      await scan(raw);
      const keyboard = root.root.findByType(RelabelKeyboardInsets);
      const serialize = root.root.findAll(node => node.props.accessibilityRole === 'checkbox')[0];
      await act(async () => { serialize.props.onPress(); });
      for (const [caption, keys, height] of [['DEVICE', 'LX', 180], ['QTY', '82', 205], ['份数', '12', 220]] as const) {
        const input = numberInput(caption);
        await typeAcrossLayout(input, keys, () => {
          keyboard.props.onChange(height);
          jest.advanceTimersByTime(500);
        });
        expect(numberInput(caption)).toBe(input);
        expect(scanner().props.autoFocus).toBe(false);
      }
      expect(lookup).toHaveBeenCalledWith('L');
      expect(numberInput('DEVICE').props.value).toBe('LX');
      expect(preflightRelabel).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); os.restore(); }
  });

  it('captures one supplier label, keeps the edited form, preflights before printing and stays in relabel mode', async () => {
    const { raw, rule, original } = prepareApmSample();
    const rules = jest.spyOn(db, 'getActiveRules').mockResolvedValue([rule]);
    try {
      await act(async () => { buttons('改标打印')[0].props.onPress(); });
      await scan(raw);
      expect(submitLabelReprint).not.toHaveBeenCalled();
      expect(scanner().props.editable).toBe(false);
      expect(scanner().props.autoFocus).toBe(false);
      const field = numberInput('DATE');
      const captionWidth = (caption: string) => StyleSheet.flatten(
        root.root.findAllByType(Text).find(node => node.props.children === caption)!.props.style).width;
      for (const caption of ['LOT NO', 'PKG', 'P/N', 'QTY', 'DATE', 'T/C', 'BOX ID']) {
        expect(captionWidth(caption)).toBe(captionWidth('DEVICE'));
      }
      await act(async () => { field.props.onChangeText('123456789012345'); });
      expect(numberInput('DATE')).toBe(field);
      const editor = root.root.findByProps({ testID: 'relabel-editor' });
      const measure = async (width: number, height: number) => {
        await act(async () => { editor.props.onLayout({ nativeEvent: { layout: { width, height } } }); });
        expect(numberInput('DATE')).toBe(field);
        expect(field.props.value).toBe('123456789012345');
        expect(captionWidth('BOX ID')).toBe(captionWidth('DEVICE'));
        const { fontSize, minHeight } = StyleSheet.flatten(field.props.style);
        const icon = root.root.findByProps({ name: 'square' });
        return { fontSize, minHeight, iconSize: icon.props.size };
      };
      const pda = await measure(320, 480);
      const middle = await measure(360, 560);
      const redmi = await measure(393, 650);
      for (const key of ['fontSize', 'minHeight', 'iconSize'] as const) {
        expect(pda[key]).toBeLessThan(middle[key]);
        expect(middle[key]).toBeLessThan(redmi[key]);
      }
      expect(await measure(320, 240)).toEqual(pda);
      const normalCaption = captionWidth('DEVICE');
      windowDimensionsSpy.mockReturnValue({ width: 320, height: 640, scale: 1.25, fontScale: 1.3 });
      await act(async () => { root.update(<LabelReprintScreen />); });
      expect(captionWidth('DEVICE')).toBeGreaterThan(normalCaption);
      expect(captionWidth('P/N')).toBe(captionWidth('BOX ID'));
      expect(numberInput('DATE')).toBe(field);
      await act(async () => { numberInput('DATE').props.onChangeText('2201'); });
      const toggle = root.root.findAll(node => node.props.accessibilityRole === 'checkbox')[0];
      await act(async () => { toggle.props.onPress(); });
      const count = numberInput('份数');
      const fields = editor.findByType(ScrollView);
      const actions = editor.findAllByType(View).find(node => node.props.testID === 'relabel-print-actions')!;
      const card = editor.findAllByType(Animated.View).find(node =>
        StyleSheet.flatten(node.props.style).borderRadius !== undefined)!;
      expect(fields.props).toMatchObject({ keyboardDismissMode: 'none', keyboardShouldPersistTaps: 'handled' });
      expect(fields.findAllByType(TextInput).map(node => node.props.accessibilityLabel)).toContain('BOX ID');
      expect(actions.findByType(TextInput)).toBe(count);
      expect(actions.findAllByType('Button' as unknown as React.ElementType).map(node => node.props.label)).toEqual(['打印 1 份']);
      const insets = editor.findByType(RelabelKeyboardInsets);
      const frame = StyleSheet.flatten(editor.props.style);
      await act(async () => { insets.props.onChange(220); });
      expect(StyleSheet.flatten(card.props.style).marginBottom).toBe(220);
      expect(StyleSheet.flatten(actions.props.style).transform).toEqual([{ translateY: -220 }]);
      expect(StyleSheet.flatten(editor.props.style)).toEqual(frame);
      expect(numberInput('DATE')).toBe(field);
      expect(numberInput('份数')).toBe(count);
      expect(count.props.returnKeyType).toBe('done');
      await act(async () => { count.props.onChangeText('3'); });
      const dismissKeyboard = jest.spyOn(Keyboard, 'dismiss');
      try {
        await act(async () => { count.props.onSubmitEditing({ nativeEvent: { text: '3' } }); });
        expect(dismissKeyboard).toHaveBeenCalledTimes(1);
        expect(numberInput('份数').props.value).toBe('3');
        expect(preflightRelabel).not.toHaveBeenCalled();
      } finally {
        dismissKeyboard.mockRestore();
      }
      expect(text()).toContain('ZAVTXH3KPS.04');
      const preflight = defer<void>();
      jest.mocked(preflightRelabel).mockImplementationOnce(async () => {
        await preflight.promise;
        throw new Error('第 3 份超宽');
      });
      const closeTarget = () => editor.findAllByType(AppPressable).find(node => node.props.accessibilityLabel === '关闭')!;
      const initialClose = closeTarget();
      const dismissOnPrint = jest.spyOn(Keyboard, 'dismiss');
      try {
        await act(async () => { buttons('打印 3 份')[0].props.onPress(); });
        expect(dismissOnPrint).toHaveBeenCalledTimes(1);
        expect(closeTarget()).toBe(initialClose);
        expect(initialClose.props.disabled).toBe(true);
        expect(numberInput('DATE')).toBe(field);
        await act(async () => { preflight.resolve(); });
        expect(closeTarget()).toBe(initialClose);
        expect(initialClose.props.disabled).toBe(false);
      } finally {
        dismissOnPrint.mockRestore();
      }
      await act(async () => { insets.props.onChange(0); });
      expect(StyleSheet.flatten(card.props.style).marginBottom).toBeUndefined();
      expect(StyleSheet.flatten(actions.props.style).transform).toBeUndefined();
      expect(text()).toContain('第 3 份超宽');
      expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['failed']]);
      expect(numberInput('DATE').props.value).toBe('2201');
      expect(submitLabelReprint).not.toHaveBeenCalled();
      const restoreDate = editor.findByProps({ accessibilityLabel: '恢复DATE原值' });
      expect(StyleSheet.flatten(restoreDate.props.style)).toMatchObject({ minHeight: 48, minWidth: 48 });
      await act(async () => { restoreDate.props.onPress(); });
      expect(numberInput('DATE').props.value).toBe('2527');
      expect(text()).not.toContain('第 3 份超宽');
      await act(async () => { numberInput('DATE').props.onChangeText('2201'); });
      jest.mocked(preflightRelabel).mockResolvedValueOnce({ validatedSession: 's', syncConfig: { ip: 'localhost', port: '1' } });
      await act(async () => { buttons('打印 3 份')[0].props.onPress(); buttons('打印 3 份')[0].props.onPress(); });
      expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['failed'], ['submitted']]);
      expect(jest.mocked(submitLabelReprint).mock.calls.map(([t]) => [t.traceNo, t.record.production_date])).toEqual([
        ['BT212607170031-3', '2201'], ['BT212607170031-4', '2201'], ['BT212607170031-5', '2201'],
      ]);
      expect(scanner().props.placeholder).toContain('改标');
      expect(recentRows()).toEqual([['改标打印', expect.stringMatching(/\d\d:\d\d$/), original.model, '已处理 3 份']]);
      await act(async () => { buttons('打印任务')[0].props.onPress(); });
      expect(text()).toContain('已处理 3 份');
    } finally { rules.mockRestore(); }
  });

  it('previews the binding of the final model and sends only the displayed template and checked P/N', async () => {
    const raw = 'APM32F103CBT6/LOT/QFN36/801204300036/20/2527/T-1/BOX-1';
    const rule: db.QRCodeRule = { id: 'apm', name: '极海', description: '', separator: '/', isActive: true,
      fieldOrder: ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo'], created_at: '', updated_at: '' };
    const rules = jest.spyOn(db, 'getActiveRules').mockResolvedValue([rule]);
    const original = task('APM32F103CBT6', { version: '801204300036', supplier: '珠海极海半导体有限公司', sourceQr: raw,
      quantityEditContext: { rule, fields: db.parseWithRule(raw, rule).standardFields } });
    original.record = { ...original.record, supplier: original.supplier, inventory_code: 'IC.OLD' };
    const stale = defer<db.InventoryBinding[]>();
    const lx = { id: 'lx', scan_model: 'LX32F103CBT6', supplier: '珠海领芯科技有限公司',
      inventory_code: 'IC.LX', versions: ['801204300050'], created_at: '' };
    const lookup = jest.spyOn(db, 'getInventoryBindingsByModel').mockResolvedValue([lx])
      .mockReturnValueOnce(stale.promise).mockResolvedValueOnce([]);
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(original);
    const edit = async (label: string, value: string) => {
      await act(async () => { numberInput(label).props.onChangeText(value); });
      await act(async () => { await jest.advanceTimersByTimeAsync(250); });
    };
    try {
      await act(async () => { buttons('改标打印')[0].props.onPress(); });
      await scan(raw);
      await edit('DEVICE', 'SLOW');
      await edit('DEVICE', 'UNKNOWN');
      expect(text()).toContain('未绑定');
      expect(buttons('打印')[0].props.disabled).toBe(true);
      await edit('DEVICE', lx.scan_model);
      expect(text()).toContain('P/N 与该型号不匹配');
      expect(buttons('打印')[0].props.disabled).toBe(true);
      await edit('P/N', '801204300050');
      await act(async () => { stale.resolve([]); });
      expect(text()).toContain('珠海领芯（无 Logo）');
      expect(text()).not.toContain('未绑定');
      expect(buttons('打印')[0].props.disabled).toBe(false);
      expect(preflightRelabel).not.toHaveBeenCalled();

      // The binding changes between preview and pressing print. Never silently switch the logo.
      lookup.mockResolvedValue([{ ...lx, supplier: original.supplier }]);
      await act(async () => { buttons('打印')[0].props.onPress(); });
      expect(preflightRelabel).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
      expect(text()).toContain('物料绑定已变化');
      await act(async () => { await jest.advanceTimersByTimeAsync(250); });
      expect(text()).toContain('极海（带 Logo）');
      await act(async () => { root.root.findByProps({ accessibilityLabel: '恢复DEVICE原值' }).props.onPress(); });
      await act(async () => { root.root.findByProps({ accessibilityLabel: '恢复P/N原值' }).props.onPress(); });
      expect(text()).not.toContain('物料绑定已变化');
      expect(text()).not.toContain('珠海领芯（无 Logo）');
      lookup.mockResolvedValue([lx]);
      await edit('DEVICE', lx.scan_model);
      await edit('P/N', '801204300050');
      expect(text()).toContain('珠海领芯（无 Logo）');
      jest.mocked(preflightRelabel).mockResolvedValueOnce({ validatedSession: 's', syncConfig: { ip: 'localhost', port: '1' } });
      await act(async () => { buttons('打印')[0].props.onPress(); });
      const [printed] = jest.mocked(submitLabelReprint).mock.calls[0];
      expect(printed.supplier).toBe(lx.supplier);
      expect(printed.record).toMatchObject({ supplier: lx.supplier, inventory_code: lx.inventory_code,
        source_qr: 'LX32F103CBT6/LOT/QFN36/801204300050/20/2527/T-1/BOX-1' });
      expect(jest.mocked(preflightRelabel).mock.calls[0][0]).toEqual([printed.record]);
    } finally { lookup.mockRestore(); rules.mockRestore(); }
  });

  it('retries a failed lookup, shows generic P/N limits and updates the VER caption and fallback without losing focus', async () => {
    const raw = 'LX32F003F6P6/LOT/QFN36/811206700006/20/2527/T-1/BOX-1';
    const rule: db.QRCodeRule = { id: 'lx', name: '极海', description: '', separator: '/', isActive: true,
      fieldOrder: ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo'], created_at: '', updated_at: '' };
    const source = task('LX32F003F6P6', { supplier: '珠海领芯科技有限公司', version: '811206700006', sourceQr: raw,
      quantityEditContext: { rule, fields: db.parseWithRule(raw, rule).standardFields } });
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(source);
    const lookup = jest.spyOn(db, 'getInventoryBindingsByModel').mockRejectedValueOnce(Error('database busy'))
      .mockResolvedValue([{ id: 'generic', scan_model: 'NEW', supplier: '珠海极海半导体有限公司', inventory_code: 'IC.NEW', created_at: '' }]);
    const settle = async () => act(async () => { await jest.advanceTimersByTimeAsync(250); });
    try {
      await act(async () => { buttons('改标打印')[0].props.onPress(); });
      await scan(raw);
      await act(async () => { numberInput('DEVICE').props.onChangeText('NEW'); });
      expect(buttons('打印')[0].props.disabled).toBe(true);
      await settle();
      expect(text()).toContain('暂时无法查询物料绑定');
      expect(text()).not.toContain('database busy');
      await act(async () => { root.root.findByProps({ accessibilityLabel: '重新核对物料绑定' }).props.onPress(); });
      await settle();
      expect(text()).toContain('极海（带 Logo）');
      expect(text()).toContain('通用绑定，请核对 P/N 811206700006');
      const version = numberInput('P/N');
      await act(async () => { version.props.onChangeText('V1'); });
      expect(numberInput('VER')).toBe(version);
      expect(text()).not.toContain('通用绑定，请核对');
      await settle();
      expect(text()).toContain('P/N IC.NEW');
      await act(async () => { root.root.findByProps({ accessibilityLabel: '恢复VER原值' }).props.onPress(); });
      await settle();
      expect(numberInput('P/N')).toBe(version);
      expect(text()).toContain('通用绑定，请核对 P/N 811206700006');
      expect(preflightRelabel).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally { lookup.mockRestore(); }
  });

  it('cancels the draft without printing and accepts a fresh label in relabel mode', async () => {
    const rule: db.QRCodeRule = { id: 'fixture', name: '供应商', description: '', separator: ',', isActive: true,
      fieldOrder: ['model', 'quantity', 'traceNo'], created_at: '', updated_at: '' };
    const prepared = (model: string) => {
      const raw = `${model},250,TRACE-1`;
      return task(model, { sourceQr: raw, quantityEditContext: { rule, fields: db.parseWithRule(raw, rule).standardFields } });
    };
    const first = prepared('FIRST');
    const second = prepared('SECOND');
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    await act(async () => { buttons('改标打印')[0].props.onPress(); });
    await scan(first.sourceQr);
    await act(async () => { numberInput('QTY').props.onChangeText('12'); });
    const relabelModal = root.root.findAllByType(Modal)
      .find(node => node.findAllByProps({ testID: 'relabel-editor' }).length > 0)!;
    await act(async () => { relabelModal.props.onRequestClose({}); });
    expect(scanner().props.editable).toBe(true);
    expect(preflightRelabel).not.toHaveBeenCalled();
    await scan(second.sourceQr);
    expect(numberInput('型号').props.value).toBe('SECOND');
    expect(numberInput('QTY').props.value).toBe('250');
  });

  it('keeps a history read failure visible across a successful scan and recovers the missing jobs on retry', async () => {
    const history = defer<void>();
    const submission = defer<LabelReprintTask>();
    jest.mocked(loadInternalLabelTasks).mockImplementationOnce(async () => {
      await history.promise;
      throw new Error('read failed');
    }).mockResolvedValueOnce({ tasks: [task('SAVED-JOB')], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(text()).not.toContain('暂无打印任务');
    await act(async () => { buttons('稍后')[0].props.onPress(); });
    jest.mocked(submitLabelReprint).mockReturnValueOnce(submission.promise);
    await scan('NEW-SCAN');
    await act(async () => { history.resolve(); });
    await act(async () => { submission.resolve(task('NEW-SCAN', { status: 'submitted' })); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(text()).toContain('内部标签任务未能加载');
    await act(async () => { buttons('重新加载任务')[0].props.onPress(); });
    expect(text()).toContain('SAVED-JOB');
    expect(text()).toContain('NEW-SCAN');
    expect(text()).not.toContain('内部标签任务未能加载');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('updates a restored live task on receipt and ignores callbacks belonging to a previous visit', async () => {
    const live = task('PRINT-IN-FLIGHT', { internalPackageId: 'PACK', internalAction: 'create', status: 'submitting' });
    const completed = { ...live, status: 'submitted' as const, printedCopies: 1 as const };
    const history = jest.mocked(loadInternalLabelTasks);
    history.mockResolvedValue({ tasks: [live], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    const previousVisit = history.mock.lastCall![0]!;
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    const currentVisit = history.mock.lastCall![0]!;
    await act(async () => { previousVisit(completed); });
    expect(text()).toContain('正在提交');
    await act(async () => { currentVisit(completed); });
    expect(text()).toContain('已提交同步助手');
    expect(text()).not.toContain('正在提交');
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('rechecks ERP stock before printing and requires a new confirmation if the quantity changed', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '电阻', specification: '0402', quantity: 100 };
    const current = { ...stock, quantity: 60 };
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([stock]).mockRejectedValueOnce(new Error('ERP 离线')).mockResolvedValue([current]);
    jest.mocked(createInternalLabelTasks).mockResolvedValue([]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    await act(async () => { buttons('全部')[0].props.onPress(); });
    expect(numberInput('每张数量').props.value).toBe('100');
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    expect(text()).toContain('ERP 离线');
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['failed']]);
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    expect(text()).toContain('现存 60');
    expect(numberInput('每张数量').props.value).toBe('100');
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledWith(current, [60], { allowExistingStock: false });
  });

  it('orders even unfinished receipts by creation time and identifies damaged tasks', async () => {
    const older = task('older-pending', { internalPackageId: 'OLD', internalAction: 'create' });
    const newer = task('newer-submitted', { internalPackageId: 'NEW', internalAction: 'create',
      status: 'submitted', createdAt: '2026-10-15T08:00:00.000Z' });
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: [older, newer], unreadableIds: ['broken-job'] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(recentRows()[0]).toContain(newer.model);
    expect(text()).toContain('1 条内部标签任务记录异常');
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    const list = root.root.findByProps({ testID: 'label-reprint-task-list' });
    const rows = list.findAllByType(Text).map(node => node.props.children);
    expect(rows).toContain(older.model);
    expect(rows.indexOf(older.model)).toBeGreaterThan(rows.indexOf(newer.model));
    expect(rows.join('')).toContain('编号：broken-job');
  });
  const quantityInput = () => numberInput('正确数量');

  it('keeps all interrupted relabel actions content-sized in the wrapping task row', async () => {
    for (const state of ['ready', 'unknown']) {
      await AsyncStorage.setItem('relabel_job_v1:' + state, JSON.stringify({
        id: state, model: 'APM32', total: 3, next: 1, state,
        trace: '', box: '', message: '', created: '2026-10-15T12:00:00.000Z',
      }));
    }
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    for (const label of ['已出纸，继续', '核对后重试', '继续打印']) {
      expect(StyleSheet.flatten(buttons(label)[0].parent!.props.style)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
      await checkInlineAction(label, '48%');
    }
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('asks about the exact relabel part and offers a separate acknowledgement without sending another print', async () => {
    await AsyncStorage.setItem('relabel_job_v1:batch', JSON.stringify({
      id: 'batch', model: 'APM32', total: 3, next: 1, state: 'unknown',
      trace: 'TRACE-2', box: 'BOX-B', message: '', created: '2026-10-15T12:00:00.000Z',
    }));
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(text()).toContain('第 2 份待核对出纸');
    await act(async () => { buttons('核对后重试')[0].props.onPress(); });
    const notice = () => root.root.findByType('Alert' as unknown as React.ElementType).props;
    expect(notice().title).toBe('核对第 2 份');
    expect(notice().message).toContain('TRACE-2');
    expect(notice().message).toContain('BOX-B');
    expect(notice().message).toContain('请先核对这份标签是否已出纸');
    expect(notice().message).toContain('沿用原编号提交');
    await act(async () => { notice().onClose(); });
    await act(async () => { buttons('已出纸，继续')[0].props.onPress(); });
    expect(notice().message).toContain('确认这份已经完整出纸，将从下一份继续');
    expect(submitLabelReprint).not.toHaveBeenCalled();
    expect(feedbackPrintResult).not.toHaveBeenCalled();
  });

  it('mixes four types by creation time, keeps one row per relabel batch and carries over only read-only receipts', async () => {
    const stored = { id: 'batch', model: 'APM32', total: 10, next: 8, state: 'sending',
      trace: 'TRACE-9', box: '', message: '', created: '2026-10-15T12:00:00.000Z' };
    await AsyncStorage.setItem('relabel_job_v1:batch', JSON.stringify(stored));
    const internal = task('NEW-LABEL', { internalAction: 'create', internalPackageId: 'P1',
      createdAt: '2026-10-14T12:00:00.000Z', updatedAt: '2026-10-18T12:00:00.000Z' });
    jest.mocked(loadInternalLabelTasks).mockResolvedValue({ tasks: [internal], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(recentRows()[0]).toEqual(['改标打印', formatPrintTaskTime(stored.created), 'APM32', '已处理 8/10 份 · 第 9 份待核对出纸']);
    expect(buttons('核对后重试')).toHaveLength(0);
    expect(submitLabelReprint).not.toHaveBeenCalled();

    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(task('NEW-REPRINT', { createdAt: '2026-10-16T12:00:00.000Z' }));
    await scan('NEW-REPRINT');
    expect(recentRows()[0]).toContain('NEW-REPRINT');
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(task('CHANGE', { createdAt: '2026-10-16T13:00:00.000Z' }));
    await openQuantityDialog('CHANGE');
    await act(async () => { quantityInput().props.onChangeText('42'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(recentRows().map(row => row[0])).toEqual(['修改数量', '标签补打', '改标打印']);
    expect(recentRows()[0]).toContain('42 PCS');
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(listRows().map(row => row[0]))
      .toEqual(['修改数量', '标签补打', '改标打印', '新建内部标签']);
    await act(async () => { buttons('稍后')[0].props.onPress(); });
    jest.mocked(loadInternalLabelTasks).mockResolvedValue({ tasks: [{ ...internal, createdAt: '2026-10-17T12:00:00.000Z' }], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(recentRows()[0]).toContain('NEW-LABEL');
    expect(recentRows().map(row => row[0])).toEqual(['新建内部标签', '修改数量', '标签补打']);
    expect(submitLabelReprint).toHaveBeenCalledTimes(2);
    expect(text()).not.toContain('TRACE-2');
  });
  const openQuantityDialog = async (raw = 'CORRECT-ME') => {
    await act(async () => { buttons('修改数量')[0].props.onPress(); });
    await scan(raw);
  };

  it('gives the visible internal label dialog exclusive scanner ownership and restores label reprinting on close', async () => {
    const code = 'IC.00000226.00';
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([]);
    expect(scanner().props.autoFocus).toBe(true);
    expect(scanner().props.editable).toBe(true);

    await act(async () => { scanner().props.onChangeText('UNSUBMITTED-BACKGROUND-CODE'); });
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    expect(scanner().props.autoFocus).toBe(false);
    expect(scanner().props.editable).toBe(false);
    expect(scanner().props.value).toBe('');
    expect(stockScanner().props.autoFocus).toBe(false);

    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    expect(stockScanner().props.autoFocus).toBe(true);
    expect(stockScanner().props.showSoftInputOnFocus).toBe(false);
    expect(stockScanner().props.actionLabel).toBe('查询 ERP 现存量');
    await scan('BACKGROUND-SCAN-DURING-DIALOG');
    await act(async () => { stockScanner().props.onChangeText(code); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: code } }); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(queryInternalLabelStock).toHaveBeenCalledTimes(1);
    expect(queryInternalLabelStock).toHaveBeenCalledWith('shanghai-chipmunk', code);
    expect(prepareLabelReprint).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();

    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(stockScanner()).toBeUndefined();
    expect(scanner().props.autoFocus).toBe(true);
    expect(scanner().props.editable).toBe(true);
    await scan('NEXT-LABEL');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(prepareLabelReprint).toHaveBeenCalledWith('NEXT-LABEL');

    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    expect(stockScanner().props.value).toBe('');
  });

  const sampleStock = (quantity: number): InternalLabelStock => ({
    accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
    inventoryCode: 'IC.00000742.00', inventoryName: '芯片', specification: 'QFN32', quantity,
  });

  const openStock = async (quantity: number) => {
    const item = sampleStock(quantity);
    jest.mocked(queryInternalLabelStock).mockResolvedValue([item]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: item.inventoryCode } }); });
    return item;
  };

  const internalCardHeight = () => {
    const card = root.root.findByType(AppModalCard);
    const surface = card.findAllByType(View).find(node => StyleSheet.flatten(node.props.style)?.overflow === 'hidden')!;
    return StyleSheet.flatten(surface.props.style).height as number;
  };

  it('keeps the D6 dialog still across separate header, footer and body measurements, including stale lookup events', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 349, height: 558, scale: 1.375, fontScale: 1 });
    const item = sampleStock(10455);
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([item]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    const viewport = root.root.findByProps({ testID: 'internal-label-viewport' });
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 522 } } }); });
    const card = root.root.findByType(AppModalCard);
    const measure = async (id: string, height: number) => {
      const section = card.findByProps({ testID: 'app-modal-card-' + id });
      await act(async () => { section.props.onLayout?.({ nativeEvent: { layout: { height } } }); });
    };
    const lookupSize = card.findByType(ScrollView).props.onContentSizeChange;
    const heights = [internalCardHeight()];
    await measure('header', 59);
    await measure('footer', 71);
    await act(async () => { lookupSize?.(280, 173); });
    heights.push(internalCardHeight());
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: item.inventoryCode } }); });
    const quantity = numberInput('每张数量');
    const formSize = card.findByType(ScrollView).props.onContentSizeChange;
    await measure('footer', 124);
    heights.push(internalCardHeight());
    await act(async () => { formSize(280, 151); });
    heights.push(internalCardHeight());
    await act(async () => { lookupSize?.(280, 160); });
    heights.push(internalCardHeight());
    expect(heights).toEqual(Array(heights.length).fill(heights[0]));

    const keyboard = root.root.findByType(RelabelKeyboardInsets);
    await act(async () => { keyboard.props.onChange(192); });
    const openHeight = internalCardHeight();
    expect(openHeight).toBe(330);
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { formSize(280, 126); });
    expect(internalCardHeight()).toBe(openHeight);
    expect(quantity.props.value).toBe('10455');
    await act(async () => { keyboard.props.onChange(0); });
    await act(async () => { formSize(280, 151); });
    expect(internalCardHeight()).toBe(heights[0]);
    expect(numberInput('每张数量')).toBe(quantity);
    expect(StyleSheet.flatten(card.parent!.props.style).justifyContent).toBe('flex-start');
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('keeps the manual code focused through a pending lookup and hands it directly to the numeric input', async () => {
    const pending = defer<InternalLabelStock[]>();
    const item = sampleStock(10455);
    jest.mocked(queryInternalLabelStock).mockReturnValueOnce(pending.promise);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onPressIn(); });
    const manual = stockScanner();
    await act(async () => { manual.props.onChangeText(item.inventoryCode); });
    await act(async () => { root.root.findByType(RelabelKeyboardInsets).props.onChange(170); });
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    try {
      await act(async () => { manual.props.onActionPress(); });
      expect(dismiss).not.toHaveBeenCalled();
      expect(stockScanner()).toBe(manual);
      expect(manual.props).toMatchObject({ editable: true, showSoftInputOnFocus: true, actionDisabled: true });
      await act(async () => {
        manual.props.onChangeText('LATE');
        manual.props.onSubmitEditing({ nativeEvent: { text: 'LATE' } });
      });
      expect(manual.props.value).toBe(item.inventoryCode);
      expect(queryInternalLabelStock).toHaveBeenCalledTimes(1);
      await act(async () => { pending.resolve([item]); });
      expect(dismiss).not.toHaveBeenCalled();
      expect(stockScanner()).toBeUndefined();
      expect(numberInput('每张数量').props.autoFocus).toBe(true);
    } finally { dismiss.mockRestore(); }
  });

  it('uses the Android window before onShow and keeps it through lookup, 全部 and separate confirmation', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    const frame = { x: 0, y: 0, width: 1080 / 2.75, height: 2400 / 2.75 };
    const stock = sampleStock(100);
    try {
      windowDimensionsSpy.mockReturnValue({ ...frame, scale: 2.75, fontScale: 1 });
      jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([stock]);
      jest.mocked(findExistingInternalLabelPackage).mockResolvedValueOnce(true);
      await act(async () => {
        root.update(<SafeAreaFrameContext.Provider value={frame}><LabelReprintScreen /></SafeAreaFrameContext.Provider>);
      });
      await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
      const dialog = root.root.findByType(Modal);
      const firstStyle = dialog.props.style;
      expect(StyleSheet.flatten(firstStyle)).toMatchObject({ height: frame.height, width: frame.width });
      await act(async () => { dialog.props.onShow(); });
      await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
      const input = numberInput('每张数量');
      await act(async () => { buttons('全部')[0].props.onPress(); });
      expect(input.props.value).toBe('100');
      await act(async () => { buttons('确认打印')[0].props.onPress(); });
      expect(buttons('确认另建并打印')).toHaveLength(1);
      expect(numberInput('每张数量')).toBe(input);
      expect(root.root.findByType(Modal).props.style).toBe(firstStyle);
      expect(createInternalLabelTasks).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally {
      os.restore();
    }
  });

  it('preserves the close slot and dialog height while checking existing packages and asking for separate confirmation', async () => {
    const pending = defer<boolean>();
    jest.mocked(findExistingInternalLabelPackage).mockReturnValueOnce(pending.promise);
    await openStock(100);
    await act(async () => { buttons('全部')[0].props.onPress(); });
    const card = root.root.findByType(AppModalCard);
    const height = internalCardHeight();
    const closeButton = () => card.findAllByType(AppPressable).find(node => node.props.accessibilityLabel === '关闭');
    const close = closeButton()!;
    expect(close).toBeDefined();
    const print = buttons('确认打印')[0].props.onPress;
    await act(async () => { print(); print(); });
    expect(findExistingInternalLabelPackage).toHaveBeenCalledTimes(1);
    expect(closeButton()).toBe(close);
    expect(close.props.disabled).toBe(true);
    await act(async () => { card.props.onClose(); });
    expect(stockScanner()).toBeUndefined();
    expect(internalCardHeight()).toBe(height);
    await act(async () => { pending.resolve(true); });
    expect(closeButton()).toBe(close);
    expect(close.props.disabled).toBeFalsy();
    expect(buttons('确认另建并打印')).toHaveLength(1);
    expect(card.findByProps({ accessibilityRole: 'alert' })).toBeDefined();
    expect(internalCardHeight()).toBe(height);
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('keeps the D6 stock and first numeric row in order across keyboard insets, full quantity and the existing-stock notice', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 349, height: 558, scale: 1.375, fontScale: 1 });
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValueOnce(true);
    const item = await openStock(10455);
    const card = root.root.findByType(AppModalCard);
    const viewport = root.root.findByProps({ testID: 'internal-label-viewport' });
    const keyboard = card.parent!.findByType(RelabelKeyboardInsets);
    const input = numberInput('每张数量');
    const summary = card.findByProps({ testID: 'internal-label-stock-summary' });
    const addGroup = buttons('加一组')[0];
    const assertRow = () => {
      expect(card.props.title).toBe('新建内部标签');
      expect(card.findByProps({ testID: 'internal-label-stock-summary' })).toBe(summary);
      expect(numberInput('每张数量')).toBe(input);
      expect(card.findByProps({ testID: 'app-modal-card-footer' })).toBeDefined();
      const fields = card.findByType(ScrollView).findAll(node => node.type === Text || node.type === TextInput);
      const description = fields.find(node => node.props.children === item.inventoryName + ' · ' + item.specification);
      if (description) expect(fields.indexOf(description)).toBeGreaterThan(fields.indexOf(input));
    };
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 514 } } }); });
    assertRow();
    for (const overlap of [170, 192, 204, 195, 193, 204]) {
      await act(async () => { keyboard.props.onChange(overlap); });
      expect(internalCardHeight()).toBe(514 - overlap);
      const footer = card.findByProps({ testID: 'app-modal-card-footer' });
      expect(footer.findByProps({ label: '加一组' })).toBe(addGroup);
      expect(StyleSheet.flatten(footer.props.style).paddingTop).toBe(0);
      assertRow();
    }
    await act(async () => { buttons('全部')[0].props.onPress(); });
    assertRow();
    await act(async () => { keyboard.props.onChange(0); });
    const height = internalCardHeight();
    assertRow();
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    assertRow();
    expect(internalCardHeight()).toBe(height);
    expect(input.props.value).toBe('10455');
    expect(buttons('确认另建并打印')).toHaveLength(1);
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    await act(async () => { input.props.onChangeText('1000'); });
    assertRow();
    expect(buttons('确认另建并打印')).toHaveLength(0);
  });

  it('lets actions scroll with the form in a very short window and pins them again without losing the input', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 480, scale: 1, fontScale: 1.3 });
    await openStock(100);
    const card = root.root.findByType(AppModalCard);
    const viewport = root.root.findByProps({ testID: 'internal-label-viewport' });
    const input = numberInput('每张数量');
    const scroll = card.findByType(ScrollView);
    const keyboard = root.root.findByType(RelabelKeyboardInsets);
    await act(async () => { input.props.onChangeText('30'); });
    await act(async () => {
      viewport.props.onLayout({ nativeEvent: { layout: { height: 436 } } });
      keyboard.props.onChange(226);
    });
    expect(internalCardHeight()).toBe(210);
    expect(scroll.findByProps({ label: '确认打印' })).toBe(buttons('确认打印')[0]);
    expect(scroll.findByProps({ label: '取消' })).toBe(buttons('取消')[0]);
    expect(card.findAllByType(ScrollView)).toHaveLength(1);
    await act(async () => { keyboard.props.onChange(0); });
    expect(card.findByType(ScrollView)).toBe(scroll);
    expect(scroll.findAllByProps({ label: '确认打印' })).toHaveLength(0);
    expect(buttons('确认打印')).toHaveLength(1);
    expect(numberInput('每张数量')).toBe(input);
    expect(input.props.value).toBe('30');
  });

  it('returns to scanning after a manual lookup failure and ignores a response after closing', async () => {
    const pending = defer<InternalLabelStock[]>();
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([]).mockResolvedValueOnce([sampleStock(0)])
      .mockReturnValueOnce(pending.promise);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    const height = internalCardHeight();
    await act(async () => { stockScanner().props.onPressIn(); });
    await act(async () => { stockScanner().props.onChangeText('MISSING'); });
    await act(async () => { stockScanner().props.onActionPress(); });
    expect(text()).toContain('没有可用的主仓现存量');
    expect(stockScanner().props).toMatchObject({ value: 'MISSING', showSoftInputOnFocus: false, autoFocus: true });
    expect(internalCardHeight()).toBe(height);
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: 'EMPTY' } }); });
    expect(text()).toContain('须为大于 0 的整数');
    expect(numberInput('每张数量')).toBeUndefined();
    await act(async () => { buttons('换物料')[0].props.onPress(); });
    await act(async () => { stockScanner().props.onPressIn(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: 'PENDING' } }); });
    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { pending.resolve([sampleStock(100)]); });
    expect(root.root.findAllByType(AppModalCard)).toHaveLength(0);
    expect(scanner().props.editable).toBe(true);
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
  });

  it('keeps the D6 stock and total rows readable beside content-sized actions', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 349, height: 558, scale: 1.375, fontScale: 1 });
    const item = await openStock(10455);
    expect(text()).toContain(item.inventoryCode);
    expect(text()).toContain('现存 10455');
    const summary = root.root.findByProps({ testID: 'internal-label-stock-summary' });
    const info = summary.findByType(AppPressable);
    expect(StyleSheet.flatten(info.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
    await checkInlineAction('换物料');
    await checkInlineAction('加一组');
    await act(async () => { numberInput('每张数量').props.onChangeText('10000'); });
    const total = root.root.findByProps({ children: '合计 10000 PCS · 1 张' });
    expect(StyleSheet.flatten(total.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
  });

  it('goes straight from a scan to one numeric field and ignores late scanner events while editing', async () => {
    const stock = { accountKey: 'wuxi-duneng' as const, warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'SMD.00000146.00', inventoryName: '电阻', specification: '0402', quantity: 150000 };
    windowDimensionsSpy.mockReturnValue({ width: 349, height: 558, scale: 1.375, fontScale: 1 });
    jest.mocked(queryInternalLabelStock).mockResolvedValue([stock]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { choice('无锡笃能').props.onPress(); });
    const scanProps = stockScanner().props;
    const oldForm = root.root.findByType(AppModalCard).findByType(ScrollView);
    await act(async () => { scanProps.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    expect(root.root.findByType(AppModalCard).findByType(ScrollView)).not.toBe(oldForm);
    expect(stockScanner()).toBeUndefined();
    expect(scanner().props.editable).toBe(false);
    const quantity = numberInput('每张数量');
    expect(quantity.props).toMatchObject({ value: '', autoFocus: true, keyboardType: 'number-pad', showSoftInputOnFocus: true });
    expect(numberInput('张数').props.value).toBe('1');
    expect(text()).toContain('无锡笃能 · 现存 150000');
    await act(async () => {
      root.root.findByProps({ testID: 'internal-label-viewport' }).props.onLayout({ nativeEvent: { layout: { height: 522 } } });
      root.root.findByType(RelabelKeyboardInsets).props.onChange(192);
      quantity.props.onChangeText('25000');
    });
    await act(async () => {
      scanProps.onChangeText('LATE');
      scanProps.onSubmitEditing({ nativeEvent: { text: 'LATE' } });
    });
    expect(queryInternalLabelStock).toHaveBeenCalledTimes(1);
    expect(numberInput('每张数量')).toBe(quantity);
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    expect(text()).toContain('合计 25000 PCS · 1 张');
    expect(buttons('完成输入')).toHaveLength(0);
    expect(root.root.findByType(AppModalCard).props.style.maxHeight).toBe(330);
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('puts the first numeric row above secondary actions in a short keyboard window without remounting', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 480, scale: 1, fontScale: 1.3 });
    const stock = await openStock(150000);
    const quantity = numberInput('每张数量');
    const count = numberInput('张数');
    const card = root.root.findByType(AppModalCard);
    const keyboard = root.root.findByType(RelabelKeyboardInsets);
    await act(async () => { quantity.props.onChangeText('2'); });
    await act(async () => {
      root.root.findByProps({ testID: 'internal-label-viewport' }).props.onLayout({ nativeEvent: { layout: { height: 436 } } });
      keyboard.props.onChange(180);
    });
    expect(card.props.title).toBe(stock.inventoryCode);
    expect(card.props.subtitle).toContain('现存 150000');
    expect(card.findAllByProps({ testID: 'internal-label-stock-summary' })).toHaveLength(0);
    expect(numberInput('每张数量')).toBe(quantity);
    expect(buttons('加一组')[0].parent).toBe(buttons('换物料')[0].parent);
    await checkInlineAction('加一组');
    await checkInlineAction('换物料');
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    await act(async () => { count.props.onChangeText('4'); });
    await act(async () => { keyboard.props.onChange(0); });
    expect(card.props.title).toBe('新建内部标签');
    expect(card.findByProps({ testID: 'internal-label-stock-summary' })).toBeDefined();
    expect(numberInput('每张数量')).toBe(quantity);
    expect(numberInput('张数')).toBe(count);
    expect(text()).toContain('合计 8 PCS · 4 张');
  });

  it('prints four boxes then two more from the same stock without adding rows or reprinting the first four', async () => {
    const stock = await openStock(150000);
    const create = jest.mocked(createInternalLabelTasks);
    const tasks = Array.from({ length: 6 }, (_, n) => task('BOX-' + n, {
      quantity: 25000, internalAction: 'create', internalPackageId: 'PACK-' + n,
    }));
    create.mockResolvedValueOnce(tasks.slice(0, 4)).mockResolvedValueOnce(tasks.slice(4));
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    for (const count of [4, 2]) {
      if (count === 2) await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
      expect(numberInput('张数').props.value).toBe('1');
      await act(async () => {
        numberInput('每张数量').props.onChangeText('25000');
        numberInput('张数').props.onChangeText(String(count));
      });
      expect(buttons('全部')[0].props.disabled).toBe(true);
      expect(numberInput('第 2 组每张数量')).toBeUndefined();
      expect(text()).toContain(`合计 ${count * 25000} PCS · ${count} 张`);
      await act(async () => { buttons('确认打印')[0].props.onPress(); });
      if (count === 2) {
        expect(create).toHaveBeenCalledTimes(1);
        expect(submitLabelReprint).toHaveBeenCalledTimes(4);
        await act(async () => { buttons('确认另建并打印')[0].props.onPress(); });
      }
      expect(create).toHaveBeenLastCalledWith(stock, Array(count).fill(25000), { allowExistingStock: count === 2 });
      expect(stockScanner().props).toMatchObject({ value: '', autoFocus: true });
    }
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id)).toEqual(tasks.map(job => job.id));
  });

  it('reveals only a newly added group and cancels that scroll when the user drags', async () => {
    await openStock(150000);
    const form = root.root.findByType(AppModalCard).findByType(ScrollView);
    const end = jest.spyOn(form.instance as ScrollView, 'scrollToEnd').mockImplementation(() => undefined);
    end.mockClear();
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    expect(numberInput('第 2 组每张数量').props.autoFocus).toBe(true);
    await act(async () => {
      form.props.onContentSizeChange(280, 560);
      form.props.onContentSizeChange(280, 570);
    });
    expect(end).toHaveBeenCalledTimes(1);
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    form.props.onScrollBeginDrag();
    await act(async () => { form.props.onContentSizeChange(280, 630); });
    expect(end).toHaveBeenCalledTimes(1);
    end.mockRestore();
  });

  it('labels only 5000 of 15000 and renews duplicate confirmation when the quantity changes', async () => {
    const stock = await openStock(15000);
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValue(true);
    jest.mocked(createInternalLabelTasks).mockResolvedValueOnce([task('INCREMENT', { quantity: 5000, internalAction: 'create' })]);
    const input = numberInput('每张数量');
    expect(input.props.value).toBe('');
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    expect(input.props.autoFocus).toBe(true);
    expect(stockScanner()).toBeUndefined();
    for (const value of ['0', '15001', '9007199254740992']) {
      await act(async () => { input.props.onChangeText(value); });
      expect(buttons('确认打印')[0].props.disabled).toBe(true);
    }
    await act(async () => { input.props.onChangeText('4000'); });
    await act(async () => { input.props.onSubmitEditing(); });
    expect(findExistingInternalLabelPackage).not.toHaveBeenCalled();
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(buttons('确认另建并打印')).toHaveLength(1);
    await act(async () => { input.props.onChangeText('5000'); });
    expect(buttons('确认另建并打印')).toHaveLength(0);
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    await act(async () => { buttons('确认另建并打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledWith(stock, [5000], { allowExistingStock: true });
    expect(queryInternalLabelStock).toHaveBeenCalledTimes(2);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(stockScanner().props).toMatchObject({ value: '', autoFocus: true });
  });

  it('keeps a batch compact, appends a tail package, and retries only one failed print under its original ID', async () => {
    const stock = await openStock(40000);
    const quantities = [...Array(10).fill(3000), 500];
    const created = quantities.map((quantity, index) => task(`BATCH-${index}`, {
      internalAction: 'create', internalPackageId: `PK-${index}`, quantity,
    }));
    jest.mocked(createInternalLabelTasks).mockResolvedValueOnce(created);
    jest.mocked(submitLabelReprint).mockResolvedValueOnce({ ...created[0], status: 'failed', retryAllowed: true });
    const perPack = numberInput('每张数量');
    const count = numberInput('张数');
    await act(async () => { perPack.props.onChangeText('3000'); });
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    await act(async () => { count.props.onChangeText(''); });
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    for (const value of ['0', '100', '99999999999999', '14']) {
      await act(async () => { count.props.onChangeText(value); });
      expect(buttons('确认打印')[0].props.disabled).toBe(true);
      await act(async () => { buttons('确认打印')[0].props.onPress(); });
    }
    expect(text()).toContain('超出 ERP 现存量 2000 PCS');
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    await act(async () => { count.props.onChangeText('10'); });
    await act(async () => { count.props.onChangeText('10.3'); });
    expect(count.props.value).toBe('10');
    expect(text()).toContain('合计 30000 PCS · 10 张');
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    await act(async () => { numberInput('第 2 组每张数量').props.onChangeText('500'); });
    expect(text()).toContain('合计 30500 PCS · 11 张');
    await act(async () => {
      const print = buttons('确认打印')[0].props.onPress;
      print();
      print();
    });
    expect(createInternalLabelTasks).toHaveBeenCalledTimes(1);
    expect(createInternalLabelTasks).toHaveBeenCalledWith(stock, quantities, { allowExistingStock: false });
    expect(submitLabelReprint).toHaveBeenCalledTimes(11);
    expect(buttons('核对后重试')).toHaveLength(1);
    await act(async () => { buttons('核对后重试')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    expect(alert.props.message).toContain('包号：PK-0');
    await act(async () => { alert.props.buttons.find((b: { text: string }) => b.text === '核对并提交').onPress(); });
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id))
      .toEqual([...created.map(job => job.id), created[0].id]);
  });

  it('keeps groups through keyboard changes, supports removing a tail and resets on an account change', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 480, scale: 1, fontScale: 1.3 });
    const stock = await openStock(5000);
    await act(async () => { numberInput('每张数量').props.onChangeText('500'); });
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    const perPack = numberInput('第 2 组每张数量');
    await act(async () => {
      perPack.props.onChangeText('1000');
      numberInput('第 2 组张数').props.onChangeText('4');
    });
    const insets = root.root.findByType(RelabelKeyboardInsets);
    await act(async () => { insets.props.onChange(200); });
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    expect(numberInput('第 2 组每张数量')).toBe(perPack);
    await act(async () => { insets.props.onChange(0); });
    expect(text()).toContain('合计 4500 PCS · 5 张');
    expect(numberInput('第 2 组张数').props.value).toBe('4');
    await act(async () => { buttons('移除')[1].props.onPress(); });
    expect(text()).toContain('合计 500 PCS · 1 张');
    await act(async () => { buttons('换物料')[0].props.onPress(); });
    await act(async () => { choice('无锡笃能').props.onPress(); });
    expect(numberInput('每张数量')).toBeUndefined();
    expect(stockScanner().props).toMatchObject({ value: stock.inventoryCode, autoFocus: true });
    expect(text()).not.toContain('现存 5000');
    expect(buttons('确认打印')).toHaveLength(0);
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([{ ...stock, accountKey: 'wuxi-duneng', quantity: 6000 }]);
    await act(async () => { stockScanner().props.onActionPress(); });
    expect(queryInternalLabelStock).toHaveBeenLastCalledWith('wuxi-duneng', stock.inventoryCode);
    expect(text()).toContain('无锡笃能 · 现存 6000');
    expect(numberInput('每张数量').props.value).toBe('');
    expect(numberInput('张数').props.value).toBe('1');
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it.each([false, true])('prints the balanced allocation and retries only the failed package (middle package fails=%s)', async middleFails => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '12KΩ,±1%,0402', quantity: 477 };
    jest.mocked(queryInternalLabelStock).mockResolvedValue([stock]);
    const created = [200, 200, 77].map((quantity, index) => task(`PACKAGE-${index}`, {
      quantity, internalPackageId: `P${index}`, internalAction: 'create',
    }));
    jest.mocked(createInternalLabelTasks).mockResolvedValue(created);
    if (middleFails) {
      jest.mocked(submitLabelReprint)
        .mockResolvedValueOnce({ ...created[0], status: 'submitted', printedCopies: 1 })
        .mockResolvedValueOnce({ ...created[1], status: 'failed', retryAllowed: true, lastError: '连接中断' });
    }
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    expect(scanner().props.editable).toBe(false);
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onChangeText(stock.inventoryCode); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    expect(queryInternalLabelStock).toHaveBeenCalledWith('shanghai-chipmunk', stock.inventoryCode);
    expect(buttons('无锡总仓')).toHaveLength(0);
    expect(text()).toContain('现存 477');
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    const summary = root.root.findByProps({ testID: 'internal-label-stock-summary' });
    const detail = () => summary.findAllByType(AppPressable).find(node => node.props.accessibilityState?.expanded !== undefined)!;
    expect(text()).not.toContain('实际仓库：');
    await act(async () => { detail().props.onPress(); });
    expect(text()).toContain('实际仓库：无锡总仓');
    expect(text()).toContain('存货名称：贴片电阻');
    expect(text()).toContain('规格型号：12KΩ,±1%,0402');
    await act(async () => { detail().props.onPress(); });
    const firstPackageQuantity = numberInput('每张数量');
    expect(firstPackageQuantity.props.keyboardType).toBe('number-pad');
    expect(stockScanner()).toBeUndefined();
    await act(async () => { firstPackageQuantity.props.onChangeText('200'); });
    await act(async () => { firstPackageQuantity.props.onChangeText('2 01'); });
    expect(firstPackageQuantity.props.value).toBe('200');
    expect(text()).toContain('合计 200 PCS · 1 张');
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    expect(buttons('移除')[0].props.icon).toBeUndefined();
    expect(StyleSheet.flatten(buttons('移除')[0].props.style)).toMatchObject({ minWidth: 48, minHeight: 48 });
    await act(async () => { numberInput('第 2 组每张数量').props.onChangeText('200'); });
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    await act(async () => { numberInput('第 3 组每张数量').props.onChangeText('77'); });
    expect(text()).toContain('合计 477 PCS · 3 张');
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledWith(stock, [200, 200, 77], { allowExistingStock: false });
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([[middleFails ? 'partial' : 'submitted']]);
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id)).toEqual(created.map((job) => job.id));
    if (middleFails) {
      expect(root.root.findByType(AppModalCard).props.title).toBe('打印任务');
      expect(text()).toContain('已提交 2 包，1 包待处理');
      expect(buttons('核对后重试')).toHaveLength(1);
      await act(async () => { buttons('核对后重试')[0].props.onPress(); });
      const alert = root.root.findByType('Alert' as unknown as React.ElementType);
      expect(alert.props.message).toContain('包号：P1');
      expect(alert.props.message).toContain('请先核对一张标签是否已出纸');
      expect(submitLabelReprint).toHaveBeenCalledTimes(3);
      await act(async () => {
        alert.props.buttons.find((button: { text: string }) => button.text === '核对并提交').onPress();
      });
      expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id))
        .toEqual([created[0].id, created[1].id, created[2].id, created[1].id]);
      expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['partial'], ['submitted']]);
    } else {
      const nextForm = root.root.findByType(AppModalCard);
      expect(nextForm.props.title).toBe('新建内部标签');
      expect(nextForm.findAllByType(Text).map(node => node.props.children).flat().join('')).toContain('已提交 3 包、3 张标签');
      expect(numberInput('每张数量')).toBeUndefined();
      expect(stockScanner().props).toMatchObject({ value: '', autoFocus: true, showSoftInputOnFocus: false });
      expect(buttons('确认打印')).toHaveLength(0);
    }
  });

  it('shows one green account notice inside the label modal and only speaks on a real switch', async () => {
    const open = async () => {
      await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
      await act(async () => { root.root.findByType(Modal).props.onShow(); });
    };
    const notices = () => root.root.findByType(Modal).findAllByType(AppPillToast)
      .filter(node => node.props.visible);
    await open();
    await act(async () => { choice('上海花栗鼠').props.onPress(); });
    expect(notices()).toHaveLength(0);
    expect(feedbackAccountSwitched).not.toHaveBeenCalled();

    await act(async () => { choice('无锡笃能').props.onPress(); });
    expect(notices()).toHaveLength(1);
    expect(notices()[0].props).toMatchObject({ type: 'success', text: '已切换到 无锡笃能' });
    expect(text()).toContain('已切换到 无锡笃能');
    expect(root.root.findByProps({ testID: 'internal-label-form' }).findAllByType(AppPillToast)).toHaveLength(0);
    await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
    await act(async () => { choice('无锡笃能').props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(1200); });
    expect(notices()).toHaveLength(0);

    await act(async () => { choice('上海花栗鼠').props.onPress(); });
    expect(notices()).toHaveLength(1);
    expect(notices()[0].props).toMatchObject({ type: 'success', text: '已切换到 上海花栗鼠' });
    await act(async () => { buttons('取消')[0].props.onPress(); });
    await open();
    expect(notices()).toHaveLength(0);
    expect(feedbackAccountSwitched).toHaveBeenCalledTimes(2);
    expect(feedbackAccountSwitched).toHaveBeenLastCalledWith('上海花栗鼠');
    expect(queryInternalLabelStock).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('prints two successive labels in the selected account and keeps that account after cancelling and reopening', async () => {
    const first: InternalLabelStock = { accountKey: 'wuxi-duneng', warehouseCode: '001', warehouseName: '无锡仓库',
      inventoryCode: 'IC.001', inventoryName: '芯片 A', specification: 'SOP8', quantity: 20 };
    const second = { ...first, inventoryCode: 'IC.002', inventoryName: '芯片 B', quantity: 30 };
    const query = jest.mocked(queryInternalLabelStock);
    query.mockResolvedValueOnce([first]).mockResolvedValueOnce([first])
      .mockResolvedValueOnce([second]).mockResolvedValueOnce([second]);
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValueOnce(true);
    const create = jest.mocked(createInternalLabelTasks);
    create.mockResolvedValueOnce([task('FIRST', { internalAction: 'create' })])
      .mockResolvedValueOnce([task('SECOND', { internalAction: 'create' })]);

    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    expect(feedbackAccountSwitched).not.toHaveBeenCalled();
    await act(async () => { choice('无锡笃能').props.onPress(); });
    expect(feedbackAccountSwitched).toHaveBeenCalledWith('无锡笃能');
    await act(async () => { choice('无锡笃能').props.onPress(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: first.inventoryCode } }); });
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    await act(async () => {
      const confirm = buttons('确认另建并打印')[0].props.onPress;
      confirm();
      confirm();
    });

    expect(choice('无锡笃能').props.accessibilityState.checked).toBe(true);
    expect(stockScanner().props).toMatchObject({ value: '', editable: true, autoFocus: true });
    expect(scanner().props.editable).toBe(false);
    expect(buttons('确认另建并打印')).toHaveLength(0);
    expect(buttons('确认打印')).toHaveLength(0);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);

    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: second.inventoryCode } }); });
    expect(numberInput('每张数量').props.value).toBe('');
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(query.mock.calls).toEqual([
      [first.accountKey, first.inventoryCode], [first.accountKey, first.inventoryCode],
      [second.accountKey, second.inventoryCode], [second.accountKey, second.inventoryCode],
    ]);
    expect(create.mock.calls).toEqual([
      [first, [20], { allowExistingStock: true }], [second, [30], { allowExistingStock: false }],
    ]);
    expect(stockScanner().props.value).toBe('');
    await act(async () => { buttons('取消')[0].props.onPress(); });
    expect(stockScanner()).toBeUndefined();
    expect(scanner().props).toMatchObject({ editable: true, autoFocus: true });
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    expect(choice('无锡笃能').props.accessibilityState.checked).toBe(true);
    expect(stockScanner().props.value).toBe('');
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id)).toEqual(['FIRST', 'SECOND']);
    expect(feedbackAccountSwitched).toHaveBeenCalledTimes(1);
  });

  it('restores locally registered packages without starting an abandoned batch after leaving and returning', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '0402', quantity: 100 };
    const pending = task('REOPEN-PACK', { internalPackageId: 'PACK', internalAction: 'create', quantity: 100 });
    const registration = defer<LabelReprintTask[]>();
    jest.mocked(queryInternalLabelStock).mockResolvedValue([stock]);
    jest.mocked(createInternalLabelTasks).mockReturnValueOnce(registration.promise);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledTimes(1);
    jest.mocked(loadInternalLabelTasks).mockImplementationOnce(async () => ({
      tasks: await registration.promise, unreadableIds: [],
    }));
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    await act(async () => { registration.resolve([pending]); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(text()).toContain('REOPEN-PACK');
    expect(buttons('核对后提交')).toHaveLength(1);
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('uses a plain overlay and preserves a long internal package form through ordinary viewport resizing', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '长规格型号，'.repeat(30), quantity: 120 };
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([stock]);
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 640, scale: 1, fontScale: 1.3 });
    await act(async () => { root.update(<LabelReprintScreen />); });
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    const input = (index: number) => numberInput(index === 1 ? '每张数量' : `第 ${index} 组每张数量`);
    for (let index = 1; index <= 12; index += 1) {
      if (index > 1) await act(async () => { buttons('加一组')[0].props.onPress(); });
      await act(async () => { input(index).props.onChangeText('10'); });
    }
    const originalLastInput = input(12);
    expect(stockScanner()).toBeUndefined();
    expect(root.root.findAllByType(KeyboardAvoidingView)).toHaveLength(0);
    const overlay = root.root.findAllByType(View).find(node => node.props.testID === 'internal-label-overlay')!;
    expect(overlay).toBeDefined();
    expect(overlay.props.behavior).toBeUndefined();
    const card = root.root.findByType(AppModalCard);
    expect(card.props.scrollMode).toBe('body');
    expect(card.findAllByType(ScrollView)).toHaveLength(1);
    const body = card.findAllByType(ScrollView)[0];
    expect(body.props.testID).toBe('internal-label-form');
    expect(StyleSheet.flatten(body.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
    expect(StyleSheet.flatten(body.props.contentContainerStyle).paddingBottom).toBe(Spacing.xs);
    expect(body.props).toMatchObject({ scrollEnabled: true, keyboardDismissMode: 'none', showsVerticalScrollIndicator: true });
    expect(body.findAllByType('Button' as unknown as React.ElementType).some(node => node.props.label === '确认打印')).toBe(false);
    expect(text()).toContain('合计 120 PCS · 12 张');
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
    const viewport = root.root.findByProps({ testID: 'internal-label-viewport' });
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 240 } } }); });
    expect(root.root.findByType(AppModalCard).props.style.maxHeight).toBe(240);
    const insets = root.root.findByType(RelabelKeyboardInsets);
    await act(async () => {
      viewport.props.onLayout({ nativeEvent: { layout: { height: 600 } } });
      insets.props.onChange(300);
    });
    expect(card.props.style.maxHeight).toBe(300);
    expect(buttons('确认打印')).toHaveLength(1);
    expect(input(12)).toBe(originalLastInput);
    await act(async () => { insets.props.onChange(0); });
    expect(input(12)).toBe(originalLastInput);
    expect(input(12).props.value).toBe('10');
    expect(stockScanner()).toBeUndefined();
    expect(buttons('确认打印')[0].props.disabled).toBe(false);
  });

  it('passes an existing-stock override only after the separate explicit confirmation', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '0402', quantity: 100 };
    jest.mocked(queryInternalLabelStock).mockResolvedValue([stock]);
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValueOnce(true);
    jest.mocked(createInternalLabelTasks).mockResolvedValueOnce([]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    await act(async () => { buttons('全部')[0].props.onPress(); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    const footer = root.root.findByProps({ testID: 'app-modal-card-footer' });
    const notice = footer.findByProps({ accessibilityRole: 'alert' });
    expect(notice.props.children).toContain('其他包装可以继续建标');
    expect(notice.props.children).toContain('已贴好的标签不用重打');
    expect(notice.props.children).not.toContain('补打');
    expect(StyleSheet.flatten(notice.props.style)).toMatchObject({
      color: getStatusTextColors(Colors.light).warning, borderLeftColor: Colors.light.warning,
    });
    expect(StyleSheet.flatten(buttons('确认另建并打印')[0].parent!.props.style).flexDirection).toBe('column');
    expect(StyleSheet.flatten(buttons('确认另建并打印')[0].props.containerStyle))
      .toMatchObject({ flex: 0, flexBasis: 'auto', alignSelf: 'stretch', minWidth: 0 });
    await act(async () => { buttons('确认另建并打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledWith(stock, [100], { allowExistingStock: true });
  });

  it('keeps package allocations editable and renews the existing-package confirmation after a stock change', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '电阻', specification: '0402', quantity: 100 };
    const current = { ...stock, quantity: 80 };
    jest.mocked(queryInternalLabelStock).mockResolvedValueOnce([stock]).mockResolvedValue([current]);
    jest.mocked(findExistingInternalLabelPackage).mockResolvedValue(true);
    jest.mocked(createInternalLabelTasks).mockResolvedValue([]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    await act(async () => { buttons('加一组')[0].props.onPress(); });
    await act(async () => {
      numberInput('每张数量').props.onChangeText('60');
      numberInput('第 2 组每张数量').props.onChangeText('40');
    });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    await act(async () => { buttons('确认另建并打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    expect(buttons('确认打印')[0].props.disabled).toBe(true);
    expect(numberInput('每张数量').props.value).toBe('60');
    expect(numberInput('第 2 组每张数量').props.value).toBe('40');
    await act(async () => { numberInput('第 2 组每张数量').props.onChangeText('20'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
    await act(async () => { buttons('确认另建并打印')[0].props.onPress(); });
    expect(createInternalLabelTasks).toHaveBeenCalledWith(current, [60, 20], { allowExistingStock: true });
  });

  it('uses full-width footer actions for larger system text without enlarging the modal', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 640, scale: 1, fontScale: 1.3 });
    await act(async () => { root.update(<LabelReprintScreen />); });
    await openStock(100);
    expect(StyleSheet.flatten(buttons('确认打印')[0].parent!.props.style).flexDirection).toBe('column');
    expect(StyleSheet.flatten(buttons('确认打印')[0].props.containerStyle).flex).toBe(0);
    // Do not give the footer its own scroll view or a viewport-sized button width.
    expect(StyleSheet.flatten(buttons('确认打印')[0].props.style)).toMatchObject({ width: '100%', minWidth: 0 });
  });

  it('keeps invalid stock out of quantity entry and lets the user choose another material', async () => {
    await openStock(0);
    expect(text()).toContain('ERP 现存量须为大于 0 的整数');
    expect(numberInput('每张数量')).toBeUndefined();
    expect(buttons('确认打印')).toHaveLength(0);
    await act(async () => { buttons('换物料')[0].props.onPress(); });
    expect(stockScanner().props).toMatchObject({ autoFocus: true, editable: true });
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
  });

  it('does not choose the first row or print when a main-warehouse lookup is ambiguous', async () => {
    const stock: InternalLabelStock = { accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
      inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '12KΩ,±1%,0402', quantity: 477 };
    jest.mocked(queryInternalLabelStock).mockResolvedValue([stock, { ...stock, warehouseCode: 'DUPLICATE' }]);
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    await act(async () => { root.root.findByType(Modal).props.onShow(); });
    await act(async () => { stockScanner().props.onSubmitEditing({ nativeEvent: { text: stock.inventoryCode } }); });
    expect(text()).toContain('ERP 主仓现存量不唯一');
    expect(feedbackQueryFailed).toHaveBeenCalledTimes(1);
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    expect(buttons('确认打印')).toHaveLength(0);
    expect(createInternalLabelTasks).not.toHaveBeenCalled();
  });

  it('keeps the legacy no-repeat-print notice and shows a compact internal task summary', async () => {
    const legacy = task('OLD-CREATE', { internalPackageId: 'OLDPACKAGE001', internalAction: 'create' });
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(legacy);
    jest.mocked(submitLabelReprint).mockResolvedValueOnce({ ...legacy, status: 'submitted', printedCopies: 2,
      lastMessage: '该旧任务此前已按两张提交，本次未重复打印，请核对已有标签' });
    await scan('OLD-CREATE');
    expect(text()).toContain('本次未重复打印');
    expect(text()).toContain('最近标签任务');
    expect(recentRows()[0]).toEqual(['新建内部标签', formatPrintTaskTime(legacy.createdAt), 'OLD-CREATE', '250 PCS', '—', '已提交同步助手']);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('activates an internal correction only after the user confirms physical replacement', async () => {
    const original = task('HLS', { internalPackageId: 'P001' });
    const replacement = task('HLS-2', { internalPackageId: 'P001', internalAction: 'correction', quantity: 123 });
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(original);
    jest.mocked(applyLabelQuantityCorrection).mockResolvedValueOnce(replacement);
    await openQuantityDialog('HLS');
    await act(async () => { quantityInput().props.onChangeText('123'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(text()).toContain('待确认换贴');
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(AppModalCard)).toHaveLength(0);
    expect(recentRows()[0]).toContain('修改数量');
    expect(recentRows()[0]).toContain('包号：P001');
    expect(scanner().props.editable).toBe(true);
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['replacement']]);
    expect(activateInternalLabelCorrection).not.toHaveBeenCalled();
    await act(async () => { buttons('确认换贴')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    expect(alert.props.message).toContain('包号：P001');
    expect(scanner().props.editable).toBe(false);
    await scan('BLOCK-DURING-CONFIRM');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    const activation = defer<void>();
    jest.mocked(activateInternalLabelCorrection).mockReturnValueOnce(activation.promise);
    await act(async () => {
      const confirm = alert.props.buttons.find((button: { text: string }) => button.text === '已换贴，启用新版').onPress;
      alert.props.onClose();
      confirm();
      confirm();
    });
    await scan('BLOCK-DURING-ACTIVATION');
    expect(scanner().props.editable).toBe(false);
    expect(activateInternalLabelCorrection).toHaveBeenCalledTimes(1);
    await act(async () => { activation.resolve(); });
    expect(activateInternalLabelCorrection).toHaveBeenCalledWith(expect.objectContaining({ id: replacement.id, status: 'submitted' }));
    expect(text()).toContain('已换贴，新标签已启用');
    expect(buttons('确认换贴')).toHaveLength(0);
    expect(buttons('取消换贴')).toHaveLength(0);
    expect(scanner().props.editable).toBe(true);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(feedbackPrintResult).toHaveBeenCalledTimes(1);
  });

  it('identifies the physical package and does not offer a canceled managed print for retry', async () => {
    const removed = task('VOID', { internalPackageId: 'ABCDEF123456F6P012', internalAction: 'reprint',
      internalCanceled: true, status: 'failed', retryAllowed: false, lastError: '标签已作废' });
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: [removed], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(rowText(taskList())).toContain('#F6P012 · ABCDEF123456F6P012');
    expect(rowText(taskList())).toContain('标签已作废');
    expect(buttons('核对后重试')).toHaveLength(0);
  });

  it('keeps older pending replacements accessible on the page and never duplicates the actions in the task list', async () => {
    const old = task('OLD', { internalPackageId: 'P001', internalAction: 'correction', status: 'submitted' });
    const others = ['15', '16', '17'].map(day => task('PACK-' + day, {
      internalAction: 'create', status: 'submitted', createdAt: `2026-10-${day}T12:00:00.000Z`,
    }));
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: [old, ...others], unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    expect(recentRows().map(row => row[3])).toEqual(['250 PCS', '250 PCS', '250 PCS']);
    expect(recentRows().map(row => row[4])).toEqual(['PACK-17', 'PACK-16', 'PACK-15']);
    expect(buttons('确认换贴')).toHaveLength(1);
    expect(buttons('取消换贴')).toHaveLength(1);
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(rowText(taskList())).toContain('包号：P001');
    expect(taskList().findAllByType('Button' as unknown as React.ElementType)).toHaveLength(0);
    await act(async () => { buttons('稍后')[0].props.onPress(); });
    await act(async () => { buttons('取消换贴')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    expect(alert.props.message).toContain('包号：P001');
    await act(async () => { alert.props.onClose(); });
    expect(cancelInternalLabelCorrection).not.toHaveBeenCalled();
    await act(async () => { buttons('取消换贴')[0].props.onPress(); });
    await act(async () => {
      const cancel = alert.props.buttons.find((button: { text: string }) => button.text === '确认取消换贴').onPress;
      alert.props.onClose();
      cancel();
    });
    expect(cancelInternalLabelCorrection).toHaveBeenCalledWith(old);
    expect(buttons('确认换贴')).toHaveLength(0);
    expect(buttons('取消换贴')).toHaveLength(0);
    expect(activateInternalLabelCorrection).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();
    expect(scanner().props.editable).toBe(true);
  });

  it('requires a successful receipt before activation and returns from retry to the same card', async () => {
    const replacement = task('RETRY', { internalPackageId: 'P009', internalAction: 'correction', quantity: 45 });
    jest.mocked(applyLabelQuantityCorrection).mockResolvedValueOnce(replacement);
    jest.mocked(submitLabelReprint).mockResolvedValueOnce({ ...replacement, status: 'failed', resultUnknown: true, retryAllowed: true });
    await openQuantityDialog();
    await act(async () => { quantityInput().props.onChangeText('45'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(buttons('确认换贴')).toHaveLength(0);
    expect(rowText(taskList())).toContain('待核对出纸');
    await act(async () => { buttons('核对后重试')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    await act(async () => {
      const retry = alert.props.buttons.find((button: { text: string }) => button.text === '核对并提交').onPress;
      alert.props.onClose();
      retry();
    });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(AppModalCard)).toHaveLength(0);
    expect(recentRows()).toHaveLength(1);
    expect(buttons('确认换贴')).toHaveLength(1);
    expect(activateInternalLabelCorrection).not.toHaveBeenCalled();
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([t]) => t.id)).toEqual(['RETRY', 'RETRY']);
  });

  it('treats an unchanged internal quantity as a plain reprint without replacement actions', async () => {
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(task('UNCHANGED', { internalPackageId: 'P019' }));
    await openQuantityDialog();
    await act(async () => { quantityInput().props.onChangeText('250'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(recentRows()[0][0]).toBe('标签补打');
    expect(buttons('确认换贴')).toHaveLength(0);
    expect(buttons('取消换贴')).toHaveLength(0);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('keeps the replacement available after a failed activation and restores scanning only after dismissal', async () => {
    const pending = task('REPLACE', { internalPackageId: 'P012', internalAction: 'correction', status: 'submitted' });
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: [pending], unreadableIds: [] });
    jest.mocked(activateInternalLabelCorrection).mockRejectedValueOnce(new Error('保存失败'));
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    await act(async () => { buttons('确认换贴')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    await act(async () => {
      const confirm = alert.props.buttons.find((button: { text: string }) => button.text === '已换贴，启用新版').onPress;
      alert.props.onClose();
      confirm();
    });
    expect(alert.props.message).toContain('保存失败');
    await scan('BLOCK-DURING-ERROR');
    expect(prepareLabelReprint).not.toHaveBeenCalled();
    await act(async () => { alert.props.onClose(); });
    expect(buttons('确认换贴')).toHaveLength(1);
    expect(scanner().props.editable).toBe(true);
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('keeps at most three temporary summaries on return, including repeated scans of the same model', async () => {
    for (const quantity of [10, 20, 30, 40]) {
      jest.mocked(prepareLabelReprint).mockResolvedValueOnce(task('ID-' + quantity, { model: 'SAME', quantity }));
      await scan('SAME-' + quantity);
    }
    expect(recentRows().map(row => row[3])).toEqual(['40 PCS', '30 PCS', '20 PCS']);
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    expect(recentRows().map(row => row[3])).toEqual(['40 PCS', '30 PCS', '20 PCS']);
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(listRows()).toHaveLength(3);
    expect(listRows().every(row => row.includes('上次记录 · 只读'))).toBe(true);
    expect(submitLabelReprint).toHaveBeenCalledTimes(4);
  });

  it('sorts mixed legacy timestamps to the second and keeps unreadable times at the end', async () => {
    const base = new Date(2026, 9, 14, 10, 0, 0).getTime();
    const saved = [
      task('BAD', { createdAt: 'invalid' }),
      task('OLD', { createdAt: '2026/10/14 10:00' }),
      task('LAST', { createdAt: String((base + 2000) / 1000) }),
      task('MID', { createdAt: new Date(base + 1000).toISOString() }),
    ];
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: saved, unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus(); });
    expect(recentRows().map(row => row[4])).toEqual(['LAST', 'MID', 'OLD']);
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(listRows().map(row => row[4])).toEqual(['LAST', 'MID', 'OLD', 'BAD']);
    expect(listRows()[3][1]).toBe('-');
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('preserves the first Android digits in quantities and counts and selects the old manual code once', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      await openStock(15000);
      const keyboard = root.root.findByType(RelabelKeyboardInsets);
      await typeAcrossLayout(numberInput('每张数量'), '52', () => keyboard.props.onChange(190));
      expect(stockScanner()).toBeUndefined();
      await typeAcrossLayout(numberInput('张数'), '12', () => keyboard.props.onChange(180));
      await act(async () => { buttons('加一组')[0].props.onPress(); });
      await typeAcrossLayout(numberInput('第 2 组每张数量'), '38', () => keyboard.props.onChange(220));
      await act(async () => { keyboard.props.onChange(0); });
      await act(async () => { buttons('换物料')[0].props.onPress(); });
      await act(async () => { stockScanner().props.onPressIn(); });
      const selectCode = jest.fn();
      const code = stockScanner().props.value;
      await act(async () => { stockScanner().props.onFocus({ currentTarget: { isFocused: () => true, setSelection: selectCode } }); });
      expect(selectCode).toHaveBeenCalledWith(0, code.length);
      expect(stockScanner().props.selectTextOnFocus).toBe(false);
      await act(async () => { stockScanner().props.onActionPress(); });
      expect(numberInput('每张数量').props.autoFocus).toBe(true);
      expect(stockScanner()).toBeUndefined();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally { os.restore(); }
  });

  it('preserves the first Android digit in a plain correction dialog with a delayed scanner event', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      await openQuantityDialog();
      await typeAcrossLayout(quantityInput(), '19', () => {
        scanner().props.onChangeText('LATE');
        jest.advanceTimersByTime(500);
      });
      expect(scanner().props.autoFocus).toBe(false);
      expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally { os.restore(); }
  });

  it('waits for quantity confirmation, prints a larger positive integer, then returns to ordinary reprint', async () => {
    await openQuantityDialog();
    expect(quantityInput().props.value).toBe('');
    expect(quantityInput().props.keyboardType).toBe('number-pad');
    expect(submitLabelReprint).not.toHaveBeenCalled();
    expect(scanner().props.editable).toBe(false);
    expect(scanner().props.autoFocus).toBe(false);
    await act(async () => { quantityInput().props.onChangeText('1000'); });
    await act(async () => { quantityInput().props.onChangeText('10A01'); });
    const dismiss = jest.spyOn(Keyboard, 'dismiss');
    try {
      await act(async () => { quantityInput().props.onSubmitEditing({ nativeEvent: { text: '1000' } }); });
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(applyLabelQuantityCorrection).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    } finally {
      dismiss.mockRestore();
    }
    expect(quantityInput().props.value).toBe('1000');
    expect(text()).toContain('新追溯码：提交时分配');
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    const edited = jest.mocked(submitLabelReprint).mock.calls[0][0];
    expect(edited).toMatchObject({ id: 'CORRECT-ME', quantity: 1000, traceNo: 'TRACE-2',
      record: { quantity: 1000, trace_no: 'TRACE-2' } });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(buttons('修改数量')).toHaveLength(1);
    await scan('NEXT-ORDINARY');
    expect(applyLabelQuantityCorrection).toHaveBeenCalledTimes(1);
    expect(jest.mocked(submitLabelReprint).mock.calls[1][0]).toMatchObject({ quantity: 250, traceNo: 'TRACE-1' });
  });

  it.each(['', '0', '-1', '1.2', '1.2.3.4', '2e3'])('keeps invalid quantity %j in the dialog without printing', async (value) => {
    await openQuantityDialog();
    await act(async () => { quantityInput().props.onChangeText(value); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(text()).toContain('请输入大于 0 的整数');
    expect(applyLabelQuantityCorrection).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();
    expect(root.root.findAllByType(Modal)).toHaveLength(1);
    await act(async () => { quantityInput().props.onChangeText('56'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('cancels a draft with no task and rejects a second scan while the first correction prepares', async () => {
    const slowPrepare = defer<LabelReprintTask>();
    jest.mocked(prepareLabelReprint).mockReturnValueOnce(slowPrepare.promise);
    await act(async () => { buttons('修改数量')[0].props.onPress(); });
    await scan('FIRST-CORRECTION');
    await scan('MUST-NOT-PRINT');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    await act(async () => { slowPrepare.resolve(task('FIRST-CORRECTION')); });
    await scan('ALSO-MUST-NOT-PRINT');
    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    expect(submitLabelReprint).not.toHaveBeenCalled();
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(text()).toContain('等待扫码');
    await scan('NEW-ORDINARY');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(2);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('captures only the first label in correction mode when the native change contains two labels', async () => {
    const first = 'HLS~#~IC.00000226.00~#~10~#~EXAMPLEPKG001~#~1';
    const second = 'HLS~#~IC.00000226.00~#~15~#~EXAMPLEPKG002~#~1';
    await act(async () => { buttons('修改数量')[0].props.onPress(); });
    await act(async () => { scanner().props.onChangeText(first.slice(0, -2)); });
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: first } }); });
    await act(async () => { scanner().props.onChangeText(first + second); });

    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(prepareLabelReprint).toHaveBeenCalledWith(first);
    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(submitLabelReprint).not.toHaveBeenCalled();

    await scan('NEXT-ORDINARY-LABEL');
    expect(prepareLabelReprint).toHaveBeenLastCalledWith('NEXT-ORDINARY-LABEL');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('retries the already corrected task without applying the trace increment again', async () => {
    jest.mocked(submitLabelReprint).mockImplementationOnce(async (prepared) => ({
      ...prepared, status: 'failed', lastError: '同步助手未连接', retryAllowed: true,
    })).mockImplementationOnce(async (prepared) => ({ ...prepared, status: 'submitted', lastError: '' }));
    await openQuantityDialog();
    await act(async () => { quantityInput().props.onChangeText('40'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findByType(AppModalCard).props.title).toBe('打印任务');
    const corrected = jest.mocked(submitLabelReprint).mock.calls[0][0];
    await act(async () => { buttons('核对后重试')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    await act(async () => {
      alert.props.buttons.find((button: { text: string }) => button.text === '核对并提交').onPress();
      alert.props.onClose();
    });
    expect(applyLabelQuantityCorrection).toHaveBeenCalledTimes(1);
    expect(jest.mocked(submitLabelReprint).mock.calls[1][0]).toMatchObject({
      id: corrected.id, quantity: 40, traceNo: 'TRACE-2', sourceQr: corrected.sourceQr, record: corrected.record,
    });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
  });

  it('constrains the real animated button wrappers for the header and quantity modal on a small PDA', async () => {
    const assertRealButtonBounds = async (props: Record<string, unknown>, flex = 1) => {
      const { slot, touch } = await realButtonStyles(props);
      expect(slot).toMatchObject({ flex, flexBasis: 0, minWidth: 0 });
      expect(touch).toMatchObject({ width: '100%', minWidth: 0, justifyContent: 'center' });
      expect(touch.flex).toBeUndefined();
    };
    const headerActions = buttons('修改数量')[0].parent!;
    expect(StyleSheet.flatten(headerActions.props.style))
      .toMatchObject({ flexDirection: 'row' });
    expect(StyleSheet.flatten(headerActions.props.style).width).toBeUndefined();
    expect(StyleSheet.flatten(headerActions.props.style).flexWrap).not.toBe('wrap');
    expect(headerActions.children).toEqual([buttons('新建内部标签')[0], buttons('改标打印')[0], buttons('修改数量')[0], buttons('打印任务')[0]]);
    expect(headerActions.children.map(node => typeof node === 'string' ? node : node.props.label)).toEqual(['新建标签', '改标打印', '修改数量', '…']);
    expect(StyleSheet.flatten(buttons('改标打印')[0].props.style).flexDirection).toBe('row');
    for (const width of [320, 360, 600, 768, 1024]) {
      for (const fontScale of [1, 1.3]) {
        windowDimensionsSpy.mockReturnValue({ width, height: 640, scale: 1, fontScale });
        await act(async () => { root.update(<LabelReprintScreen />); });
        const main = ['新建标签', '改标打印', '修改数量'].map(label => buttons(label)[0].props);
        expect(main.map(props => props.icon)).toEqual(['plus', 'edit', 'edit-3']);
        for (const props of main) {
          expect(StyleSheet.flatten(props.containerStyle)).toEqual(StyleSheet.flatten(main[0].containerStyle));
          expect(StyleSheet.flatten(props.style)).toEqual(StyleSheet.flatten(main[0].style));
        }
      }
    }
    await assertRealButtonBounds(buttons('新建内部标签')[0].props);
    await assertRealButtonBounds(buttons('修改数量')[0].props);
    expect(StyleSheet.flatten(buttons('打印任务')[0].props.containerStyle)).toMatchObject({ width: 48 });
    expect(buttons('新建内部标签')[0].props.primary).toBeFalsy();
    await act(async () => { buttons('修改数量')[0].props.onPress(); });
    expect(buttons('新建内部标签')[0].props.primary).toBeFalsy();
    expect(buttons('取消修改')[0].props.primary).toBe(true);
    await scan('TEST-QUANTITY');
    const card = root.root.findByType(AppModalCard);
    const form = card.findByProps({ testID: 'label-quantity-form' });
    expect(form.findAllByType('Button' as unknown as React.ElementType)).toHaveLength(0);
    await assertRealButtonBounds(buttons('取消')[0].props);
    await assertRealButtonBounds(buttons('确认打印')[0].props);
  });

  it('keeps the same correction field and disabled close target through a failed quantity change', async () => {
    const pending = defer<void>();
    jest.mocked(applyLabelQuantityCorrection).mockImplementationOnce(async () => {
      await pending.promise;
      throw new Error('数量修改失败');
    });
    await openQuantityDialog();
    const field = quantityInput();
    const card = root.root.findByType(AppModalCard);
    const close = () => card.findAllByType(AppPressable).find(button => button.props.accessibilityLabel === '关闭')!;
    const target = close();
    const height = card.props.style.height;
    await act(async () => { field.props.onChangeText('33'); });
    await act(async () => { buttons('确认打印')[0].props.onPress(); });
    expect(close()).toBe(target);
    expect(target.props.disabled).toBe(true);
    expect(card.props.style.height).toBe(height);
    await act(async () => { pending.resolve(); });
    expect(close()).toBe(target);
    expect(target.props.disabled).toBe(false);
    expect(card.props.style.height).toBe(height);
    expect(quantityInput()).toBe(field);
    expect(field.props.value).toBe('33');
    expect(text()).toContain('数量修改失败');
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('keeps quantity actions above the D6 keyboard and retains the first digit without submitting', async () => {
    windowDimensionsSpy.mockReturnValue({ width: 349, height: 558, scale: 1.375, fontScale: 1 });
    const model = 'APM32F030C8T6'.repeat(5);
    const trace = 'OPGD1446827055'.repeat(5);
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(task('LONG', { model, traceNo: trace }));
    await openQuantityDialog();
    const input = quantityInput();
    const insets = root.root.findByType(RelabelKeyboardInsets);
    const viewport = root.root.findByType(AppModalViewport);
    const card = root.root.findByType(AppModalCard);
    const scroll = card.findByType(ScrollView);
    const frame = viewport.findByProps({ testID: 'label-quantity-frame' });
    const frameHeight = () => StyleSheet.flatten(frame.props.style).height;
    const initialHeight = frameHeight();
    const padding = () => StyleSheet.flatten(viewport.props.style).paddingBottom;
    const bottom = padding();
    expect(frame.findByType(RelabelKeyboardInsets)).toBe(insets);
    expect(card.findAllByType(RelabelKeyboardInsets)).toHaveLength(0);
    await act(async () => { input.props.onChangeText('3'); });
    for (const overlap of [170, 192, 204]) {
      await act(async () => { insets.props.onChange(overlap); });
      expect(padding()).toBe(bottom);
      expect(frameHeight()).toBe(initialHeight);
      expect(card.props.style.height).toBeCloseTo(initialHeight - overlap - Spacing.sm);
    }
    await act(async () => {
      viewport.findByProps({ testID: 'app-modal-viewport' }).props.onLayout({ nativeEvent: { layout: { height: 558 - 24 - padding() } } });
      scroll.props.onContentSizeChange(280, 350);
    });
    expect(scroll.props.scrollEnabled).toBe(true);
    expect(scroll.findAllByProps({ testID: 'app-modal-card-footer' })).toHaveLength(0);
    expect(card.findByProps({ testID: 'app-modal-card-footer' }).findByProps({ label: '确认打印' })).toBeDefined();
    const form = card.findByProps({ testID: 'label-quantity-form' });
    const modelText = () => form.findAllByType(Text).find(node => node.props.children === model)!;
    expect(modelText().props.numberOfLines).toBe(1);
    const fields = form.findAll(node => node.type === TextInput || node.type === Text);
    const traceIndex = fields.findIndex(node => [node.props.children].flat().join('').includes(trace));
    expect(fields.indexOf(input)).toBeGreaterThanOrEqual(0);
    expect(traceIndex).toBeGreaterThan(fields.indexOf(input));
    expect(fields.indexOf(modelText())).toBeGreaterThan(fields.indexOf(input));
    expect(quantityInput()).toBe(input);
    expect(quantityInput().props.value).toBe('3');
    await act(async () => { insets.props.onChange(0); });
    expect(padding()).toBe(bottom);
    expect(frameHeight()).toBe(initialHeight);
    expect(card.props.style.height).toBe(initialHeight);
    expect(modelText().props.numberOfLines).toBeUndefined();
    expect(quantityInput()).toBe(input);
    expect(submitLabelReprint).not.toHaveBeenCalled();
  });

  it('keeps the quantity frame fixed through validation and scrolls to actions in a short window', async () => {
    await openQuantityDialog();
    expect(root.root.findAllByType(KeyboardAvoidingView)).toHaveLength(0);
    await act(async () => { quantityInput().props.onChangeText('350'); });
    const originalInput = quantityInput();
    const viewport = root.root.findByProps({ testID: 'app-modal-viewport' });
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 240 } } }); });
    const card = root.root.findByType(AppModalCard);
    expect(card.props.style.height).toBe(240);
    for (const value of ['', '0', '1', '350']) {
      await act(async () => { originalInput.props.onChangeText(value); });
      expect(card.props.style.height).toBe(240);
      expect(quantityInput()).toBe(originalInput);
    }
    expect(card.props.stretchBody).toBeUndefined();
    expect(card.props.scrollMode).toBeUndefined();
    expect(card.findAllByType(ScrollView)).toHaveLength(1);
    const scroll = card.findByType(ScrollView);
    expect(scroll.props.testID).toBe('app-modal-card-scroll');
    await act(async () => {
      card.findByProps({ testID: 'app-modal-card-header' }).props.onLayout({ nativeEvent: { layout: { height: 92 } } });
      card.findByProps({ testID: 'app-modal-card-footer' }).props.onLayout({ nativeEvent: { layout: { height: 80 } } });
      scroll.props.onContentSizeChange(280, 370);
    });
    expect(scroll.props.scrollEnabled).toBe(true);
    expect(scroll.findByProps({ testID: 'app-modal-card-footer' })).toBeDefined();
    const form = card.findByProps({ testID: 'label-quantity-form' });
    expect(StyleSheet.flatten(form.props.style).flex).toBeUndefined();
    expect(form.findAllByType(ScrollView)).toHaveLength(0);
    expect(quantityInput()).toBe(originalInput);
    expect(quantityInput().props.value).toBe('350');
    expect(form.findAllByType('Button' as unknown as React.ElementType)).toHaveLength(0);
    expect(buttons('取消')).toHaveLength(1);
    expect(buttons('确认打印')).toHaveLength(1);
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 0 } } }); });
    const surface = card.findAllByType(View).find(node => StyleSheet.flatten(node.props.style)?.overflow === 'hidden')!;
    expect(StyleSheet.flatten(surface.props.style).maxHeight).toBe(0);
  });

  it('sizes the next label form independently of the previous correction viewport', async () => {
    await openQuantityDialog();
    const viewport = root.root.findByProps({ testID: 'app-modal-viewport' });
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 240 } } }); });
    expect(root.root.findByType(AppModalCard).props.style.height).toBe(240);

    await act(async () => { buttons('取消')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    await act(async () => { buttons('新建内部标签')[0].props.onPress(); });
    const newLabelCard = root.root.findByType(AppModalCard);
    expect(newLabelCard.props.title).toBe('新建内部标签');
    expect(newLabelCard.props.compactHeader).toBe(true);
    const shanghai = choice('上海花栗鼠');
    const wuxi = choice('无锡笃能');
    const accountsRow = newLabelCard.findAllByType(View).find(node =>
      StyleSheet.flatten(node.props.style)?.flexDirection === 'row' &&
      node.findAllByType(AppPressable).includes(shanghai) && node.findAllByType(AppPressable).includes(wuxi)
    );
    expect(StyleSheet.flatten(accountsRow?.props.style)).toMatchObject({ flexDirection: 'row', width: '100%' });
    for (const account of [shanghai, wuxi]) {
      expect(StyleSheet.flatten(account.props.style)).toMatchObject({ minHeight: 48, flex: 1 });
    }
    expect(newLabelCard.props.style.maxHeight).toBeCloseTo(393.6);
  });

  it('consumes one input only once across stability timer and Enter, and allows a deliberate rescan', async () => {
    const raw = ' CH334U,250,TRACE-1 ';
    await act(async () => { scanner().props.onChangeText(raw); });
    await act(async () => { await jest.advanceTimersByTimeAsync(150); });
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: raw } }); });
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(prepareLabelReprint).toHaveBeenCalledWith(raw);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(scanner().props.value).toBe('');
    await scan(raw);
    expect(prepareLabelReprint).toHaveBeenCalledTimes(2);
    expect(submitLabelReprint).toHaveBeenCalledTimes(2);
  });

  it('merges an early native Enter with the final HLS change before requesting one print', async () => {
    const raw = 'HLS~#~IC.00000226.00~#~10~#~EXAMPLEPKG001~#~1';
    const submit = () => scanner().props.onSubmitEditing({ nativeEvent: { text: raw } });
    await act(async () => { scanner().props.onChangeText(raw.slice(0, -2)); });
    await act(async () => { submit(); });
    expect(prepareLabelReprint).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onChangeText(raw); });
    await act(async () => { submit(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(150); });

    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(prepareLabelReprint).toHaveBeenCalledWith(raw);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(scanner().props.value).toBe('');
  });

  it('separates two HLS labels if native change coalesces them after the first Enter', async () => {
    const first = 'HLS~#~IC.00000226.00~#~10~#~EXAMPLEPKG001~#~1';
    const second = 'HLS~#~IC.00000226.00~#~15~#~EXAMPLEPKG002~#~1';
    await act(async () => { scanner().props.onChangeText(first.slice(0, -2)); });
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: first } }); });
    await act(async () => { scanner().props.onChangeText(first + second); });
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: first + second } }); });
    await act(async () => { await jest.advanceTimersByTimeAsync(150); });

    expect(jest.mocked(prepareLabelReprint).mock.calls).toEqual([[first], [second]]);
    expect(submitLabelReprint).toHaveBeenCalledTimes(2);
    expect(scanner().props.value).toBe('');
  });

  it.each(['\r\n', '\n'])('keeps embedded %j in a streamed QR intact until the final Enter and does not submit a partial line', async ending => {
    const pieces = [
      'SYNTHETIC BRAND/', 'PART NO.:MODEL-X/', 'PACKAGE:DFN8/', 'QUANTITY:250/',
      'LOT ID:TEST-LOT/', 'DATE CODE:2614/', 'MSL3/', 'Track ID:TEST-BOX',
    ];
    const raw = pieces.join(ending);
    const prepared = task('MODEL-X', {
      sourceQr: raw,
      record: { ...task('MODEL-X').record, source_qr: raw },
    });
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(prepared);
    for (let index = 0; index < pieces.length - 1; index += 1) {
      const partial = pieces.slice(0, index + 1).join(ending) + ending;
      await act(async () => { scanner().props.onChangeText(partial); });
      await act(async () => { await jest.advanceTimersByTimeAsync(149); });
      expect(scanner().props.value).toBe(partial);
      expect(prepareLabelReprint).not.toHaveBeenCalled();
      expect(submitLabelReprint).not.toHaveBeenCalled();
    }
    await act(async () => { scanner().props.onChangeText(raw); });
    await act(async () => { await jest.advanceTimersByTimeAsync(149); });
    expect(prepareLabelReprint).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: raw } }); });
    await act(async () => { await jest.advanceTimersByTimeAsync(150); });

    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(prepareLabelReprint).toHaveBeenCalledWith(raw);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(submitLabelReprint).toHaveBeenCalledWith(prepared, expect.any(Object));
    expect(jest.mocked(submitLabelReprint).mock.calls[0][0].record.source_qr).toBe(raw);
    expect(scanner().props.value).toBe('');
    expect(root.root.findByType('Alert' as unknown as React.ElementType).props.visible).toBe(false);
  });

  it('silently ignores a 1D field scan, creates no task and accepts the next QR normally', async () => {
    jest.mocked(prepareLabelReprint).mockRejectedValueOnce(new IgnoredLabelReprintScan());
    await scan('LX32F003F6P6');
    expect(submitLabelReprint).not.toHaveBeenCalled();
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(root.root.findByType('Alert' as unknown as React.ElementType).props.visible).toBe(false);
    expect(text()).toContain('等待扫码');
    expect(text()).not.toContain('LX32F003F6P6');
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    expect(scanner().props.value).toBe('');
    expect(scanner().props.processing).toBe(false);
    await scan('CH334U,250,TRACE-1');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(text()).toContain('CH334U,250,TRACE-1');
  });

  it('continues to show an unknown structured QR error without printing', async () => {
    jest.mocked(prepareLabelReprint).mockRejectedValueOnce(new Error('未匹配到二维码解析规则'));
    await scan('UNKNOWN/100/LOT');
    expect(feedbackError).toHaveBeenCalledWith('scanInvalid');
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    expect(submitLabelReprint).not.toHaveBeenCalled();
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    expect(alert.props.visible).toBe(true);
    expect(alert.props.message).toBe('未匹配到二维码解析规则');
  });

  it('keeps the remaining failed package available and resumes scanning only after the last retry', async () => {
    const jobs = ['PACK-A', 'PACK-B'].map(id => task(id, {
      internalPackageId: id, internalAction: 'create', status: 'failed', retryAllowed: true, lastError: '连接中断',
    }));
    jest.mocked(loadInternalLabelTasks).mockResolvedValueOnce({ tasks: jobs, unreadableIds: [] });
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    const retryFirst = async () => {
      await act(async () => { buttons('核对后重试')[0].props.onPress(); });
      const alert = root.root.findByType('Alert' as unknown as React.ElementType);
      await act(async () => {
        alert.props.onClose();
        alert.props.buttons.find((button: { text: string }) => button.text === '核对并提交').onPress();
      });
      await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    };
    expect(buttons('核对后重试')).toHaveLength(2);
    await retryFirst();
    expect(buttons('核对后重试')).toHaveLength(1);
    expect(scanner().props.editable).toBe(false);
    await retryFirst();
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(scanner().props.editable).toBe(true);
    expect(jest.mocked(submitLabelReprint).mock.calls.map(([job]) => job.id)).toEqual(['PACK-A', 'PACK-B']);
  });

  it.each([false, true])('keeps an uncertain print receipt distinct from rejection (retry allowed=%s)', async retryAllowed => {
    jest.mocked(submitLabelReprint).mockResolvedValueOnce(task('UNKNOWN', { status: 'failed', resultUnknown: true, retryAllowed }));
    await scan('UNKNOWN');
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['pending']]);
    expect(text()).toContain('待核对出纸');
    expect(text()).not.toMatch(/本次未打印|失败待处理|标签打印提交失败/);
    expect(buttons('核对后重试')).toHaveLength(retryAllowed ? 1 : 0);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('retries the same task and closes the task modal after submission succeeds', async () => {
    const failed = task('CH334U', { status: 'failed', lastError: '同步助手未连接', retryAllowed: true });
    jest.mocked(submitLabelReprint).mockResolvedValueOnce(failed)
      .mockResolvedValueOnce({ ...failed, status: 'submitted', lastError: '' });
    await scan('CH334U');
    expect(root.root.findAllByType(Modal)).toHaveLength(1);
    await act(async () => { buttons('核对后重试')[0].props.onPress(); });
    const alert = root.root.findByType('Alert' as unknown as React.ElementType);
    expect(alert.props.visible).toBe(true);
    expect(alert.props.message).toContain('同步助手未连接');
    expect(alert.props.message).toContain('请先核对两张标签是否已出纸');
    expect(alert.props.message).toContain('重新提交原任务');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    await act(async () => {
      alert.props.buttons.find((button: { text: string }) => button.text === '核对并提交').onPress();
      alert.props.onClose();
    });
    expect(submitLabelReprint).toHaveBeenNthCalledWith(2, failed,
      expect.objectContaining({ retryConfirmed: true, shouldContinue: expect.any(Function) }));
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['failed'], ['submitted']]);
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(text()).toContain('已提交同步助手');
  });

  it('does not offer retry when no matching template exists', async () => {
    jest.mocked(submitLabelReprint).mockResolvedValue(task('CH334U', {
      status: 'failed', lastError: '没有对应模板，本次未打印', errorCode: 'NO_TEMPLATE', retryAllowed: false,
    }));
    await scan('CH334U');
    expect(buttons('核对后重试')).toHaveLength(0);
    expect(text()).toContain('本次未打印');
    await act(async () => { buttons('查看原因')[0].props.onPress(); });
    expect(root.root.findByType('Alert' as unknown as React.ElementType).props.message).toContain('没有对应模板，本次未打印');
  });

  it('shows type and local time alongside code, specification, quantity and status on both surfaces', async () => {
    const supplierTask = task('CH334U', { inventoryCode: 'IC.QINHENG.001' });
    const internalTask = task('RES.01120042.00', {
      internalPackageId: 'OLDPACKAGE001', internalAction: 'create',
      record: { ...task('RES.01120042.00').record, inventory_code: 'RES.01120042.00', specification: '12KΩ，±1%，0402' },
    });
    jest.mocked(prepareLabelReprint).mockResolvedValueOnce(supplierTask).mockResolvedValueOnce(internalTask);
    await scan('CH334U');
    const supplierRow = ['标签补打', formatPrintTaskTime(supplierTask.createdAt), 'IC.QINHENG.001', '250 PCS', 'CH334U', '已提交同步助手'];
    expect(recentRows()).toEqual([supplierRow]);
    await scan('RES.01120042.00');
    expect(text()).toContain('最近标签任务');
    const internalRow = ['新建内部标签', formatPrintTaskTime(internalTask.createdAt), 'RES.01120042.00', '250 PCS', '12KΩ，±1%，0402', '已提交同步助手'];
    expect(recentRows()).toEqual([internalRow, supplierRow]);
    await act(async () => { buttons('打印任务')[0].props.onPress(); });

    const list = root.root.findByType(AppModalCard).findByProps({ testID: 'label-reprint-task-list' });
    expect(listRows()).toEqual([[...internalRow, '#AGE001 · OLDPACKAGE001'], supplierRow]);
    expect(list.findAllByType('Button' as unknown as React.ElementType)).toHaveLength(0);
  });

  it.each([0, 3, 8])('keeps the close action outside the scrollable body with %i task receipts on a small PDA', async (count) => {
    for (let index = 0; index < count; index += 1) {
      await scan(`TASK-${index}`);
    }
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });

    const card = root.root.findByType(AppModalCard);
    const renderedCard = card.findAllByType(View).find((node) =>
      StyleSheet.flatten(node.props.style)?.overflow === 'hidden');
    expect(renderedCard).toBeDefined();
    const initialHeight = StyleSheet.flatten(renderedCard!.props.style).height;
    expect(initialHeight).toBeCloseTo(393.6);
    const taskScroll = card.findByProps({ testID: 'label-reprint-task-list' });
    const header = card.findAllByType(View).find(node => node.props.testID === 'app-modal-card-header')!;
    const footer = card.findAllByType(View).find(node => node.props.testID === 'app-modal-card-footer')!;
    expect(header.props.onLayout).toBeUndefined();
    expect(footer.props.onLayout).toBeUndefined();
    expect(taskScroll.props.onContentSizeChange).toBeUndefined();
    expect(StyleSheet.flatten(taskScroll.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
    expect(taskScroll.props.showsVerticalScrollIndicator).toBe(true);
    expect(taskScroll.findAllByType('Button' as unknown as React.ElementType)
      .filter((node) => node.props.label === '稍后')).toHaveLength(0);
    expect(card.props.stretchBody).toBe(true);
    expect(card.props.bodyStyle).toMatchObject({ flexShrink: 1, minHeight: 0 });
    expect(card.props).toMatchObject({ stableListHeight: true, scrollMode: 'body' });
    expect(card.findAllByType(ScrollView)).toHaveLength(1);
    expect(card.findAllByProps({ testID: 'app-modal-card-scroll' })).toHaveLength(0);
    expect(StyleSheet.flatten(card.findByProps({ testID: 'app-modal-card-body-frame' }).props.style))
      .toMatchObject({ flex: 1, minHeight: 0 });
    expect(taskScroll.props).toMatchObject({ scrollEnabled: true, keyboardDismissMode: 'on-drag' });
    expect(buttons('稍后')).toHaveLength(1);
    if (count > 0) {
      expect(taskScroll.findAllByType(Text).filter((node) =>
        typeof node.props.children === 'string' && /^TASK-\d+$/.test(node.props.children)))
        .toHaveLength(count);
    } else {
      expect(text()).toContain('暂无打印任务');
    }
    const submitCount = jest.mocked(submitLabelReprint).mock.calls.length;
    await act(async () => { buttons('稍后')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(submitLabelReprint).toHaveBeenCalledTimes(submitCount);
  });

  it('uses a plain task overlay and bounds the card to the actual window while keeping the footer outside the list', async () => {
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(KeyboardAvoidingView)).toHaveLength(0);
    const overlay = root.root.findAllByType(View).find(node => node.props.testID === 'label-reprint-task-overlay')!;
    expect(overlay).toBeDefined();
    expect(overlay.props.behavior).toBeUndefined();
    const viewport = root.root.findByProps({ testID: 'label-reprint-task-viewport' });
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 300 } } }); });
    expect(root.root.findByType(AppModalCard).props.style).toEqual({ maxHeight: 300 });
    expect(buttons('稍后')).toHaveLength(1);
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 436 } } }); });
    expect(root.root.findByType(AppModalCard).props.style.maxHeight).toBeCloseTo(393.6);

    // A zero-height transient layout must not hide the controls while the modal mounts.
    await act(async () => { viewport.props.onLayout({ nativeEvent: { layout: { height: 0 } } }); });
    expect(root.root.findByType(AppModalCard).props.style.maxHeight).toBeCloseTo(393.6);
    windowDimensionsSpy.mockReturnValue({ width: 320, height: 240, scale: 1, fontScale: 1 });
    await act(async () => { root.update(<LabelReprintScreen />); });
    // The safe-area padding also bounds the card before the next native layout event arrives.
    expect(root.root.findByType(AppModalCard).props.style.maxHeight)
      .toBe(240 - Math.max(Spacing.md, 24) - Math.max(Spacing.md, 20));
  });

  it('discards live work and old prepare results but retains the latest completed summary on tab return', async () => {
    const oldPrepare = defer<LabelReprintTask>();
    const currentSubmit = defer<LabelReprintTask>();
    jest.mocked(prepareLabelReprint).mockReturnValueOnce(oldPrepare.promise)
      .mockResolvedValueOnce(task('NEW-TASK'));
    jest.mocked(submitLabelReprint).mockReturnValueOnce(currentSubmit.promise);
    await scan('OLD-TASK');
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(text()).toContain('等待扫码');
    await scan('NEW-TASK');
    expect(scanner().props.processing).toBe(true);
    await act(async () => { oldPrepare.resolve(task('OLD-TASK')); });
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
    expect(scanner().props.processing).toBe(true);
    expect(text()).not.toContain('OLD-TASK');
    await act(async () => { currentSubmit.resolve(task('NEW-TASK', { status: 'submitted' })); });
    expect(text()).toContain('NEW-TASK');
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(recentRows()[0]).toContain('NEW-TASK');
    expect(scanner().props.value).toBe('');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('queues scans in memory, pauses at a failure modal, and discards queued scans on exit', async () => {
    const firstSubmit = defer<LabelReprintTask>();
    jest.mocked(submitLabelReprint).mockReturnValueOnce(firstSubmit.promise);
    await scan('FIRST');
    await scan('SECOND');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    await act(async () => { firstSubmit.resolve(task('FIRST', { status: 'failed', retryAllowed: true })); });
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    await scan('WHILE-MODAL');
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(500); });
    expect(prepareLabelReprint).toHaveBeenCalledTimes(1);
    expect(recentRows()[0]).toContain('FIRST');
    expect(text()).not.toContain('SECOND');
    await act(async () => { buttons('打印任务')[0].props.onPress(); });
    expect(rowText(taskList()).join('')).toContain('只读');
    expect(buttons('核对后重试')).toHaveLength(0);
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  });

  it('aborts an old submission and ignores its late receipt while the new visit remains busy', async () => {
    const oldSubmission = defer<LabelReprintTask>();
    const newSubmission = defer<LabelReprintTask>();
    jest.mocked(submitLabelReprint).mockReturnValueOnce(oldSubmission.promise)
      .mockReturnValueOnce(newSubmission.promise);
    await scan('OLD-SUBMIT');
    const oldOptions = jest.mocked(submitLabelReprint).mock.calls[0][1];
    await act(async () => { mockBlur?.(); mockBlur = mockFocus?.(); });
    expect(oldOptions?.signal?.aborted).toBe(true);
    expect(oldOptions?.shouldContinue?.()).toBe(false);
    await scan('NEW-SUBMIT');
    await act(async () => { oldSubmission.resolve(task('OLD-SUBMIT', { status: 'failed', retryAllowed: true })); });
    expect(scanner().props.processing).toBe(true);
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Modal)).toHaveLength(0);
    expect(text()).not.toContain('OLD-SUBMIT');
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    await act(async () => { newSubmission.resolve(task('NEW-SUBMIT', { status: 'submitted' })); });
    expect(jest.mocked(feedbackPrintResult).mock.calls).toEqual([['submitted']]);
    expect(text()).toContain('NEW-SUBMIT');
    expect(scanner().props.processing).toBe(false);
  });
});
