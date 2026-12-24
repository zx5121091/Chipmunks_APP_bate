import TestRenderer, { act } from 'react-test-renderer';
import { BackHandler, FlatList, Platform, StyleSheet, Text, TextInput } from 'react-native';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import { exportOutboundHistoryToComputer } from '@/utils/outboundHistoryExport';
import OrdersScreen from '../index';
import InboundRecordsScreen from '@/screens/inbound-records';
import InventoryRecordsScreen from '@/screens/inventory-records';
import { getAllWarehouses, getInboundDocumentSummaries, getInventoryCheckDocumentSummaries, getQueryFilteredOrders, getQueryMaterialsByOrder, getQueryOrder, type Order, type MaterialRecord } from '@/utils/database';
import { MotionCollapse } from '@/components/AppMotion';
import { AnimatedCard } from '@/components/AnimatedCard';
import { STORAGE_KEYS } from '@/constants/config';
import { APP_MOTION } from '@/constants/motion';
import { formatDate } from '@/utils/time';

type FocusEntry = { callback: () => void | (() => void); cleanup?: () => void };
const mockFocusEntries = new Set<FocusEntry>();
let mockFocused = true;
let mockReduced = false;
let mockStackIndex = 0;
type StackListener = (event: { data: { closing: boolean } }) => void;
const mockListeners = new Map<string, StackListener>();
const mockNavigation = {
  getState: () => ({ index: mockStackIndex }),
  isFocused: () => mockFocused,
  addListener: (type: string, listener: StackListener) => {
    mockListeners.set(type, listener);
    return () => mockListeners.delete(type);
  },
};
const emitStack = (event: string, closing = false) => mockListeners.get(event)?.({ data: { closing } });
const mockBack = jest.fn();
const mockPush = jest.fn();
const mockAlert = { showConfirm: jest.fn(), showSuccess: jest.fn(), showError: jest.fn(), AlertComponent: null };
const mockParams: { orderNo?: string; warehouseId?: string } = {};
jest.mock('@/hooks/useAppMotion', () => ({ useAppMotion: () => mockReduced }));
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (callback: FocusEntry['callback']) => require('react').useEffect(() => {
    const entry: FocusEntry = { callback };
    mockFocusEntries.add(entry);
    if (mockFocused) entry.cleanup = callback() || undefined;
    return () => { entry.cleanup?.(); mockFocusEntries.delete(entry); };
  }, [callback]),
}));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/utils/portableSettings', () => require('@/utils/testing/portableSettingsFixture').portableSettingsFixture);
jest.mock('@/hooks/useSafeRouter', () => ({
  useSafeRouter: () => ({ back: mockBack, push: mockPush }), useSafeSearchParams: () => mockParams,
}));
jest.mock('@/hooks/useTheme', () => {
  const theme = jest.requireActual('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/AnimatedCard', () => ({ AnimatedCard: 'Card' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AppPillToast', () => ({ AppPillToast: 'Notice' }));
jest.mock('@/components/CustomAlert', () => ({ useCustomAlert: () => ({ ...mockAlert }) }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('@/utils/outboundHistoryExport', () => ({ exportOutboundHistoryToComputer: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/feedback', () => ({ feedbackDeleted: jest.fn(async () => undefined) }));
jest.mock('@/utils/excel', () => ({ formatSyncErrorMessage: jest.fn(), syncExcelToComputer: jest.fn() }));
jest.mock('@/utils/inboundExport', () => ({ buildInboundExportFileNameFromNo: jest.fn(), buildInboundSheets: jest.fn() }));
jest.mock('@/utils/inventoryExport', () => ({ buildInventoryExportFileNameFromNo: jest.fn(), buildInventorySheets: jest.fn() }));
jest.mock('@/utils/erpAccounts', () => ({ ERP_ACCOUNTS: [
  { key: 'shanghai-chipmunk', name: '账套 A' }, { key: 'wuxi-duneng', name: '账套 B' },
] }));
jest.mock('@/utils/database', () => {
  const warehouse = { id: 'W1', name: '仓库 A' };
  return {
    getQueryOrder: jest.fn(), getQueryMaterialsByOrder: jest.fn(), getQueryFilteredOrders: jest.fn(),
    getAllWarehouses: jest.fn(async () => [warehouse, { id: 'W2', name: '仓库 B' }]),
    getDefaultWarehouse: jest.fn(async () => warehouse),
    getInboundDocumentSummaries: jest.fn(async () => []), getInventoryCheckDocumentSummaries: jest.fn(async () => []),
    getInboundRecordsByNo: jest.fn(async () => []), getInventoryCheckRecordsByNo: jest.fn(async () => []),
    deleteInboundDocument: jest.fn(), deleteInboundRecord: jest.fn(),
    deleteInventoryCheckDocument: jest.fn(), deleteInventoryCheckRecord: jest.fn(),
    updateInboundDocumentSyncStatus: jest.fn(), updateInventoryCheckDocumentSyncStatus: jest.fn(),
  };
});

const order = { id: 'order-A', order_no: 'ORDER-A', customer_name: '客户 A',
  created_at: '2026/10/18 10:00', warehouse_id: 'W1' } as Order;
const material = { id: 'material-A', order_no: 'ORDER-A', model: 'MODEL-A', batch: 'LOT-A', quantity: 5,
  traceNo: 'TRACE-A', productionDate: '2436',
  scanned_at: '2026/10/18 10:00', warehouse_id: 'W1' } as MaterialRecord;
const textContent = (root: TestRenderer.ReactTestRenderer) => root.root.findAllByType(Text)
  .map(node => node.props.children).flat().join('');
const pressText = async (root: TestRenderer.ReactTestRenderer, text: string) => {
  const button = root.root.findAllByType(TouchableOpacity).find(node =>
    node.findAllByType(Text).some(label => label.props.children === text));
  if (!button) throw new Error(`Missing button: ${text}`);
  await act(async () => { button.props.onPress(); });
};
const changeFocus = async (focused: boolean) => {
  await act(async () => {
    mockFocused = focused;
    for (const entry of mockFocusEntries) {
      if (focused) entry.cleanup = entry.callback() || undefined;
      else { entry.cleanup?.(); entry.cleanup = undefined; }
    }
  });
};
const handlers = new Set<() => boolean | null | undefined>();
const pressHardwareBack = async () => {
  await act(async () => {
    const handled = Array.from(handlers).reverse().some(handler => handler());
    if (!handled) mockBack();
  });
  // A closing picker is non-interactive immediately and remains visible briefly for its exit.
  await act(async () => { jest.advanceTimersByTime(220); });
};

let root: TestRenderer.ReactTestRenderer | undefined;
const historyCard = (id = order.id) => root!.root.find(node =>
  node.type === TouchableOpacity && node.props.testID === `history-order-${id}`);
beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.clearAllMocks();
  handlers.clear();
  mockFocusEntries.clear();
  mockFocused = true;
  mockReduced = false;
  mockStackIndex = 0;
  mockListeners.clear();
  delete mockParams.orderNo;
  delete mockParams.warehouseId;
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await AsyncStorage.clear();
  jest.mocked(getQueryOrder).mockResolvedValue(order);
  jest.mocked(getQueryFilteredOrders).mockResolvedValue([order]);
  jest.mocked(getQueryMaterialsByOrder).mockResolvedValue([material]);
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
    handlers.add(handler);
    return { remove: () => handlers.delete(handler) };
  });
});
afterEach(async () => {
  if (root) await act(async () => { root?.unmount(); });
  root = undefined;
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
});

it('keeps order-query warehouse selection separate from the outbound work warehouse', async () => {
  const workWarehouse = JSON.stringify({ id: 'W1', name: '仓库 A' });
  await AsyncStorage.setItem(STORAGE_KEYS.GLOBAL_WAREHOUSE, workWarehouse);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  expect(textContent(root!)).toContain('仓库 A');

  await pressText(root!, '仓库 A');
  expect(textContent(root!)).not.toContain('全部仓库');
  await pressText(root!, '仓库 B');
  expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.ORDERS_WAREHOUSE))!).id).toBe('W2');
  expect(await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE)).toBe(workWarehouse);

  await act(async () => { root!.unmount(); });
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  expect(textContent(root!)).toContain('仓库 B');
  expect(await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE)).toBe(workWarehouse);
});

it('falls back to the default when the independently saved query warehouse was deleted', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.ORDERS_WAREHOUSE, JSON.stringify({ id: 'DELETED', name: '旧仓库' }));
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  expect(textContent(root!)).toContain('仓库 A');
  expect(textContent(root!)).not.toContain('旧仓库');
  expect(await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE)).toBeNull();
});

describe.each([
  { name: 'orders', Screen: OrdersScreen, open: '仓库 A', title: '选择仓库' },
  { name: 'inbound records', Screen: InboundRecordsScreen, open: '全部仓库', title: '选择仓库' },
  { name: 'inventory records', Screen: InventoryRecordsScreen, open: '全部账套', title: '选择账套' },
])('$name back navigation', variant => {
  it('shows loading and then real rows during the Android slide, before any animation callback', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    mockStackIndex = 1;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const summary = {
      warehouse_id: 'W1', warehouse_name: '仓库 A', created_at: '2026/10/18 10:00',
      record_count: 1, model_count: 1, total_quantity: 5, sync_status: 'pending' as const,
    };
    try {
      if (variant.Screen === OrdersScreen) {
        mockParams.orderNo = order.order_no;
        jest.mocked(getQueryOrder).mockImplementationOnce(async () => { await pending; return order; });
      } else if (variant.Screen === InboundRecordsScreen) {
        jest.mocked(getInboundDocumentSummaries).mockImplementationOnce(async () => {
          await pending;
          return Array.from({ length: 1200 }, (_, i) => ({ ...summary, inbound_no: `II-${i}`, in_date: '2026-10-18' }));
        });
      } else {
        jest.mocked(getInventoryCheckDocumentSummaries).mockImplementationOnce(async () => {
          await pending;
          return Array.from({ length: 1200 }, (_, i) => ({
            ...summary, check_no: `PD-${i}`, check_date: '2026-10-18', whole_count: 1, partial_count: 0,
          }));
        });
      }
      await act(async () => { root = TestRenderer.create(<variant.Screen />); });
      const read = variant.Screen === OrdersScreen ? getQueryOrder
        : variant.Screen === InboundRecordsScreen ? getInboundDocumentSummaries : getInventoryCheckDocumentSummaries;
      expect(read).toHaveBeenCalledTimes(1);
      expect(textContent(root!)).toContain(variant.open);
      expect(root!.root.findAllByProps({ accessibilityLabel: '返回上一页' }).length).toBeGreaterThan(0);
      const list = root!.root.findByType(FlatList);
      const loading = variant.Screen === OrdersScreen ? '正在加载当前订单'
        : variant.Screen === InboundRecordsScreen ? '正在加载入库记录' : '正在加载盘点记录';
      expect(root!.root.findAllByProps({ title: loading, loading: true }).length).toBeGreaterThan(0);
      expect(list.props).toMatchObject({
        windowSize: 1, initialNumToRender: 2, maxToRenderPerBatch: 2, updateCellsBatchingPeriod: 32,
      });
      await act(async () => { finish(); });
      expect(root!.root.findAllByProps({ title: loading })).toHaveLength(0);
      if (variant.Screen === OrdersScreen) {
        expect(textContent(root!)).toContain('MODEL-A');
      } else {
        expect(list.props.data).toHaveLength(1200);
        const headers = root!.root.findAllByType(TouchableOpacity)
          .filter(button => button.props.testID === 'history-document-header');
        expect(headers).toHaveLength(2);
        expect(textContent(root!)).toContain(variant.Screen === InboundRecordsScreen ? 'II-0' : 'PD-0');
        expect(list.props.refreshControl).toBeTruthy();
      }
      const instance = list.instance;
      await act(async () => { emitStack('transitionEnd'); });
      expect(list.props).toMatchObject({ windowSize: 2, maxToRenderPerBatch: 1 });
      expect(list.props.updateCellsBatchingPeriod).toBeUndefined();
      const rows = list.props.data;
      expect(list.instance).toBe(instance);
      await act(async () => { list.props.onScrollBeginDrag({}); });
      expect(list.props).toMatchObject({
        windowSize: 5, maxToRenderPerBatch: variant.Screen === OrdersScreen ? 5 : 4, updateCellsBatchingPeriod: 32,
        maintainVisibleContentPosition: { minIndexForVisible: 0 }, removeClippedSubviews: false,
      });
      expect(list.props.getItemLayout).toBeUndefined();
      expect(list.props.data).toBe(rows);
      expect(list.instance).toBe(instance);
      expect(read).toHaveBeenCalledTimes(1);
      expect(mockListeners.size).toBe(0);
      await changeFocus(false);
      await changeFocus(true);
      expect(root!.root.findByType(FlatList).instance).toBe(instance);
    } finally {
      Object.defineProperty(Platform, 'OS', descriptor);
    }
  });

  it('keeps the populated history list from rendering when its picker opens and closes', async () => {
    const summary = {
      warehouse_id: 'W1', warehouse_name: '仓库 A', created_at: '2026/10/18 10:00',
      record_count: 1, model_count: 1, total_quantity: 5, sync_status: 'pending' as const,
    };
    if (variant.Screen === InboundRecordsScreen) {
      jest.mocked(getInboundDocumentSummaries).mockResolvedValueOnce([
        { ...summary, inbound_no: 'II-A', in_date: '2026-10-18' },
      ]);
    } else if (variant.Screen === InventoryRecordsScreen) {
      jest.mocked(getInventoryCheckDocumentSummaries).mockResolvedValueOnce([
        { ...summary, check_no: 'PD-A', check_date: '2026-10-18', whole_count: 1, partial_count: 0 },
      ]);
    }
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    if (variant.Screen === OrdersScreen) await pressText(root!, '全部');
    const list = root!.root.findByType(FlatList);
    expect(list.props.data).toHaveLength(1);
    const render = jest.spyOn(list.instance, 'render');
    await pressText(root!, variant.open);
    expect(textContent(root!)).toContain(variant.title);
    await pressHardwareBack();
    expect(textContent(root!)).not.toContain(variant.title);
    expect(render).not.toHaveBeenCalled();
  });

  it('closes the picker on the first back and leaves the page only on the second back', async () => {
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    await pressText(root!, variant.open);
    expect(textContent(root!)).toContain(variant.title);
    await pressHardwareBack();
    expect(textContent(root!)).not.toContain(variant.title);
    expect(mockBack).not.toHaveBeenCalled();
    await pressHardwareBack();
    expect(mockBack).toHaveBeenCalledTimes(1);
  });

  it('removes its back handler while another screen is focused and restores it on return', async () => {
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    await pressText(root!, variant.open);
    expect(handlers.size).toBe(1);
    await changeFocus(false);
    expect(handlers.size).toBe(0);
    await changeFocus(true);
    expect(handlers.size).toBe(1);
    await pressHardwareBack();
    expect(textContent(root!)).not.toContain(variant.title);
    expect(mockBack).not.toHaveBeenCalled();
  });
});

it.each([
  { name: 'inbound', Screen: InboundRecordsScreen, query: getInboundDocumentSummaries },
  { name: 'inventory', Screen: InventoryRecordsScreen, query: getInventoryCheckDocumentSummaries },
])('renders the $name loading list only once while the initial query is pending', async variant => {
  let finish!: () => void;
  const pending = new Promise<never[]>(resolve => { finish = () => resolve([]); });
  jest.mocked(variant.query).mockReturnValueOnce(pending);
  const render = jest.spyOn(FlatList.prototype, 'render');
  await act(async () => { root = TestRenderer.create(<variant.Screen />); });
  const instance = root!.root.findByType(FlatList).instance;
  expect(variant.query).toHaveBeenCalledTimes(1);
  expect(render.mock.instances.filter(list => list === instance).length).toBe(1);
  await act(async () => { finish(); });
  expect(root!.root.findByType(FlatList).instance).toBe(instance);
});

describe('Android document entry lifecycle', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
  const mount = async () => { await act(async () => { root = TestRenderer.create(<OrdersScreen />); }); };
  const list = () => root!.root.findByType(FlatList);
  beforeEach(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
    mockStackIndex = 1;
  });
  afterEach(() => { Object.defineProperty(Platform, 'OS', descriptor); });

  it('keeps offscreen work cancelled when a late appearance arrives after back', async () => {
    await mount();
    const back = root!.root.findAllByProps({ accessibilityLabel: '返回上一页' })[0];
    await act(async () => {
      back.props.onPress();
      emitStack('transitionStart', true);
      emitStack('transitionEnd');
      jest.advanceTimersByTime(1000);
    });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(list().props.windowSize).toBe(1);
    await act(async () => { root!.unmount(); });
    root = undefined;
    expect(mockListeners.size).toBe(0);
  });

  it('discards callbacks while blurred and falls back if the next appearance has no event', async () => {
    await mount();
    await changeFocus(false);
    await act(async () => {
      emitStack('blur');
      emitStack('transitionEnd');
      jest.advanceTimersByTime(1000);
    });
    expect(list().props.windowSize).toBe(1);
    await changeFocus(true);
    await act(async () => {
      emitStack('focus');
      jest.advanceTimersByTime(APP_MOTION.page);
    });
    expect(list().props.windowSize).toBe(1);
    await act(async () => { jest.advanceTimersByTime(APP_MOTION.page); });
    expect(list().props).toMatchObject({ windowSize: 2, maxToRenderPerBatch: 1 });
    expect(mockListeners.size).toBe(0);
  });

  it('restores the usual window immediately if motion is disabled while entering', async () => {
    await mount();
    expect(list().props.windowSize).toBe(1);
    mockReduced = true;
    await act(async () => { root!.update(<OrdersScreen />); });
    expect(list().props.windowSize).toBe(7);
    expect(mockListeners.size).toBe(0);
  });

  it('allows an early drag to expand the same list without waiting for transitionEnd', async () => {
    await mount();
    const original = list().instance;
    await act(async () => { list().props.onScrollBeginDrag({}); });
    await act(async () => { emitStack('transitionEnd'); jest.advanceTimersByTime(1000); });
    expect(list().props).toMatchObject({ windowSize: 5, maxToRenderPerBatch: 5, updateCellsBatchingPeriod: 32 });
    expect(list().instance).toBe(original);
    expect(mockListeners.size).toBe(0);
  });

  it.each([
    { Screen: InventoryRecordsScreen, all: '全部账套', next: '账套 B', query: getInventoryCheckDocumentSummaries },
    { Screen: InboundRecordsScreen, all: '全部仓库', next: '仓库 B', query: getInboundDocumentSummaries },
  ])('discards old positions only when the selected $all result arrives', async variant => {
    const records = () => root!.root.findAllByType(FlatList).find(node => node.props.refreshControl)!;
    await act(async () => { root = TestRenderer.create(<variant.Screen />); });
    await act(async () => { emitStack('transitionEnd'); records().props.onScrollBeginDrag({}); });
    const initial = records().instance;
    let finish!: () => void;
    jest.mocked(variant.query).mockReturnValueOnce(new Promise<never[]>(resolve => { finish = () => resolve([]); }));
    await pressText(root!, variant.all);
    await pressText(root!, variant.next);
    expect(records().instance).toBe(initial);
    await act(async () => { finish(); });
    const filtered = records().instance;
    expect(filtered).not.toBe(initial);
    expect(records().props.windowSize).toBe(5);
    expect(mockListeners.size).toBe(0);
    await act(async () => { await records().props.refreshControl.props.onRefresh(); });
    expect(records().instance).toBe(filtered);
    await pressText(root!, variant.next);
    await pressText(root!, variant.all);
    expect(records().instance).not.toBe(filtered);
  });

  it('separates warehouse, current, history and committed search positions without replaying entry', async () => {
    mockParams.orderNo = order.order_no;
    await mount();
    await act(async () => { list().props.onScrollBeginDrag({}); });
    const first = list().instance;
    await pressText(root!, '仓库 A');
    await pressText(root!, '仓库 B');
    await act(async () => { jest.advanceTimersByTime(300); });
    const second = list().instance;
    expect(second).not.toBe(first);
    await pressText(root!, '当天');
    const today = list().instance;
    expect(today).not.toBe(second);
    await pressText(root!, '全部');
    const all = list().instance;
    expect(all).not.toBe(today);
    const input = root!.root.findByType(TextInput);
    await act(async () => { input.props.onChangeText('ORD'); });
    expect(list().instance).toBe(all);
    await act(async () => { await jest.advanceTimersByTimeAsync(150); });
    const searched = list().instance;
    expect(searched).not.toBe(all);
    expect(root!.root.findByType(TextInput).instance).toBe(input.instance);
    await act(async () => { historyCard().props.onPress(); });
    expect(list().instance).toBe(searched);
    await changeFocus(false);
    await changeFocus(true);
    expect(list().instance).toBe(searched);
    expect(list().props.windowSize).toBe(5);
    expect(mockListeners.size).toBe(0);
  });

  it('clears the previous warehouse immediately and resets history only once the next orders arrive', async () => {
    await mount();
    await pressText(root!, '全部');
    await act(async () => { list().props.onScrollBeginDrag({}); });
    const previous = list().instance;
    let finish!: () => void;
    jest.mocked(getQueryFilteredOrders).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve([{ ...order, id: 'other-order', warehouse_id: 'W2' }]);
    }));
    await pressText(root!, '仓库 A');
    await pressText(root!, '仓库 B');
    await act(async () => { jest.advanceTimersByTime(300); });
    expect(list().instance).toBe(previous);
    expect(list().props.data).toHaveLength(0);
    await act(async () => { finish(); });
    expect(list().instance).not.toBe(previous);
    expect(list().props.data[0].order.warehouse_id).toBe('W2');
    expect(list().props).toMatchObject({ windowSize: 5, maxToRenderPerBatch: 5 });
  });

  it.each([
    { source: 'header', dragged: false }, { source: 'hardware', dragged: false },
    { source: 'header', dragged: true }, { source: 'hardware', dragged: true },
  ])('keeps the visible order and list intact throughout $source back (dragged: $dragged)', async ({ source, dragged }) => {
    mockParams.orderNo = order.order_no;
    await mount();
    await act(async () => { emitStack('transitionEnd'); });
    if (dragged) await act(async () => { list().props.onScrollBeginDrag({}); });
    const instance = list().instance;
    const rows = list().props.data;
    const render = jest.spyOn(instance, 'render');
    if (source === 'header') {
      const back = root!.root.findAllByProps({ accessibilityLabel: '返回上一页' })[0];
      await act(async () => { back.props.onPress(); });
    } else {
      await pressHardwareBack();
    }
    await act(async () => { emitStack('transitionStart', true); emitStack('blur'); });
    await changeFocus(false);
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(list().instance).toBe(instance);
    expect(list().props.data).toBe(rows);
    expect(list().props.windowSize).toBe(dragged ? 5 : 2);
    expect(textContent(root!)).toContain('MODEL-A');
    expect(render).not.toHaveBeenCalled();
  });

  it('keeps the same loading view through warehouse and order lookup, then shows a static summary', async () => {
    let finishWarehouse!: () => void;
    let finishOrder!: () => void;
    jest.mocked(getAllWarehouses).mockImplementationOnce(() => new Promise(resolve => {
      finishWarehouse = () => resolve([]);
    }));
    mockParams.orderNo = order.order_no;
    jest.mocked(getQueryOrder).mockImplementationOnce(() => new Promise(resolve => {
      finishOrder = () => resolve(order);
    }));
    await mount();
    const loading = list().props.ListEmptyComponent;
    const render = jest.spyOn(list().instance, 'render');
    await act(async () => { finishWarehouse(); });
    expect(getQueryOrder).toHaveBeenCalledTimes(1);
    expect(list().props.ListEmptyComponent).toBe(loading);
    expect(render).not.toHaveBeenCalled();
    await act(async () => { finishOrder(); });
    expect(textContent(root!)).toContain(order.order_no);
    expect(textContent(root!)).toContain('MODEL-A');
    expect(root!.root.findAllByType(AnimatedCard)).toHaveLength(0);
  });

  it('does not flash an empty-order action while the initial warehouse is unresolved', async () => {
    let finish!: () => void;
    jest.mocked(getAllWarehouses).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve([]);
    }));
    await mount();
    expect(root!.root.findAllByProps({ title: '正在加载当前订单' }).length).toBeGreaterThan(0);
    expect(textContent(root!)).not.toContain('去扫码出库');
    const original = list().instance;
    await act(async () => { finish(); });
    expect(root!.root.findAllByProps({ title: '暂无当前订单' }).length).toBeGreaterThan(0);
    expect(list().instance).toBe(original);
  });

  it.each(['warehouse', 'order'])('ends the spinner with a clear error when the first %s query fails', async source => {
    mockParams.orderNo = order.order_no;
    if (source === 'warehouse') jest.mocked(getAllWarehouses).mockRejectedValueOnce(new Error('unavailable'));
    else jest.mocked(getQueryOrder).mockRejectedValueOnce(new Error('unavailable'));
    await mount();
    expect(root!.root.findAllByProps({ title: '当前订单加载失败' }).length).toBeGreaterThan(0);
    expect(root!.root.findAllByProps({ title: '正在加载当前订单' })).toHaveLength(0);
    expect(textContent(root!)).not.toContain('去扫码出库');
  });

  it('renders immediately with reduced motion and never hides an existing list', async () => {
    mockReduced = true;
    await mount();
    const initial = root!.root.findByType(FlatList).instance;
    expect(mockListeners.size).toBe(0);
    mockReduced = false;
    await act(async () => { root!.update(<OrdersScreen />); });
    expect(root!.root.findByType(FlatList).instance).toBe(initial);
  });
});

it('opens the exact warehouse from a recent order and keeps it after returning from detail', async () => {
  mockParams.orderNo = 'ORDER-A';
  mockParams.warehouseId = 'W2';
  const globalWarehouse = JSON.stringify({ id: 'W1', name: '仓库 A' });
  await AsyncStorage.setItem(STORAGE_KEYS.GLOBAL_WAREHOUSE, globalWarehouse);
  jest.mocked(getQueryOrder).mockImplementation(async (_orderNo, warehouseId) =>
    warehouseId === 'W2' ? { ...order, warehouse_id: 'W2', customer_name: '客户 B' } : order);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });

  expect(jest.mocked(getQueryOrder).mock.calls).toEqual([['ORDER-A', 'W2']]);
  expect(getQueryMaterialsByOrder).toHaveBeenCalledWith('ORDER-A', 'W2');
  expect(textContent(root!)).toContain('仓库 B');
  expect(textContent(root!)).toContain('客户 B');
  expect(await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE)).toBe(globalWarehouse);

  await pressText(root!, '全部');
  await changeFocus(false);
  await changeFocus(true);
  expect(getQueryOrder).toHaveBeenLastCalledWith('ORDER-A', 'W2');
  expect(root!.root.findAllByType(TextInput)).toHaveLength(1);

  mockParams.warehouseId = 'W1';
  await act(async () => { root!.update(<OrdersScreen />); });
  expect(getQueryOrder).toHaveBeenLastCalledWith('ORDER-A', 'W1');
  expect(textContent(root!)).toContain('客户 A');
  expect(root!.root.findAllByType(TextInput)).toHaveLength(0);

  await pressText(root!, '仓库 A');
  await pressText(root!, '仓库 B');
  await changeFocus(false);
  await changeFocus(true);
  expect(getQueryOrder).toHaveBeenLastCalledWith('ORDER-A', 'W2');
});

it.each(['全部', '当天'])('keeps %s, search type, search text and expansion after opening material detail and returning', async filter => {
  mockParams.orderNo = 'ORDER-A';
  jest.mocked(getQueryMaterialsByOrder).mockResolvedValue([
    material,
    { ...material, id: 'material-similar-lot', batch: 'LOT-A0', quantity: 98 },
    { ...material, id: 'material-other-model', model: 'MODEL-B', batch: 'LOT-B', quantity: 90 },
  ]);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  expect(root!.root.findAllByType(TextInput)).toHaveLength(0);
  await pressText(root!, filter);
  await pressText(root!, '批次');
  await act(async () => { root!.root.findByType(TextInput).props.onChangeText('LOT-A'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(300); });
  await act(async () => { await historyCard().props.onPress(); });
  expect(root!.root.findAllByType(MotionCollapse)).toHaveLength(0);
  expect(root!.root.findAllByProps({ testID: 'order-expanded-details' }).length).toBeGreaterThan(0);
  expect(textContent(root!)).toContain('仅显示批次 LOT-A');
  expect(textContent(root!)).toContain('合计：5 PCS扫码记录：1 条');
  expect(textContent(root!)).not.toContain('LOT-A0');
  expect(textContent(root!)).not.toContain('MODEL-B');
  await pressText(root!, 'LOT-A');
  expect(root!.root.findAllByType(Text).filter(node => node.props.children === 'MODEL-A')).toHaveLength(1);
  expect(root!.root.findAllByType(Text).filter(node => node.props.children === '2436')).toHaveLength(1);
  await pressText(root!, '追溯码：TRACE-A');
  expect(mockPush).toHaveBeenCalledWith('/detail', { id: 'material-A' });
  await changeFocus(false);
  await changeFocus(true);
  expect(root!.root.findByType(TextInput).props.value).toBe('LOT-A');
  expect(getQueryFilteredOrders).toHaveBeenLastCalledWith(expect.objectContaining({
    searchText: 'LOT-A', searchType: 'batch', timeFilter: filter === '全部' ? 'all' : 'today',
  }));
  expect(textContent(root!)).toContain('MODEL-A');
  expect(textContent(root!)).toContain('追溯码：TRACE-A');

  await act(async () => { root!.root.findByType(TextInput).props.onChangeText(''); });
  expect(textContent(root!)).toContain('LOT-A0');
  expect(textContent(root!)).toContain('MODEL-B');
  expect(textContent(root!)).toContain('合计：103 PCS扫码记录：2 条');
});

it('clears the pending batch query once without replacing the focused field or changing filters', async () => {
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  await pressText(root!, '批次');
  await act(async () => { await jest.advanceTimersByTimeAsync(300); });
  jest.mocked(getQueryFilteredOrders).mockClear();
  const input = root!.root.findByType(TextInput);
  await act(async () => { input.props.onChangeText('LOT-A'); });
  const clearButton = () => root!.root.findAllByType(TouchableOpacity)
    .find(button => button.props.accessibilityLabel === '清空搜索');
  await act(async () => { clearButton()!.props.onPress(); });
  expect(root!.root.findByType(TextInput)).toBe(input);
  expect(input.props.value).toBe('');
  expect(clearButton()).toBeUndefined();
  await act(async () => { await jest.advanceTimersByTimeAsync(219); });
  expect(getQueryFilteredOrders).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(jest.mocked(getQueryFilteredOrders).mock.calls).toEqual([[
    { searchText: '', searchType: 'batch', warehouseId: 'W1', timeFilter: 'all' },
  ]]);
});

it('copies the complete order number and customer separately without expanding on long press', async () => {
  const result: Order = { ...order, operation_type: 'sales_return' };
  jest.mocked(getQueryFilteredOrders).mockResolvedValue([result]);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  const fields = root!.root.findAllByType(TouchableOpacity).filter(button => button.props.accessibilityHint === '点击展开或收起，长按复制');
  expect(fields.map(field => field.props.accessibilityLabel)).toEqual(['订单号，ORDER-A', '客户名称，客户 A']);
  await act(async () => { await fields[0].props.onLongPress(); });
  await act(async () => { await fields[1].props.onLongPress(); });
  expect(jest.mocked(Clipboard.setStringAsync).mock.calls).toEqual([['ORDER-A'], ['客户 A']]);
  expect(mockAlert.showSuccess.mock.calls).toEqual([['订单号已复制'], ['客户名称已复制']]);
  expect(root!.root.findAllByProps({ testID: 'order-expanded-details' })).toHaveLength(0);

  await act(async () => { await fields[0].props.onPress(); });
  expect(root!.root.findAllByProps({ testID: 'order-expanded-details' }).length).toBeGreaterThan(0);
  expect(getQueryMaterialsByOrder).toHaveBeenCalledWith(result.order_no, result.warehouse_id);
  expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(2);
});

it.each([true, false])('ignores a late clipboard result (%s) after revisiting orders', async result => {
  let finish!: (value: boolean) => void;
  jest.mocked(Clipboard.setStringAsync).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  const field = root!.root.findAllByType(TouchableOpacity)
    .find(button => button.props.accessibilityLabel === '订单号，ORDER-A')!;
  const pending = field.props.onLongPress();
  expect(Clipboard.setStringAsync).toHaveBeenCalledWith('ORDER-A');
  await changeFocus(false);
  await changeFocus(true);
  await act(async () => { finish(result); await pending; });
  expect(mockAlert.showSuccess).not.toHaveBeenCalled();
  expect(mockAlert.showError).not.toHaveBeenCalled();
});

it('searches by trace and opens a matched split label even if the current scan trace has changed', async () => {
  const traceOrder: Order = { ...order, traceMatches: [
    { materialId: material.id, traceNo: 'TRACE-ORIGINAL', model: material.model, batch: material.batch },
  ] };
  jest.mocked(getQueryFilteredOrders).mockImplementation(async query => query.searchType === 'trace' ? [traceOrder] : [order]);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  await pressText(root!, '追溯码');
  const input = root!.root.findByType(TextInput);
  expect(input.props.placeholder).toBe('搜索追溯码...');
  await act(async () => { input.props.onChangeText('trace-original'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(300); });
  expect(getQueryFilteredOrders).toHaveBeenLastCalledWith({
    searchType: 'trace', searchText: 'trace-original', warehouseId: 'W1', timeFilter: 'all',
  });

  await act(async () => { await historyCard().props.onPress(); });
  expect(textContent(root!)).toContain('匹配的追溯码');
  expect(textContent(root!)).toContain('MODEL-A · 批次 LOT-A');
  await pressText(root!, '追溯码：TRACE-ORIGINAL');
  expect(mockPush).toHaveBeenCalledWith('/detail', { id: material.id });
});

it.each([undefined, '  ', '-', ' TRACE-NEW '])('keeps the five material lines and displays trace %j without falling back to another identity', async traceNo => {
  jest.mocked(getQueryMaterialsByOrder).mockResolvedValue([{
    ...material, traceNo, sourceNo: 'BOX-DO-NOT-USE', inventory_code: 'CODE-A', version: 'V1', package: 'LQFP64',
  }]);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  await act(async () => { await historyCard().props.onPress(); });
  const labels = root!.root.findAllByType(Text).map(node => [node.props.children].flat().join(''));
  const modelLine = labels.indexOf('型号：');
  expect(labels.slice(modelLine, modelLine + 11)).toEqual([
    '型号：', 'MODEL-A', '编码：', 'CODE-A', '版本号：', 'V1', '封装：', 'LQFP64', '合计：', '5 PCS', '扫码记录：1 条',
  ]);
  await pressText(root!, 'LOT-A');
  const expectedTrace = traceNo?.trim() || '-';
  expect(textContent(root!)).toContain(`追溯码：${expectedTrace}`);
  expect(textContent(root!)).not.toContain('BOX-DO-NOT-USE');
  expect(root!.root.findAllByType(TouchableOpacity).some(node =>
    node.props.accessibilityLabel === `查看扫码记录，追溯码：${expectedTrace}`)).toBe(true);
  await pressText(root!, `追溯码：${expectedTrace}`);
  expect(mockPush).toHaveBeenCalledWith('/detail', { id: 'material-A' });
});

it('retries an order read on the next click after failure, without a timer or animation', async () => {
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  jest.mocked(getQueryMaterialsByOrder).mockClear().mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce([material]);
  await act(async () => { await historyCard().props.onPress(); });
  expect(mockAlert.showError).toHaveBeenCalledWith('订单明细加载失败，请点击单据重试');
  expect(root!.root.findAllByProps({ testID: 'order-expanded-details' })).toHaveLength(0);
  await act(async () => { await historyCard().props.onPress(); });
  expect(getQueryMaterialsByOrder).toHaveBeenCalledTimes(2);
  expect(textContent(root!)).toContain('MODEL-A');
  expect(root!.root.findAllByType(MotionCollapse)).toHaveLength(0);
  expect(historyCard().props.feedback).toBe('none');
});

it('preserves both Android order summaries after repeated expand and collapse', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  const orders = [order, { ...order, id: 'order-B', order_no: 'ORDER-B', customer_name: '客户 B' }];
  try {
    jest.mocked(getQueryFilteredOrders).mockResolvedValue(orders);
    await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
    await pressText(root!, '全部');
    const collapsed = StyleSheet.flatten(historyCard().props.style);
    expect(collapsed.borderRadius).toBeGreaterThan(0);
    expect(collapsed).toMatchObject({ overflow: 'visible', elevation: 0 });
    for (const current of [...orders, ...orders]) {
      await act(async () => { await historyCard(current.id).props.onPress(); });
      expect(StyleSheet.flatten(historyCard(current.id).props.style)).toMatchObject({
        borderBottomLeftRadius: 0, borderBottomRightRadius: 0, overflow: 'visible',
      });
      expect(textContent(root!)).toContain('MODEL-A');
      const list = root!.root.findByType(FlatList);
      const tail = list.props.data.find((item: { last?: boolean }) => item.last);
      expect(tail).toBeDefined();
      const tailStyle = StyleSheet.flatten(list.props.renderItem({ item: tail }).props.style);
      expect(tailStyle.borderBottomLeftRadius).toBe(collapsed.borderRadius);
      expect(tailStyle.borderBottomRightRadius).toBe(collapsed.borderRadius);
      expect(tailStyle.overflow).not.toBe('hidden');
      await act(async () => { await historyCard(current.id).props.onPress(); });
      expect(textContent(root!)).not.toContain('MODEL-A');
      for (const item of orders) {
        const header = historyCard(item.id);
        expect(StyleSheet.flatten(header.props.style)).toEqual(collapsed);
        const labels = header.findAllByType(Text).map(node => node.props.children);
        expect(labels).toEqual(expect.arrayContaining([item.order_no, item.customer_name, formatDate(item.created_at)]));
        expect(header.findAllByType(TouchableOpacity).filter(node => node.props.onLongPress)).toHaveLength(2);
      }
    }
  } finally {
    Object.defineProperty(Platform, 'OS', descriptor);
  }
});

it('queries only the chosen history scope and mounts only nearby scan rows in a large batch', async () => {
  const materials = Array.from({ length: 200 }, (_, index) => ({
    ...material, id: `material-${index}`, traceNo: `TEST-TRACE-${index}`,
  }));
  jest.mocked(getQueryMaterialsByOrder).mockResolvedValue(materials);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  expect(getQueryFilteredOrders).not.toHaveBeenCalled();
  await pressText(root!, '当天');
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(jest.mocked(getQueryFilteredOrders).mock.calls).toEqual([[
    { searchText: '', searchType: 'order', warehouseId: 'W1', timeFilter: 'today' },
  ]]);
  const list = root!.root.findByType(FlatList);
  expect(list.props.data).toEqual([expect.objectContaining({ kind: 'order', order })]);

  await act(async () => { await historyCard().props.onPress(); });
  await pressText(root!, 'LOT-A');
  expect(list.props.data).toHaveLength(203);
  expect(new Set(list.props.data.map(list.props.keyExtractor)).size).toBe(203);
  expect(textContent(root!)).toContain('TEST-TRACE-0');
  expect(textContent(root!)).not.toContain('TEST-TRACE-199');
});

it('shows loading on the first history query and mounts only nearby collapsed orders', async () => {
  let finishHistory!: (orders: Order[]) => void;
  const orders = Array.from({ length: 1200 }, (_, index) => ({
    ...order, id: `history-${index}`, order_no: `HISTORY-${index}`,
  }));
  jest.mocked(getQueryFilteredOrders).mockImplementationOnce(() =>
    new Promise(resolve => { finishHistory = resolve; }));
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  const list = root!.root.findByType(FlatList);
  expect(list.props.ListEmptyComponent.props.title).toBe('正在加载订单');
  await act(async () => { finishHistory(orders); });

  expect(list.props.data).toHaveLength(1200);
  expect(textContent(root!)).toContain('HISTORY-0');
  expect(textContent(root!)).not.toContain('HISTORY-1199');
  expect(getQueryMaterialsByOrder).not.toHaveBeenCalled();
});

it('refreshes an expanded order hidden by search without fetching unfiltered history', async () => {
  jest.mocked(getQueryFilteredOrders).mockImplementation(async ({ searchText }) => searchText ? [] : [order]);
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  await act(async () => { await historyCard().props.onPress(); });
  await pressText(root!, 'LOT-A');
  expect(textContent(root!)).toContain('TRACE-A');

  const input = root!.root.findByType(TextInput);
  await act(async () => { input.props.onChangeText('NO-MATCH'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(root!.root.findByType(FlatList).props.data).toHaveLength(0);

  jest.mocked(getQueryFilteredOrders).mockClear();
  jest.mocked(getQueryMaterialsByOrder).mockClear()
    .mockResolvedValue([{ ...material, traceNo: 'TRACE-FRESH' }]);
  await changeFocus(false);
  await changeFocus(true);
  expect(jest.mocked(getQueryFilteredOrders).mock.calls).toEqual([[
    { searchText: 'NO-MATCH', searchType: 'order', warehouseId: 'W1', timeFilter: 'all' },
  ]]);
  expect(jest.mocked(getQueryMaterialsByOrder).mock.calls).toEqual([['ORDER-A', 'W1']]);

  await act(async () => { input.props.onChangeText(''); });
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(textContent(root!)).toContain('TRACE-FRESH');
  expect(textContent(root!)).not.toContain('TRACE-A');
});

it('keeps the selected history scope when an earlier filter response arrives late', async () => {
  let finishToday!: (orders: Order[]) => void;
  const allOrder = { ...order, id: 'all-filter-order', order_no: 'ORDER-ALL' };
  jest.mocked(getQueryFilteredOrders).mockImplementation(({ timeFilter }) => timeFilter === 'today'
    ? new Promise(resolve => { finishToday = resolve; })
    : Promise.resolve([allOrder]));
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '当天');
  await pressText(root!, '全部');
  await act(async () => { finishToday([order]); });
  expect(root!.root.findByType(FlatList).props.data).toEqual([expect.objectContaining({ order: allOrder })]);
});

it('applies a different target order while mounted but does not reset the view for the same target', async () => {
  mockParams.orderNo = 'ORDER-A';
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '全部');
  await act(async () => { root!.update(<OrdersScreen />); });
  expect(root!.root.findAllByType(TextInput)).toHaveLength(1);
  let finishExpanded!: (materials: MaterialRecord[]) => void;
  jest.mocked(getQueryMaterialsByOrder).mockImplementationOnce(() =>
    new Promise(resolve => { finishExpanded = resolve; }));
  await act(async () => { void historyCard().props.onPress(); });
  mockParams.orderNo = 'ORDER-B';
  await act(async () => { root!.update(<OrdersScreen />); });
  expect(root!.root.findAllByType(TextInput)).toHaveLength(0);
  expect(getQueryOrder).toHaveBeenLastCalledWith('ORDER-B', 'W1');
  await act(async () => { finishExpanded([material]); });
  await pressText(root!, '全部');
  expect(root!.root.findByType(FlatList).props.data).toEqual([
    expect.objectContaining({ kind: 'order', expanded: false, order }),
  ]);
});


it.each(['当前', '当天', '全部'])('exports the selected warehouse history independently of the %s view and search', async view => {
  jest.mocked(exportOutboundHistoryToComputer).mockResolvedValue({ fileName: '仓库B.xlsx', recordCount: 8 });
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '仓库 A');
  await pressText(root!, '仓库 B');
  await pressText(root!, view);
  if (view !== '当前') {
    await pressText(root!, '批次');
    await act(async () => { root!.root.findByType(TextInput).props.onChangeText('FILTER-ONLY'); });
    await act(async () => { await jest.advanceTimersByTimeAsync(300); });
  }
  await pressText(root!, '导出历史');
  expect(mockAlert.showConfirm).toHaveBeenLastCalledWith('导出历史', expect.stringContaining('仓库 B'), expect.any(Function), false, '导出到电脑');
  expect(mockAlert.showConfirm.mock.calls.at(-1)?.[1]).toContain('不受当前搜索和日期筛选影响');
  expect(exportOutboundHistoryToComputer).not.toHaveBeenCalled();
  await act(async () => { await mockAlert.showConfirm.mock.calls.at(-1)![2](); });
  expect(exportOutboundHistoryToComputer).toHaveBeenCalledTimes(1);
  expect(exportOutboundHistoryToComputer).toHaveBeenCalledWith({ id: 'W2', name: '仓库 B' });
  expect(mockAlert.showSuccess).toHaveBeenCalledWith(expect.stringContaining('仓库B.xlsx'));
});

it('keeps the confirmed warehouse snapshot and blocks repeated confirmation while exporting', async () => {
  let finish!: (result: { fileName: string; recordCount: number }) => void;
  jest.mocked(exportOutboundHistoryToComputer).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '导出历史');
  const confirm = mockAlert.showConfirm.mock.calls.at(-1)![2];
  await pressText(root!, '仓库 A');
  await pressText(root!, '仓库 B');
  await act(async () => { void confirm(); void confirm(); });
  expect(exportOutboundHistoryToComputer).toHaveBeenCalledTimes(1);
  expect(exportOutboundHistoryToComputer).toHaveBeenCalledWith({ id: 'W1', name: '仓库 A' });
  expect(textContent(root!)).toContain('导出中');
  await act(async () => { finish({ fileName: 'A.xlsx', recordCount: 2 }); });
  expect(textContent(root!)).toContain('导出历史');
  expect(mockAlert.showSuccess).toHaveBeenCalledWith(expect.stringContaining('仓库 A'));
});

it('ignores confirmation from a previous page visit', async () => {
  await act(async () => { root = TestRenderer.create(<OrdersScreen />); });
  await pressText(root!, '导出历史');
  const confirm = mockAlert.showConfirm.mock.calls.at(-1)![2];
  await changeFocus(false);
  await changeFocus(true);
  await act(async () => { await confirm(); });
  expect(exportOutboundHistoryToComputer).not.toHaveBeenCalled();
});
