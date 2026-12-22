import AsyncStorage from '@react-native-async-storage/async-storage';
import { STORAGE_KEYS } from '@/constants/config';
import { Spacing } from '@/constants/theme';
import { syncExcelToComputer } from '@/utils/excel';
import { buildInboundSheets, buildInboundExportFileNameFromNo } from '@/utils/inboundExport';
import { buildInventorySheets, buildInventoryExportFileNameFromNo } from '@/utils/inventoryExport';
import { Fragment } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { ActivityIndicator, FlatList, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { MotionCollapse } from '@/components/AppMotion';
import InboundRecordsScreen from '../index';
import InventoryRecordsScreen from '@/screens/inventory-records';
import {
  getInboundRecordsByNo, getInboundArchiveSnapshot, getInventoryCheckRecordsByNo,
  getInternalLabelSpecifications,
  updateInboundDocumentSyncStatus, updateInventoryCheckDocumentSyncStatus,
  type InboundRecord, type InventoryCheckRecord,
  getInboundDocumentSummaries,
  getInventoryCheckDocumentSummaries,
} from '@/utils/database';

let mockFocusCallback: (() => void | (() => void)) | undefined;
let mockFocusCleanup: (() => void) | undefined;
let mockRouteParams: { documentNo?: string; warehouseId?: string } = {};
const mockAlert = {
  showConfirm: jest.fn((_title: string, _message: string, confirm: () => void) => confirm()),
  AlertComponent: null,
};
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('expo-router', () => ({
  useNavigation: () => ({ getState: () => ({ index: 0 }) }),
  useFocusEffect: (callback: () => void | (() => void)) => require('react').useEffect(() => {
    mockFocusCallback = callback;
    mockFocusCleanup = callback() || undefined;
    return () => { mockFocusCleanup?.(); };
  }, [callback]),
}));
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({ back: jest.fn() }),
  useSafeSearchParams: () => mockRouteParams,
}));
jest.mock('@/hooks/useTheme', () => {
  const theme = require('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AppPillToast', () => ({ AppPillToast: 'Notice' }));
jest.mock('@/components/CustomAlert', () => ({
  useCustomAlert(options: { bottom: number }) {
    const { showToast, ToastContainer } = require('@/utils/toast').useToast(options);
    return { ...mockAlert, showToast, AlertComponent: require('react').createElement(ToastContainer) };
  },
}));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
jest.mock('@/utils/feedback', () => ({ feedbackDeleted: jest.fn(), feedbackError: jest.fn(), feedbackWarning: jest.fn(), feedbackSyncComplete: jest.fn() }));
jest.mock('@/utils/excel', () => ({ formatSyncErrorMessage: (message: string) => message, syncExcelToComputer: jest.fn() }));
jest.mock('@/utils/erpAccounts', () => ({ ERP_ACCOUNTS: [
  { key: 'shanghai-chipmunk', name: '账套 A' }, { key: 'wuxi-duneng', name: '账套 B' },
] }));
jest.mock('@/utils/database', () => ({
  getSystemConfigValue: (key: string) => require('@react-native-async-storage/async-storage').getItem(key),
  getAllWarehouses: jest.fn(async () => [{ id: 'W1', name: '仓库 A' }, { id: 'W2', name: '仓库 B' }]),
  getInboundDocumentSummaries: jest.fn(), getInventoryCheckDocumentSummaries: jest.fn(),
  getInboundRecordsByNo: jest.fn(async () => []), getInventoryCheckRecordsByNo: jest.fn(async () => []),
  getInboundArchiveSnapshot: jest.fn(),
  getInventoryCheckArchiveSnapshot: jest.fn(async () => ({ inventoryArchiveId: 'archive-1', inventoryArchiveRevision: 1 })),
  getInternalLabelSpecifications: jest.fn(async () => new Map<string, string>()),
  deleteInboundDocument: jest.fn(async () => undefined), deleteInboundRecord: jest.fn(async () => undefined),
  deleteInventoryCheckDocument: jest.fn(async () => undefined), deleteInventoryCheckRecord: jest.fn(async () => undefined),
  updateInboundDocumentSyncStatus: jest.fn(async () => undefined), updateInventoryCheckDocumentSyncStatus: jest.fn(async () => undefined),
}));

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
const document = (suffix: string) => ({
  inbound_no: `II-${suffix}`, check_no: `PD-${suffix}`, warehouse_id: suffix === 'B' ? 'W2' : 'W1',
  warehouse_name: `仓库 ${suffix}`, erp_account_key: suffix === 'B' ? 'wuxi-duneng' : 'shanghai-chipmunk',
  erp_account_name: `账套 ${suffix}`, erp_account_keys: suffix === 'B' ? 'wuxi-duneng' : 'shanghai-chipmunk',
  completion_status: 'partial' as const, created_at: '2026/10/15 15:00', in_date: '2026-10-15',
  record_count: 1, model_count: 1, total_quantity: 40, whole_count: 1, partial_count: 0,
  sync_status: 'pending' as const,
});
type Row = ReturnType<typeof document>;
const variants = [
  { name: 'inbound', Screen: InboundRecordsScreen, query: getInboundDocumentSummaries, read: getInboundRecordsByNo, update: updateInboundDocumentSyncStatus,
    all: '全部仓库', scopeA: '仓库 A', scopeB: '仓库 B', secondKey: 'W2' },
  { name: 'inventory', Screen: InventoryRecordsScreen, query: getInventoryCheckDocumentSummaries, read: getInventoryCheckRecordsByNo, update: updateInventoryCheckDocumentSyncStatus,
    all: '全部账套', scopeA: '账套 A', scopeB: '账套 B', secondKey: 'wuxi-duneng' },
];
const list = (root: TestRenderer.ReactTestRenderer) => root.root.findAllByType(FlatList)
  .find(node => node.props.refreshControl)!;
const documentHeaders = (row: TestRenderer.ReactTestRenderer) =>
  row.root.findAllByType(TouchableOpacity).filter(node => node.props.testID === 'history-document-header');
const renderDocumentRows = (root: TestRenderer.ReactTestRenderer, target: Row) => {
  const { data, keyExtractor, renderItem } = list(root).props;
  return data.filter((item: Row | { document: Row }) => {
    const owner = 'document' in item ? item.document : item;
    return owner.warehouse_id === target.warehouse_id && owner.inbound_no === target.inbound_no && owner.check_no === target.check_no;
  }).map((item: Row | { document: Row }) => (
    <Fragment key={keyExtractor(item)}>{renderItem({ item })}</Fragment>
  ));
};
const pressText = async (scope: TestRenderer.ReactTestInstance, text: string) => {
  const button = scope.findAllByType(TouchableOpacity).find(node =>
    node.findAllByType(Text).some(label => label.props.children === text));
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => { button.props.onPress(); });
};
const changeScope = async (root: TestRenderer.ReactTestRenderer, current: string, target: string) => {
  await pressText(root.root, current);
  const picker = root.root.findAllByType(FlatList).find(node => !node.props.refreshControl)!;
  await pressText(picker, target);
};
const refresh = async (root: TestRenderer.ReactTestRenderer) => {
  await act(async () => { void list(root).props.refreshControl.props.onRefresh(); });
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockRouteParams = {};
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  mockFocusCallback = undefined;
  mockFocusCleanup = undefined;
});

describe.each(variants)('$name document request ownership', variant => {
  let root: TestRenderer.ReactTestRenderer;
  const mount = async () => {
    jest.mocked(variant.query).mockImplementation(async (...args) => {
      const scope = variant.name === 'inventory' ? args[1] : args[0];
      return [document(scope === variant.secondKey ? 'B' : 'A')];
    });
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
  };
  afterEach(async () => { if (root) await act(async () => { root.unmount(); }); });

  it('marks only the selected scope, returns to all and clears the previous expansion', async () => {
    await mount();
    const options = () => root.root.findAllByType(TouchableOpacity)
      .filter(node => node.props.accessibilityRole === 'radio');
    const checked = () => options().filter(node => node.props.accessibilityState.checked)
      .map(node => node.findByType(Text).props.children);
    await pressText(root.root, variant.all);
    expect(options().map(node => node.findByType(Text).props.children)).toEqual([
      variant.all, variant.scopeA, variant.scopeB,
    ]);
    expect(checked()).toEqual([variant.all]);
    await act(async () => { options()[2].props.onPress(); });
    // 退出动画结束前保留最后一帧，期间弹层已隐藏且不再允许点选。
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(options()).toHaveLength(0);
    expect(list(root).props.data).toEqual([document('B')]);
    jest.mocked(variant.read).mockResolvedValueOnce([]);
    await act(async () => { documentHeaders(root)[0].props.onPress(); });
    expect(documentHeaders(root)[0].props.accessibilityState.expanded).toBe(true);
    await pressText(root.root, variant.scopeB);
    expect(checked()).toEqual([variant.scopeB]);
    await act(async () => { options()[0].props.onPress(); });
    expect(list(root).props.data).toEqual([document('A')]);
    expect(documentHeaders(root)[0].props.accessibilityState.expanded).toBe(false);
    await pressText(root.root, variant.all);
    expect(checked()).toEqual([variant.all]);
  });

  it('keeps both Android document summaries on an unclipped rounded surface after repeated collapses', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    try {
      const documents = [
        { ...document('A'), check_date: '2026-10-15', model_count: 2, record_count: 6, total_quantity: 8804 },
        { ...document('B'), check_date: '2026-10-15', model_count: 1, record_count: 9, total_quantity: 62064 },
      ].map(item => ({ ...item, sync_status: 'success' as const }));
      jest.mocked(variant.query).mockResolvedValue(documents);
      jest.mocked(variant.read).mockImplementation(async no => [{
        id: no, inventory_code: 'INV', scan_model: no, quantity: 1,
      } as InboundRecord & InventoryCheckRecord]);
      await act(async () => { root = TestRenderer.create(<variant.Screen />); });

      const expanded = new Set<number>();
      const checkBothCards = () => {
        const headers = documentHeaders(root);
        expect(headers).toHaveLength(2);
        documents.forEach((item, index) => {
          const header = headers[index];
          const open = expanded.has(index);
          const labels = header.findAllByType(Text).map(label => [label.props.children].flat().join(''));
          expect(labels).toEqual(expect.arrayContaining([
            variant.name === 'inbound' ? item.inbound_no : item.check_no, item.erp_account_name,
            '已同步 ·', '2026-10-15 ·', String(item.model_count), '型号', String(item.record_count), '明细',
            index === 0 ? '8,804' : '62,064', variant.name === 'inventory' ? '实盘' : 'PCS', '重新同步',
          ]));
          expect(header.findAllByType(TouchableOpacity).some(button =>
            button.props.accessibilityLabel === '已同步，重新同步' && !button.props.disabled)).toBe(true);
          expect(header.props.accessibilityState.expanded).toBe(open);
          const surface = StyleSheet.flatten(header.props.style);
          expect(surface.marginTop ?? 0).toBe(index === 0 ? 0 : Spacing.sm);
          expect(surface.overflow ?? 'visible').toBe('visible');
          expect(surface.elevation ?? 0).toBe(0);
          expect(surface.borderRadius).toBeGreaterThan(0);
          expect(surface.borderBottomLeftRadius ?? surface.borderRadius).toBe(open ? 0 : surface.borderRadius);
          expect(surface.borderBottomRightRadius ?? surface.borderRadius).toBe(open ? 0 : surface.borderRadius);
        });
        const { data, renderItem, ItemSeparatorComponent } = list(root).props;
        expect(ItemSeparatorComponent).toBeUndefined();
        const tails = data.filter((row: { lastInDocument?: boolean }) => row.lastInDocument);
        expect(tails).toHaveLength(expanded.size);
        for (const row of tails) {
          const radius = StyleSheet.flatten(headers[0].props.style).borderRadius;
          expect(StyleSheet.flatten(renderItem({ item: row }).props.style)).toMatchObject({
            borderBottomLeftRadius: radius, borderBottomRightRadius: radius,
          });
        }
      };
      checkBothCards();
      for (const index of [0, 0, 1, 1, 0, 1, 0, 1]) {
        await act(async () => { await documentHeaders(root)[index].props.onPress(); });
        if (expanded.has(index)) expanded.delete(index);
        else expanded.add(index);
        checkBothCards();
      }
    } finally {
      Object.defineProperty(Platform, 'OS', originalPlatform);
    }
  });

  it('keeps a long number on one line during a slow read and stops its spinner immediately when collapsed', async () => {
    const item = document('2026-12-08-1234567890123456789012345678901234567890');
    const number = variant.name === 'inbound' ? item.inbound_no : item.check_no;
    const pending = deferred<(InboundRecord & InventoryCheckRecord)[]>();
    jest.mocked(variant.query).mockResolvedValue([item]);
    jest.mocked(variant.read).mockImplementationOnce(() => pending.promise);
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    const header = () => documentHeaders(root)[0];
    const title = () => header().find(node => node.type === Text && node.props.children === number);
    const summaries = list(root).props.data;
    const toggle = () => act(async () => { header().props.onPress(); });
    const checkClosed = (spinnerVisible: boolean) => {
      expect(header().props.accessibilityState.expanded).toBe(false);
      expect(title().props.numberOfLines).toBe(1);
      expect(header().findAllByType(ActivityIndicator)).toHaveLength(spinnerVisible ? 1 : 0);
      expect(header().findAllByProps({ testID: 'document-expanded-details' })).toHaveLength(0);
      expect(list(root).props.data).toBe(summaries);
    };
    await toggle();
    checkClosed(false);
    await act(async () => { jest.advanceTimersByTime(199); });
    checkClosed(false);
    await act(async () => { jest.advanceTimersByTime(1); });
    checkClosed(true);
    await toggle();
    checkClosed(false);
    await act(async () => { pending.resolve([{
      id: 'ROW-A', inventory_code: 'INV', scan_model: 'MODEL-A', quantity: 1,
    } as InboundRecord & InventoryCheckRecord]); });
    checkClosed(false);
    await toggle();
    expect(header().props.accessibilityState.expanded).toBe(true);
    expect(title().props.numberOfLines).toBeUndefined();
    expect(list(root).props.data[1]).toMatchObject({ kind: 'group', group: { model: 'MODEL-A' } });
    expect(header().findAllByType(ActivityIndicator)).toHaveLength(0);
    expect(variant.read).toHaveBeenCalledTimes(1);
  });

  it.each([50, 250])('opens after a %i ms read and clears the loading indicator when ready', async delay => {
    const pending = deferred<never[]>();
    jest.mocked(variant.read).mockImplementationOnce(() => pending.promise);
    await mount();
    const header = () => documentHeaders(root)[0];
    await act(async () => { header().props.onPress(); });
    expect(header().props.accessibilityState).toMatchObject({ expanded: false, busy: true });
    expect(header().findAllByType(ActivityIndicator)).toHaveLength(0);
    await act(async () => { jest.advanceTimersByTime(delay); });
    expect(header().findAllByType(ActivityIndicator)).toHaveLength(delay >= 200 ? 1 : 0);
    await act(async () => { pending.resolve([]); });
    expect(header().props.accessibilityState).toMatchObject({ expanded: true, busy: false });
    expect(header().findAllByProps({ testID: 'document-expanded-details' }).length).toBeGreaterThan(0);
    expect(header().findAllByType(ActivityIndicator)).toHaveLength(0);
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(header().findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('shows the account only in the summary after expanding the document', async () => {
    await mount();
    let row!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => { row = TestRenderer.create(list(root).props.renderItem({ item: document('A') })); });
      await act(async () => { documentHeaders(row)[0].props.onPress(); });
      await act(async () => { row.update(list(root).props.renderItem({ item: document('A') })); });
      const labels = row.root.findAllByType(Text).map(node => node.props.children).flat().join('');
      expect(labels.match(/账套 A/g)).toHaveLength(1);
      expect(labels).not.toContain('账套：');
      expect(labels).toContain('点型号展开明细');
      if (variant.name === 'inbound') {
        expect(labels).toContain('部分入库');
        expect(labels).toContain('可继续扫码');
      } else {
        expect(labels).not.toContain('入库');
        expect(labels).not.toContain('可继续扫码');
      }
    } finally {
      if (row) await act(async () => { row.unmount(); });
    }
  });

  it('groups stock code case variants only when model and version match and keeps trace details', async () => {
    const record = (id: string, quantity: number, actual: number, extra: Partial<InboundRecord & InventoryCheckRecord> = {}) => ({
      id, inventory_code: 'INV-A', scan_model: 'MODEL-A', version: 'V1', quantity, actual_quantity: actual,
      batch: 'BATCH-A', productionDate: '2528', traceNo: 'TRACE-A', created_at: '2026/10/15 15:00', ...extra,
    } as InboundRecord & InventoryCheckRecord);
    jest.mocked(variant.read).mockResolvedValueOnce([
      record('R1', 10, 7, { inventory_code: 'Inv-A' }), record('R2', 20, 0, { traceNo: '  ' }),
      record('R3', 30, 25, { version: 'V2' }),
      record('R4', 40, 35, { inventory_code: 'INV-B' }),
      record('R5', 50, 45, { version: '' }),
      record('R6', 60, 55, { scan_model: 'MODEL-B' }),
    ]);
    await mount();
    let row!: TestRenderer.ReactTestRenderer;
    const labels = (node: TestRenderer.ReactTestInstance) => node.findAllByType(Text)
      .map(label => [label.props.children].flat().join(''));
    const groups = () => row.root.findAllByType(TouchableOpacity)
      .filter(node => labels(node).some(label => label.startsWith('型号：')));
    const render = () => renderDocumentRows(root, document('A'));
    try {
      await act(async () => { row = TestRenderer.create(<>{render()}</>); });
      await act(async () => { documentHeaders(row)[0].props.onPress(); });
      await act(async () => { row.update(<>{render()}</>); });
      expect(groups()).toHaveLength(5);
      const sameVersion = groups().find(node => {
        const text = labels(node);
        return text.includes('存货编码：Inv-A') && text.includes('型号：MODEL-A') && text.includes('版本号：V1');
      })!;
      expect(labels(sameVersion).slice(0, 4)).toEqual(['存货编码：Inv-A', '型号：MODEL-A', '版本号：V1', '2 条明细']);
      expect(labels(sameVersion)[4]).toBe(variant.name === 'inventory' ? '7' : '30');
      expect(groups().some(node => labels(node).includes('版本号：-'))).toBe(true);
      await act(async () => { sameVersion.props.onPress(); });
      await act(async () => { row.update(<>{render()}</>); });
      const details = row.root.findAllByType(TouchableOpacity).filter(node => node.props.testID !== 'history-document-header' && node.props.onLongPress);
      expect(details).toHaveLength(2);
      expect(labels(details[0])).toEqual([
        '批次：BATCH-A', '生产日期：2528', '追溯码：TRACE-A',
        variant.name === 'inventory' ? '实盘 7' : '10', '/ PCS',
      ]);
      expect(labels(details[1])).toEqual([
        '批次：BATCH-A', '生产日期：2528', '追溯码：-',
        variant.name === 'inventory' ? '实盘 0' : '20', '/ PCS',
      ]);
      for (const detail of details) {
        mockAlert.showConfirm.mockImplementationOnce(() => undefined);
        await act(async () => { detail.props.onLongPress(); });
      }
      const messages = mockAlert.showConfirm.mock.calls.slice(-2).map(([, message]) => message);
      expect(messages[0]).toContain('追溯码：TRACE-A');
      expect(messages[1]).toContain('记录保存时间：2026-10-15 15:00\n记录编号：R2');
    } finally {
      if (row) await act(async () => { row.unmount(); });
    }
  });

  it('handles three rapid taps without duplicate reads or waiting for animation callbacks', async () => {
    await mount();
    const pending = deferred<never[]>();
    jest.mocked(variant.read).mockClear().mockImplementationOnce(() => pending.promise);
    let row!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => { row = TestRenderer.create(list(root).props.renderItem({ item: document('A') })); });
      const press = documentHeaders(row)[0].props.onPress;
      await act(async () => { void press(); void press(); void press(); });
      expect(variant.read).toHaveBeenCalledTimes(1);
      await act(async () => { pending.resolve([]); });
      await act(async () => { row.update(list(root).props.renderItem({ item: document('A') })); });
      expect(row.root.findAllByProps({ testID: 'document-expanded-details' }).length).toBeGreaterThan(0);
      expect(row.root.findAllByType(MotionCollapse)).toHaveLength(0);
      await act(async () => { await documentHeaders(row)[0].props.onPress(); });
      await act(async () => { row.update(list(root).props.renderItem({ item: document('A') })); });
      expect(row.root.findAllByProps({ testID: 'document-expanded-details' })).toHaveLength(0);
    } finally {
      if (row) await act(async () => { row.unmount(); });
    }
  });

  it('allows a single click to retry after a failed detail read', async () => {
    await mount();
    jest.mocked(variant.read).mockClear().mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce([]);
    let row!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => { row = TestRenderer.create(list(root).props.renderItem({ item: document('A') })); });
      await act(async () => { await documentHeaders(row)[0].props.onPress(); });
      await act(async () => { row.update(list(root).props.renderItem({ item: document('A') })); });
      expect(row.root.findAllByProps({ testID: 'document-expanded-details' })).toHaveLength(0);
      await act(async () => { await documentHeaders(row)[0].props.onPress(); });
      await act(async () => { row.update(list(root).props.renderItem({ item: document('A') })); });
      expect(variant.read).toHaveBeenCalledTimes(2);
      expect(row.root.findAllByProps({ testID: 'document-expanded-details' }).length).toBeGreaterThan(0);
    } finally {
      if (row) await act(async () => { row.unmount(); });
    }
  });

  it('keeps the refresh list in one viewport from initial load to rapid back', async () => {
    const pending = deferred<Row[]>();
    jest.mocked(variant.query).mockReturnValueOnce(pending.promise);
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    const initial = list(root);
    for (let parent = initial.parent; parent; parent = parent.parent) {
      expect(parent.type).not.toBe(ScrollView);
    }
    expect(StyleSheet.flatten(root.root.findAllByType(View)[0].props.style).paddingBottom).toBe(24);
    expect(StyleSheet.flatten(initial.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
    expect(initial.props.refreshControl.props.onRefresh).toEqual(expect.any(Function));
    await act(async () => { mockFocusCleanup?.(); });
    await act(async () => { pending.resolve([document('late')]); });
    expect(list(root)).toBe(initial);
    expect(initial.props.data).toHaveLength(0);
    expect(variant.read).not.toHaveBeenCalled();
  });

  it('virtualizes a long history and an expanded document with many scans in the same list', async () => {
    const documents = Array.from({ length: 1200 }, (_, index) => document(String(index)));
    const records = Array.from({ length: 400 }, (_, index) => ({
      id: String(index), inventory_code: 'INV', scan_model: 'MODEL', version: '1', quantity: 1,
    } as InboundRecord & InventoryCheckRecord));
    jest.mocked(variant.query).mockResolvedValue(documents);
    jest.mocked(variant.read).mockResolvedValueOnce(records);
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });

    const collapsed = list(root).props.data;
    for (let parent = list(root).parent; parent; parent = parent.parent) {
      expect(parent.type).not.toBe(ScrollView);
    }
    expect(collapsed).toBe(documents);
    expect(list(root).props).toMatchObject({ initialNumToRender: 6, maxToRenderPerBatch: 4 });
    expect(documentHeaders(root)).toHaveLength(6);
    expect(variant.read).not.toHaveBeenCalled();
    expect(list(root).props.removeClippedSubviews).toBe(false);
    const summary = list(root).props.renderItem({ item: documents[0] });
    await act(async () => { summary.props.onPress(); });
    expect(list(root).props.data).toHaveLength(documents.length + 1);

    let group!: TestRenderer.ReactTestRenderer;
    try {
      const groupItem = list(root).props.data[1];
      await act(async () => { group = TestRenderer.create(list(root).props.renderItem({ item: groupItem })); });
      await act(async () => { group.root.findByType(TouchableOpacity).props.onPress(); });
      const expanded = list(root).props.data;
      expect(expanded).toHaveLength(documents.length + 1 + records.length);
      expect(expanded.slice(2, 2 + records.length).map((item: { record: InboundRecord }) => item.record)).toEqual(records);
      for (const index of [1, 2, 1 + records.length]) {
        const row = list(root).props.renderItem({ item: expanded[index], index });
        expect(StyleSheet.flatten(row.props.style).marginTop ?? 0).toBe(0);
      }
      expect(new Set(expanded.map(list(root).props.keyExtractor)).size).toBe(expanded.length);
      expect(expanded[2 + records.length]).toBe(documents[1]);
      expect(variant.read).toHaveBeenCalledTimes(1);
      await act(async () => { summary.props.onPress(); });
      expect(list(root).props.data).toBe(collapsed);
    } finally {
      if (group) await act(async () => { group.unmount(); });
    }
  });

  it('ignores a late manual refresh from A and leaves the newer B refresh running', async () => {
    await mount();
    await changeScope(root, variant.all, variant.scopeA);
    const lateA = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => lateA.promise);
    await refresh(root);
    await changeScope(root, variant.scopeA, variant.scopeB);
    expect(list(root).props.data).toEqual([document('B')]);

    const lateB = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => lateB.promise);
    await refresh(root);
    expect(list(root).props.refreshControl.props.refreshing).toBe(true);
    await act(async () => { lateA.resolve([document('OLD-A')]); });
    expect(list(root).props.data).toEqual([document('B')]);
    expect(list(root).props.refreshControl.props.refreshing).toBe(true);
    await act(async () => { lateB.resolve([document('NEW-B')]); });
    expect(list(root).props.data).toEqual([document('NEW-B')]);
    expect(list(root).props.refreshControl.props.refreshing).toBe(false);
  });

  it('does not show a stale refresh failure after changing scope', async () => {
    await mount();
    await changeScope(root, variant.all, variant.scopeA);
    const lateA = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => lateA.promise);
    await refresh(root);
    await changeScope(root, variant.scopeA, variant.scopeB);
    await act(async () => { lateA.reject(new Error('late A failed')); });
    expect(list(root).props.data).toEqual([document('B')]);
    expect(root.root.findAllByType('Notice').filter(node => node.props.visible !== false)).toHaveLength(0);
  });

  it('keeps the newest refresh when the same scope completes out of order', async () => {
    await mount();
    const first = deferred<Row[]>();
    const second = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await refresh(root);
    await refresh(root);
    await act(async () => { second.resolve([document('NEW')]); });
    await act(async () => { first.resolve([document('OLD')]); });
    expect(list(root).props.data).toEqual([document('NEW')]);
  });

  it('ignores refresh results from the previous page visit', async () => {
    await mount();
    const oldVisit = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => oldVisit.promise);
    await refresh(root);
    jest.mocked(variant.query).mockResolvedValueOnce([document('REENTERED')]);
    await act(async () => {
      mockFocusCleanup?.();
      mockFocusCleanup = mockFocusCallback?.() || undefined;
    });
    await act(async () => { oldVisit.resolve([document('OLD-VISIT')]); });
    expect(list(root).props.data).toEqual([document('REENTERED')]);
  });

  it.each(['refresh', 'reenter'] as const)('reloads expanded details on %s and discards the collapsed cache', async action => {
    await mount();
    const first = document('A');
    const second = document('OTHER');
    jest.mocked(variant.query).mockResolvedValue([first, second]);
    await refresh(root);
    const toggle = (item: Row) => act(async () => { list(root).props.renderItem({ item }).props.onPress(); });
    await toggle(first);
    await toggle(second);
    await toggle(second);
    expect(variant.read).toHaveBeenCalledTimes(2);
    if (action === 'refresh') await refresh(root);
    else await act(async () => {
      mockFocusCleanup?.();
      mockFocusCleanup = mockFocusCallback?.() || undefined;
    });
    expect(variant.read).toHaveBeenCalledTimes(3);
    expect(variant.read).toHaveBeenLastCalledWith(variant.name === 'inventory' ? first.check_no : first.inbound_no,
      'W1', ...(variant.name === 'inventory' ? [] : ['shanghai-chipmunk']));
    await toggle(second);
    expect(variant.read).toHaveBeenCalledTimes(4);
  });

  it('ignores a superseded detail failure while the refreshed detail is still loading', async () => {
    await mount();
    const old = deferred<never[]>();
    const latest = deferred<never[]>();
    jest.mocked(variant.read).mockImplementationOnce(() => old.promise).mockImplementationOnce(() => latest.promise);
    const render = () => list(root).props.renderItem({ item: document('A') });
    await act(async () => { render().props.onPress(); });
    await refresh(root);
    await act(async () => { old.reject(new Error('old request')); });
    expect(root.root.findAllByType('Notice').filter(node => node.props.visible !== false)).toHaveLength(0);
    expect(JSON.stringify(render().props.children)).not.toContain('document-expanded-details');
    await act(async () => { latest.resolve([]); });
    expect(JSON.stringify(render().props.children)).toContain('document-expanded-details');
  });

  it('ignores a late delete reload after the filter has changed', async () => {
    await mount();
    await changeScope(root, variant.all, variant.scopeA);
    const deletedScope = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => deletedScope.promise);
    await act(async () => { list(root).props.renderItem({ item: document('A') }).props.onLongPress(); });
    expect(mockAlert.showConfirm).toHaveBeenCalledTimes(1);
    await changeScope(root, variant.scopeA, variant.scopeB);
    await act(async () => { deletedScope.resolve([]); });
    expect(list(root).props.data).toEqual([document('B')]);
    expect(root.root.findAllByType('Notice').filter(node => node.props.visible !== false)).toHaveLength(0);
  });
});

describe.each(variants)('$name home document shortcut', variant => {
  let root: TestRenderer.ReactTestRenderer;
  const no = variant.name === 'inbound' ? 'II-A' : 'PD-A';
  const target = document('A');
  const mount = async (rows: Row[]) => {
    jest.mocked(variant.query).mockResolvedValue(rows);
    jest.mocked(variant.read).mockResolvedValue([]);
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
  };
  const expanded = () => list(root).props.renderItem({ item: target });
  const isExpanded = () => {
    const body = expanded().props.children;
    return JSON.stringify(body).includes('document-expanded-details');
  };
  afterEach(async () => { if (root) await act(async () => root.unmount()); });

  it('opens the exact warehouse document and places it ahead of a long list without changing other row order', async () => {
    mockRouteParams = { documentNo: no, warehouseId: 'W1' };
    const sameNumberInOtherWarehouse = { ...target, warehouse_id: 'W2' };
    const newer = Array.from({ length: 15 }, (_, i) => document(`NEW-${i}`));
    await mount([sameNumberInOtherWarehouse, ...newer, target]);
    expect(list(root).props.data).toEqual([target, sameNumberInOtherWarehouse, ...newer]);
    expect(variant.read).toHaveBeenCalledTimes(1);
    expect(variant.read).toHaveBeenCalledWith(no, 'W1', ...(variant.name === 'inbound' ? ['shanghai-chipmunk'] : []));
    expect(isExpanded()).toBe(true);
    expect(root.root.findAllByType('Notice').filter(node => node.props.visible !== false)).toHaveLength(0);
  });

  it('lets the user collapse, refresh and switch filters without reopening the shortcut', async () => {
    mockRouteParams = { documentNo: no, warehouseId: 'W1' };
    await mount([document('B'), target]);
    await act(async () => { expanded().props.onPress(); });
    expect(isExpanded()).toBe(false);
    await refresh(root);
    expect(isExpanded()).toBe(false);
    expect(variant.read).toHaveBeenCalledTimes(1);
    await changeScope(root, variant.all, variant.scopeB);
    expect(list(root).props.data).toEqual([document('B'), target]);
    expect(isExpanded()).toBe(false);
    expect(variant.read).toHaveBeenCalledTimes(1);
  });

  it.each(['deleted', 'missing-warehouse'] as const)('reports a %s target once and never opens another warehouse by number', async reason => {
    mockRouteParams = { documentNo: no, ...(reason === 'deleted' ? { warehouseId: 'W1' } : {}) };
    const other = { ...target, warehouse_id: 'W2' };
    await mount([other]);
    expect(list(root).props.data).toEqual([other]);
    expect(variant.read).not.toHaveBeenCalled();
    const notices = () => root.root.findAllByType('Notice').filter(node => node.props.visible !== false);
    expect(notices()).toHaveLength(1);
    expect(notices()[0].props.text).toContain('已删除或不存在');
    await act(async () => { jest.runOnlyPendingTimers(); });
    await refresh(root);
    expect(notices()).toHaveLength(0);
    expect(variant.read).not.toHaveBeenCalled();
  });

  it('keeps ordinary menu navigation in its original order with all documents collapsed', async () => {
    await mount([document('B'), target]);
    expect(list(root).props.data).toEqual([document('B'), target]);
    expect(variant.read).not.toHaveBeenCalled();
    expect(isExpanded()).toBe(false);
  });

  it('retries locating after a summary read failure instead of reporting a missing document', async () => {
    mockRouteParams = { documentNo: no, warehouseId: 'W1' };
    jest.mocked(variant.query).mockRejectedValueOnce(new Error('busy'));
    await mount([target]);
    expect(variant.read).not.toHaveBeenCalled();
    expect(root.root.findByType('Notice').props.text).toContain('记录加载失败');
    await refresh(root);
    expect(variant.read).toHaveBeenCalledWith(no, 'W1', ...(variant.name === 'inbound' ? ['shanghai-chipmunk'] : []));
    expect(isExpanded()).toBe(true);
  });

  it('does not apply an unfinished shortcut after the user has changed the filter', async () => {
    mockRouteParams = { documentNo: no, warehouseId: 'W1' };
    const initial = deferred<Row[]>();
    jest.mocked(variant.query).mockImplementationOnce(() => initial.promise);
    await mount([target]);
    await changeScope(root, variant.all, variant.scopeB);
    await act(async () => { initial.resolve([target]); });
    expect(variant.read).not.toHaveBeenCalled();
    expect(isExpanded()).toBe(false);
  });

  it('ignores late target details after changing scope and allows a failed detail read to be retried by tapping', async () => {
    mockRouteParams = { documentNo: no, warehouseId: 'W1' };
    jest.mocked(variant.read).mockRejectedValueOnce(new Error('busy'));
    await mount([target]);
    expect(isExpanded()).toBe(false);
    await act(async () => { expanded().props.onPress(); });
    expect(isExpanded()).toBe(true);
    expect(variant.read).toHaveBeenCalledTimes(2);
    await act(async () => { expanded().props.onPress(); });
    // A new visit with an in-flight target read must respect the existing page owner guard.
    await act(async () => root.unmount());
    const details = deferred<never[]>();
    jest.mocked(variant.read).mockImplementationOnce(() => details.promise);
    await mount([target]);
    await changeScope(root, variant.all, variant.scopeB);
    await act(async () => { details.resolve([]); });
    expect(isExpanded()).toBe(false);
  });
});


describe.each(variants)('$name repeat document sync', variant => {
  let root: TestRenderer.ReactTestRenderer;
  const savedRow = (model: string, quantity: number) => ({
    id: model, inbound_no: 'II-A', check_no: 'PD-A', warehouse_id: 'W1', warehouse_name: '仓库 A',
    scan_model: model, model, quantity, actual_quantity: quantity, batch: 'BATCH', check_type: 'whole',
    created_at: '2026/10/15 15:00', inventory_code: 'INV',
    erp_account_name: '账套 A',
  } as InboundRecord & InventoryCheckRecord);
  const button = () => root.root.findAllByType(TouchableOpacity).find(node =>
    node.props.accessibilityRole === 'button' && node.props.accessibilityLabel?.includes('同步'))!;
  const pressSync = async () => {
    await act(async () => { button().props.onPress({ stopPropagation: jest.fn() }); });
  };
  const mount = async (status: 'pending' | 'success' | 'failed' = 'success') => {
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
    jest.mocked(variant.query).mockResolvedValue([{ ...document('A'), sync_status: status }]);
    jest.mocked(variant.read).mockResolvedValue([savedRow('OLD', 40)]);
    jest.mocked(getInboundArchiveSnapshot).mockImplementation(async (...args) => {
      const records = await getInboundRecordsByNo(...args);
      return records.length ? {
        records, sharedFileName: false, archive: { inboundArchiveId: 'inbound-1', inboundArchiveRevision: 3 },
      } : null;
    });
    jest.mocked(variant.update).mockResolvedValue(undefined);
    jest.mocked(syncExcelToComputer).mockResolvedValue({ success: true });
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
  };
  afterEach(async () => { if (root) await act(async () => { root.unmount(); }); });

  if (variant.name === 'inventory') {
    it('keeps an accepted count untouched when reading its rows fails before upload', async () => {
      await mount('success');
      jest.mocked(getInventoryCheckRecordsByNo).mockRejectedValueOnce(new Error('database is closed'));
      await pressSync();
      expect(variant.update).not.toHaveBeenCalled();
      expect(syncExcelToComputer).not.toHaveBeenCalled();
      expect(root.root.findByType('Notice').props.text).toContain('本次未发送');
      expect(require('@/utils/feedback').feedbackError).toHaveBeenCalledWith('syncFailed');
      expect(require('@/utils/feedback').feedbackSyncComplete).not.toHaveBeenCalled();
      expect(button().props.disabled).toBe(false);
      await pressSync();
      expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    });

    it('uses a registered specification when resyncing an older internal label count', async () => {
      await mount();
      const packageKey = 'HLS:ABC123456789';
      const specification = '川土微,CA-IS2062VW,集成隔离电源,CAN隔离器,独立逻辑电源,封装:SOIC16-WB';
      jest.mocked(getInventoryCheckRecordsByNo).mockResolvedValue([{ ...savedRow('隔离芯片', 40), package_key: packageKey }]);
      jest.mocked(getInternalLabelSpecifications).mockResolvedValueOnce(new Map([[packageKey, specification]]));
      await pressSync();
      expect(getInternalLabelSpecifications).toHaveBeenCalledWith([packageKey]);
      const sheets = jest.mocked(syncExcelToComputer).mock.calls[0][0];
      expect(sheets.map(sheet => sheet.rows[0][sheet.headers.indexOf('型号')])).toEqual([specification, specification]);
    });
  }

  it('does not submit or mark a saved document failed when its snapshot cannot be prepared', async () => {
    await mount('success');
    jest.mocked(variant.read).mockRejectedValueOnce(new Error('database is closed'));
    await pressSync();
    expect(syncExcelToComputer).not.toHaveBeenCalled();
    expect(variant.update).not.toHaveBeenCalled();
    expect(root.root.findByType('Notice').props.errorTitle).toContain('同步准备失败');
    expect(root.root.findByType('Notice').props.text).toContain('本次未发送');
    expect(button().props.disabled).toBe(false);
  });

  it('rejects broken connection settings without sending or leaking the pairing key and reads the new target on retry', async () => {
    await mount();
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: 'old', port: '99999', pairingKey: 'fixture-secret' }));
    await pressSync();
    expect(syncExcelToComputer).not.toHaveBeenCalled();
    expect(variant.update).not.toHaveBeenCalled();
    expect(root.root.findByType('Notice').props.errorTitle).toBe('同步配置无效');
    expect(root.root.findByType('Notice').props.text).not.toContain('fixture-secret');
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: ' new-host ', port: ' ' }));
    await pressSync();
    expect(jest.mocked(syncExcelToComputer).mock.calls[0][2]).toEqual({ ip: 'new-host', port: '8080' });
  });

  it('keeps one failed result and unlocks the button if writing that result fails', async () => {
    await mount('pending');
    jest.mocked(syncExcelToComputer).mockResolvedValueOnce({ success: false, message: '同步助手未连接' });
    jest.mocked(variant.update).mockRejectedValueOnce(new Error('write failed'));
    await pressSync();
    expect(variant.update).toHaveBeenCalledTimes(1);
    expect(root.root.findByType('Notice').props.text).toBe('同步助手未连接');
    expect(button().props.disabled).toBe(false);
    expect(require('@/utils/feedback').feedbackError).toHaveBeenCalledTimes(1);
  });

  it('records a delayed receipt for its own document only and leaves the new filter silent', async () => {
    await mount('pending');
    const upload = deferred<{ success: boolean; fileName: string }>();
    jest.mocked(syncExcelToComputer).mockReturnValueOnce(upload.promise);
    await pressSync();
    await changeScope(root, variant.all, variant.scopeB);
    await act(async () => { upload.resolve({ success: true, fileName: 'accepted.xlsx' }); });
    expect(jest.mocked(variant.update).mock.calls[0].slice(0, 4)).toEqual([
      variant.name === 'inbound' ? 'II-A' : 'PD-A', 'W1', 'success', 'accepted.xlsx',
    ]);
    expect(require('@/utils/feedback').feedbackSyncComplete).not.toHaveBeenCalled();
    expect(root.root.findByType('Notice').props.visible).toBe(false);
  });

  it.each(['pending', 'success', 'failed'] as const)('allows %s documents to sync again using fresh complete records and the same filename', async status => {
    await mount(status);
    expect(button().props.disabled).toBe(false);
    expect(button().props.accessibilityLabel).toContain(status === 'pending' ? '同步到电脑' : '重新同步');
    await pressSync();
    const rows = [savedRow('OLD', 40), savedRow('NEW', 60)];
    jest.mocked(variant.read).mockResolvedValue(rows);
    await pressSync();
    expect(variant.read).toHaveBeenCalledTimes(2);
    const no = variant.name === 'inbound' ? 'II-A' : 'PD-A';
    expect(variant.read).toHaveBeenLastCalledWith(no, 'W1', ...(variant.name === 'inbound' ? ['shanghai-chipmunk'] : []));
    expect(syncExcelToComputer).toHaveBeenCalledTimes(2);
    const calls = jest.mocked(syncExcelToComputer).mock.calls;
    const fileName = variant.name === 'inbound'
      ? buildInboundExportFileNameFromNo('仓库 A', no)
      : buildInventoryExportFileNameFromNo('仓库 A', 'complete', no);
    expect(calls.map(call => call[6])).toEqual([fileName, fileName]);
    expect(calls.map(call => call[7])).toEqual([
      ...Array(2).fill({ warehouse: { id: 'W1', name: '仓库 A' }, accountKey: 'shanghai-chipmunk',
        ...(variant.name === 'inventory' ? { inventoryArchiveId: 'archive-1', inventoryArchiveRevision: 1 }
          : { inboundArchiveId: 'inbound-1', inboundArchiveRevision: 3 }) }),
    ]);
    expect(calls[1][1]).toBe(variant.name === 'inbound' ? '/inbound' : '/inventory');
    expect(calls[1][0]).toEqual(variant.name === 'inbound' ? buildInboundSheets(rows) : buildInventorySheets(rows.map(row => ({ ...row, account_name: '账套 A' }))));
    expect(variant.update).toHaveBeenLastCalledWith(no, 'W1', 'success', fileName, undefined,
      ...(variant.name === 'inbound' ? ['shanghai-chipmunk', ['NEW', 'OLD'], expect.any(String)] : [['NEW', 'OLD']]));
    expect(button().props.disabled).toBe(false);
  });

  it('repairs an acknowledged upload offline without sending the file twice', async () => {
    const { feedbackWarning, feedbackSyncComplete } = require('@/utils/feedback');
    await mount('pending');
    jest.mocked(variant.update).mockRejectedValueOnce(new Error('storage busy'));
    await pressSync();
    expect(root.root.findByType('Notice').props.text).toContain('电脑已接收文件');
    expect(feedbackWarning).toHaveBeenCalledWith('syncNeedsReview');
    expect(feedbackSyncComplete).not.toHaveBeenCalled();
    await AsyncStorage.removeItem(STORAGE_KEYS.SYNC_CONFIG);
    await pressSync();
    expect(root.root.findByType('Notice').props.text).toContain('本机同步状态已补记');
    expect(feedbackSyncComplete).toHaveBeenCalledTimes(1);
    expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    expect(variant.update).toHaveBeenCalledTimes(2);
  });

  it('displays the current saved rows when the document changed during upload', async () => {
    await mount();
    const render = () => list(root).props.renderItem({ item: document('A') });
    await act(async () => { render().props.onPress(); });
    const upload = deferred<{ success: boolean }>();
    jest.mocked(syncExcelToComputer).mockReturnValueOnce(upload.promise);
    await pressSync();
    expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    jest.mocked(variant.read).mockResolvedValue([savedRow('AFTER-UPLOAD', 50)]);
    await act(async () => { upload.resolve({ success: true }); });
    const row = JSON.stringify(renderDocumentRows(root, document('A')));
    expect(row).toContain('AFTER-UPLOAD');
    expect(row).not.toContain('"OLD"');
  });

  it('keeps the expanded rows visible while their refresh is in flight', async () => {
    await mount();
    const render = () => list(root).props.renderItem({ item: document('A') });
    await act(async () => { render().props.onPress(); });
    const pending = deferred<(InboundRecord & InventoryCheckRecord)[]>();
    jest.mocked(variant.read).mockImplementationOnce(() => pending.promise);
    await refresh(root);
    expect(JSON.stringify(renderDocumentRows(root, document('A')))).toContain('OLD');
    await act(async () => { pending.resolve([savedRow('FRESH', 50)]); });
    const row = JSON.stringify(renderDocumentRows(root, document('A')));
    expect(row).toContain('FRESH');
    expect(row).not.toContain('"OLD"');
  });

  it('sends the changed document when a receipt belongs to a previous set of items', async () => {
    await mount('pending');
    jest.mocked(variant.update).mockRejectedValueOnce(new Error('storage busy'));
    await pressSync();
    jest.mocked(variant.read).mockResolvedValueOnce([savedRow('NEW', 40)]);
    await pressSync();
    expect(syncExcelToComputer).toHaveBeenCalledTimes(2);
    expect(root.root.findByType('Notice').props.text).toContain('已重新同步');
  });

  it('blocks rapid taps and retains the lock when leaving and returning to the page', async () => {
    await mount();
    const upload = deferred<{ success: boolean }>();
    jest.mocked(syncExcelToComputer).mockReturnValueOnce(upload.promise);
    const press = button().props.onPress;
    await act(async () => {
      press({ stopPropagation: jest.fn() });
      press({ stopPropagation: jest.fn() });
    });
    expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    expect(button().props.disabled).toBe(true);
    await act(async () => {
      mockFocusCleanup?.();
      mockFocusCleanup = mockFocusCallback?.() || undefined;
    });
    await pressSync();
    expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    await act(async () => { upload.resolve({ success: true }); });
    expect(button().props.disabled).toBe(false);
    await pressSync();
    expect(syncExcelToComputer).toHaveBeenCalledTimes(2);
  });

  it('releases the lock after failed upload even if writing its failure status also fails', async () => {
    await mount();
    jest.mocked(syncExcelToComputer).mockRejectedValueOnce(new Error('offline'));
    jest.mocked(variant.update).mockRejectedValueOnce(new Error('status write failed'));
    await pressSync();
    expect(button().props.disabled).toBe(false);
    expect(root.root.findAllByType('Notice').filter(node => node.props.visible !== false).length).toBeGreaterThan(0);
    await pressSync();
    expect(syncExcelToComputer).toHaveBeenCalledTimes(2);
  });

  it('does not upload a late record read after switching the filter', async () => {
    await mount();
    const rows = deferred<(InboundRecord & InventoryCheckRecord)[]>();
    jest.mocked(variant.read).mockReturnValueOnce(rows.promise);
    await pressSync();
    await changeScope(root, variant.all, variant.scopeB);
    await act(async () => { rows.resolve([savedRow('OLD', 40)]); });
    expect(syncExcelToComputer).not.toHaveBeenCalled();
  });
});
