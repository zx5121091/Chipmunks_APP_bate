import TestRenderer, { act } from 'react-test-renderer';
import { Dimensions, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppPressable } from '@/components/AppPressable';
import { UiToolbarButton } from '@/components/UiRedesign';
import { UiPagination } from '@/components/UiPagination';
import { WarehouseAccountRow } from '@/components/WarehouseWorkPanel';
import { getInternalLabelsPage, voidInternalLabels } from '@/utils/database';
import { ERP_ACCOUNTS } from '@/utils/erpAccounts';
import { buildInternalLabel, type InternalLabelPackage } from '@/utils/internalLabelCode';
import { prepareManagedReprint } from '@/utils/internalLabels';
import { applyLabelQuantityCorrection, submitLabelReprint } from '@/utils/labelReprint';
import { feedbackPrintResult } from '@/utils/feedback';
import InternalLabelsScreen from '../index';

const mockConfirm = jest.fn();
const mockToast = jest.fn();
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));
jest.mock('@/hooks/useTheme', () => {
  const theme = require('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => ({ back: jest.fn() }) }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }),
}));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/CustomAlert', () => ({
  useCustomAlert: () => ({ showConfirm: mockConfirm, showToast: mockToast, showError: mockToast, showAlert: mockToast }),
}));
jest.mock('@/components/UiRedesign', () => ({ UiToolbarButton: 'Button' }));
jest.mock('@/components/UiPagination', () => ({ UiPagination: 'Page' }));
jest.mock('@/components/WarehouseWorkPanel', () => ({ WarehouseAccountRow: 'Account', notifyAccountSwitch: jest.fn() }));
jest.mock('@/utils/database', () => ({ getInternalLabelsPage: jest.fn(), voidInternalLabels: jest.fn() }));
jest.mock('@/utils/feedback', () => ({ feedbackPrintResult: jest.fn(), feedbackDeleted: jest.fn() }));
jest.mock('@/utils/internalLabels', () => ({ prepareManagedReprint: jest.fn() }));
jest.mock('@/utils/labelReprint', () => ({
  submitLabelReprint: jest.fn(), applyLabelQuantityCorrection: jest.fn(), parseLabelCorrectionQuantity: Number,
  createInternalLabelReprintTask: (pack: InternalLabelPackage) => ({ internalPackageId: pack.packageId }),
}));
jest.mock('@/utils/erpAccounts', () => ({
  ERP_ACCOUNTS: [{ key: 'shanghai-chipmunk', name: '上海花栗鼠' }, { key: 'wuxi-duneng', name: '无锡笃能' }],
  isErpAccountAvailable: () => true,
}));

const label: InternalLabelPackage = {
  accountKey: 'shanghai-chipmunk', packageId: 'ABCDEF123456F6P012', revision: 1, quantity: 12,
  inventoryCode: 'RES.12', inventoryName: '电阻', specification: '0402', warehouseCode: '001', warehouseName: '无锡总仓',
};
const item = { label, deleteBlock: '', printBlock: '', createdAt: '2026-12-17T05:00:00Z' };
const result = { items: [item, { ...item, label: { ...label, packageId: 'ABCDEF123456F6P013' }, deleteBlock: '已有业务记录' }],
  total: 12, totalPages: 2 };
let root: TestRenderer.ReactTestRenderer;
const button = (name: string) => root.root.findAllByType(UiToolbarButton).find(node => node.props.label === name)!;
const headers = () => root.root.findAllByType(AppPressable).filter(node => node.props.accessibilityState?.expanded !== undefined);
const checks = () => root.root.findAllByType(AppPressable).filter(node => node.props.accessibilityRole === 'checkbox');
const selectPage = () => root.root.findAllByType(AppPressable).find(node =>
  ['全选本页', '取消全选'].includes(node.props.accessibilityLabel))!;
const batchButtons = () => root.root.findAllByType(UiToolbarButton).filter(node =>
  /^(?:取消选择|批量删除)/.test(node.props.label));
const toggle = (index = 0) => act(async () => { headers()[index].props.onPress(); });
const visibleText = () => root.root.findAllByType(Text).map(node => node.props.children).flat().join(' ');
const waitForPage = async () => act(async () => { jest.advanceTimersByTime(250); });
beforeEach(async () => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.mocked(getInternalLabelsPage).mockResolvedValue(result);
  await act(async () => { root = TestRenderer.create(<InternalLabelsScreen />); });
  await waitForPage();
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  jest.useRealTimers();
});

it('keeps short numbers visible, expands just one row and never selects it by opening the details', async () => {
  expect(visibleText()).toContain('#F6P012');
  expect(visibleText()).toContain('#F6P013');
  expect(visibleText()).not.toContain(label.packageId);
  expect(visibleText()).not.toContain(label.warehouseName);
  for (const action of ['补打 1 张', '改量', '删除']) expect(button(action)).toBeUndefined();
  await act(async () => { checks()[0].props.onPress(); });
  expect(button('批量删除 (1)').props.disabled).toBe(false);
  expect(button('补打 1 张')).toBeUndefined();
  await toggle();
  expect(visibleText()).toContain(label.packageId);
  expect(visibleText()).toContain(label.warehouseName);
  expect(button('删除').props.disabled).toBe(false);
  await toggle(1);
  expect(headers().map(node => node.props.accessibilityState.expanded)).toEqual([false, true]);
  expect(visibleText()).not.toContain(label.packageId);
  expect(visibleText()).toContain('已有业务记录');
  expect(button('删除').props.disabled).toBe(true);
  expect(button('补打 1 张').props.disabled).toBe(false);
  expect(checks()[0].props.accessibilityState.checked).toBe(true);
  await toggle(1);
  expect(button('删除')).toBeUndefined();
  expect(visibleText()).toContain('#F6P013');
  expect(getInternalLabelsPage).toHaveBeenCalledTimes(1);
  expect(submitLabelReprint).not.toHaveBeenCalled();
  expect(voidInternalLabels).not.toHaveBeenCalled();
});

it('reveals clipped buttons once and ignores late measurements after a drag or collapse', async () => {
  const list = root.root.findByType(FlatList);
  const scroll = jest.spyOn(list.instance, 'scrollToOffset').mockImplementation(() => undefined);
  const viewport = { measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) => done(0, 196, 349, 362) };
  jest.spyOn(list.instance, 'getNativeScrollRef').mockReturnValue(viewport);
  const measure = () => {
    const row = root.root.findAllByType(View).find(node =>
      node.props.collapsable === false && node.props.onLayout && node.findAllByType(UiToolbarButton).length === 3)!;
    let callback!: (x: number, y: number, w: number, h: number) => void;
    row.instance.measureInWindow = (done: typeof callback) => { callback = done; };
    row.props.onLayout();
    return (y: number) => callback(0, y, 320, 48);
  };
  list.props.onScroll({ nativeEvent: { contentOffset: { y: 100 } } });
  await toggle();
  measure()(220);
  expect(scroll).not.toHaveBeenCalled();
  await toggle(1);
  const afterDrag = measure();
  list.props.onScrollBeginDrag();
  afterDrag(550);
  expect(scroll).not.toHaveBeenCalled();
  await toggle();
  const afterCollapse = measure();
  await toggle();
  afterCollapse(550);
  expect(scroll).not.toHaveBeenCalled();
  await toggle(1);
  const atBottom = measure();
  atBottom(550);
  atBottom(550);
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(scroll).toHaveBeenCalledWith({ offset: 146, animated: false });
  list.instance.getNativeScrollRef.mockReturnValue({});
  await toggle();
  measure();
  expect(button('补打 1 张').props.disabled).toBe(false);
  expect(scroll).toHaveBeenCalledTimes(1);
});

it.each([false, true])('keeps the first checked label above the new batch bar (expanded: %s)', async expanded => {
  const list = root.root.findByType(FlatList);
  const scroll = jest.spyOn(list.instance, 'scrollToOffset').mockImplementation(() => undefined);
  const viewport = { measureInWindow: (done: (x: number, y: number, w: number, h: number) => void) => done(0, 132, 349, 370) };
  jest.spyOn(list.instance, 'getNativeScrollRef').mockReturnValue(viewport);
  if (expanded) await toggle();
  const firstCheck = async () => {
    await act(async () => { checks()[0].props.onPress(); });
    const target = root.root.findAllByType(View).find(node => node.props.collapsable === false &&
      (expanded ? node.findAllByType(UiToolbarButton).length === 3 : node.findAllByType(AppPressable).includes(checks()[0])))!;
    const bar = root.root.findAllByType(View).find(node =>
      node.props.onLayout && node.findAllByType(UiToolbarButton).includes(button('取消选择')))!;
    let callback!: (x: number, y: number, w: number, h: number) => void;
    target.instance.measureInWindow = (done: typeof callback) => { callback = done; };
    bar.props.onLayout();
    return () => callback(0, 492, 320, 48);
  };
  (await firstCheck())();
  expect(scroll).toHaveBeenCalledWith({ offset: 44, animated: false });
  await act(async () => { button('取消选择').props.onPress(); });
  const pending = await firstCheck();
  await act(async () => { button('取消选择').props.onPress(); });
  pending();
  expect(scroll).toHaveBeenCalledTimes(1);
});

it('keeps controls tied to the full ID when two packages share the same short number', async () => {
  const other = { ...label, packageId: 'DIFFERENT123F6P012' };
  jest.mocked(getInternalLabelsPage).mockResolvedValueOnce({
    items: [item, { ...item, label: other }], total: 2, totalPages: 1,
  });
  await toggle();
  await act(async () => { root.root.findByType(TextInput).props.onChangeText('#F6P012'); });
  await waitForPage();
  expect(button('补打 1 张')).toBeUndefined();
  await toggle(1);
  expect(visibleText()).toContain(other.packageId);
  expect(visibleText()).not.toContain(label.packageId);
  await act(async () => { button('删除').props.onPress(); });
  expect(mockConfirm.mock.calls[0][1]).toContain(other.packageId);
  expect(voidInternalLabels).not.toHaveBeenCalled();
});

it.each([[320, 480, 1.3], [349, 558, 1], [349, 558, 1.3], [360, 640, 1]])(
  'limits long material text to two summary lines on %i × %i, font scale %s, with separate touch targets',
  async (width, height, fontScale) => {
    const window = Dimensions.get('window');
    const screen = Dimensions.get('screen');
    const viewport = { width, height, fontScale, scale: 1.375 };
    const pack = { ...label, inventoryCode: 'CAP.00000742.00', inventoryName: '多层陶瓷电容器', specification: 'X7R ±10% 50V 100nF 0402'.repeat(5) };
    try {
      jest.mocked(getInternalLabelsPage).mockResolvedValueOnce({
        items: [{ ...item, label: pack, printBlock: '待换贴', deleteBlock: '待换贴' }], total: 1, totalPages: 1,
      });
      await act(async () => {
        Dimensions.set({ window: viewport, screen: viewport });
        root.root.findByType(TextInput).props.onChangeText('CAP');
      });
      await waitForPage();
      const summary = () => headers()[0].findAllByType(Text);
      expect(summary().slice(0, 2).map(text => text.props.numberOfLines)).toEqual([1, 1]);
      expect(StyleSheet.flatten(headers()[0].props.style).minHeight).toBeGreaterThanOrEqual(48);
      expect(StyleSheet.flatten(checks()[0].props.style).width).toBeGreaterThanOrEqual(48);
      expect(checks()[0].props.disabled).toBe(true);
      await toggle();
      expect(summary().slice(0, 2).every(text => text.props.numberOfLines === undefined)).toBe(true);
      expect(visibleText()).toContain(pack.specification);
      expect(visibleText()).toContain('待换贴');
      for (const action of ['补打 1 张', '改量', '删除']) expect(button(action).props.disabled).toBe(true);
    } finally {
      await act(async () => { Dimensions.set({ window, screen }); });
    }
  });

it('only shows the batch bar while selected and clears it without changing the expanded label', async () => {
  expect(batchButtons()).toHaveLength(0);
  expect(root.root.findByType(WarehouseAccountRow).props.inline).toBe(true);
  expect(StyleSheet.flatten(selectPage().props.style)).toMatchObject({ width: 48, minHeight: 48 });
  expect(selectPage().props.accessibilityLabel).toBe('全选本页');
  await toggle();
  await act(async () => { checks()[0].props.onPress(); });
  expect(batchButtons().map(node => node.props.label)).toEqual(['取消选择', '批量删除 (1)']);
  expect(selectPage().props.accessibilityLabel).toBe('取消全选');
  await act(async () => { button('取消选择').props.onPress(); });
  expect(batchButtons()).toHaveLength(0);
  expect(checks()[0].props.accessibilityState.checked).toBe(false);
  expect(headers()[0].props.accessibilityState.expanded).toBe(true);
  await act(async () => { selectPage().props.onPress(); });
  expect(checks().map(node => node.props.accessibilityState.checked)).toEqual([true, false]);
  await act(async () => { selectPage().props.onPress(); });
  expect(batchButtons()).toHaveLength(0);
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(voidInternalLabels).not.toHaveBeenCalled();
});

it('extends a partial selection to all unlocked labels, then hides the bar when searching', async () => {
  const next = { ...item, label: { ...label, packageId: 'ABCDEF123456F6P014' } };
  jest.mocked(getInternalLabelsPage).mockResolvedValueOnce({ ...result, items: [...result.items, next] });
  await act(async () => { root.root.findByType(UiPagination).props.onPageChange(2); });
  await waitForPage();
  await act(async () => { checks()[0].props.onPress(); });
  expect(selectPage().props.accessibilityLabel).toBe('全选本页');
  await act(async () => { selectPage().props.onPress(); });
  expect(checks().map(node => node.props.accessibilityState.checked)).toEqual([true, false, true]);
  await act(async () => { button('批量删除 (2)').props.onPress(); });
  expect(mockConfirm.mock.calls[0][1]).toContain('已选 2 张内部标签');
  expect(voidInternalLabels).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(TextInput).props.onChangeText('RES'); });
  await waitForPage();
  expect(batchButtons()).toHaveLength(0);
});

it('selects only eligible items on this page, asks before deletion and clears selection on page and account changes', async () => {
  await toggle();
  await act(async () => { selectPage().props.onPress(); });
  await act(async () => { button('批量删除 (1)').props.onPress(); });
  expect(mockConfirm.mock.calls[0][1]).toContain('#F6P012');
  expect(voidInternalLabels).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(UiPagination).props.onPageChange(2); });
  await waitForPage();
  expect(button('改量')).toBeUndefined();
  expect(batchButtons()).toHaveLength(0);
  await toggle();
  await act(async () => { selectPage().props.onPress(); });
  await act(async () => { root.root.findByType(WarehouseAccountRow).props.onChange(ERP_ACCOUNTS[1]); });
  await waitForPage();
  expect(getInternalLabelsPage).toHaveBeenLastCalledWith('wuxi-duneng', '', 1);
  expect(button('改量')).toBeUndefined();
  expect(batchButtons()).toHaveLength(0);
});

it('deletes only after explicit confirmation and reloads the registry', async () => {
  await toggle();
  await act(async () => { button('删除').props.onPress(); });
  expect(voidInternalLabels).not.toHaveBeenCalled();
  await act(async () => { mockConfirm.mock.calls[0][2](); });
  await waitForPage();
  expect(voidInternalLabels).toHaveBeenCalledWith(label.accountKey, [label]);
  expect(getInternalLabelsPage).toHaveBeenCalledTimes(2);
});

it('uses the correction workflow only when the quantity changed and leaves activation to the print tab', async () => {
  const correction = { id: 'new', status: 'submitted', internalAction: 'correction' } as Awaited<ReturnType<typeof submitLabelReprint>>;
  jest.mocked(applyLabelQuantityCorrection).mockResolvedValueOnce(correction);
  jest.mocked(submitLabelReprint).mockResolvedValueOnce(correction);
  await toggle();
  await act(async () => { button('改量').props.onPress(); });
  const input = () => root.root.findAllByType(TextInput).find(node => node.props.accessibilityLabel === '正确数量')!;
  await act(async () => { input().props.onChangeText('12'); });
  await act(async () => { button('确认打印').props.onPress(); });
  expect(submitLabelReprint).not.toHaveBeenCalled();
  await act(async () => { input().props.onChangeText('10'); });
  await act(async () => { button('确认打印').props.onPress(); });
  expect(applyLabelQuantityCorrection).toHaveBeenCalledWith({ internalPackageId: label.packageId }, 10, label.accountKey);
  expect(submitLabelReprint).toHaveBeenCalledWith(correction);
  expect(feedbackPrintResult).toHaveBeenCalledWith('replacement');
  expect(prepareManagedReprint).not.toHaveBeenCalled();
});

it('scans for lookup only and prevents rapid double presses from printing twice', async () => {
  const qr = buildInternalLabel(label);
  await act(async () => { root.root.findByType(TextInput).props.onChangeText(qr + '\r\n'); });
  await waitForPage();
  expect(getInternalLabelsPage).toHaveBeenLastCalledWith(label.accountKey, qr, 1);
  expect(prepareManagedReprint).not.toHaveBeenCalled();
  expect(button('补打 1 张')).toBeUndefined();
  await toggle();
  const task = { id: 'job', status: 'submitted' } as Awaited<ReturnType<typeof submitLabelReprint>>;
  jest.mocked(prepareManagedReprint).mockResolvedValueOnce(task);
  jest.mocked(submitLabelReprint).mockResolvedValueOnce(task);
  await act(async () => {
    const press = button('补打 1 张').props.onPress;
    press();
    press();
  });
  expect(prepareManagedReprint).toHaveBeenCalledTimes(1);
  expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  expect(submitLabelReprint).toHaveBeenCalledWith(task);
});
