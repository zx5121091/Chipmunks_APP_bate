import TestRenderer, { act, type ReactTestRendererJSON } from 'react-test-renderer';
import { ScrollView } from 'react-native';
import StockQueryScreen from '../index';
import { detectRule, getActiveRules, getAllWarehouses, getInventoryCodeByModel, initDatabase, type QRCodeRule } from '@/utils/database';
import { isQRCode, shouldWaitForQRCodeContinuation } from '@/utils/qrcodeParser';
import { fetchCurrentStockByInventoryCode, type CurrentStockQueryResult } from '@/utils/erpCurrentStock';
import { clearStockQuerySession } from '@/utils/stockQuerySession';
import { feedbackAccountSwitched } from '@/utils/feedback';

const mockRouter = { back: jest.fn() };
const mockToast = jest.fn();
jest.mock('@/utils/toast', () => ({ useToast: () => ({ showToast: mockToast, ToastContainer: () => null }) }));
let mockFocusCallback: () => (() => void) | void;
let mockFocusCleanup: (() => void) | void;
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => (() => void) | void) => require('react').useEffect(() => {
  mockFocusCallback = callback;
  mockFocusCleanup = callback();
  return () => { mockFocusCleanup?.(); };
}, [callback]) }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('@/hooks/useTheme', () => { const theme = {}; return { useTheme: () => ({ theme, isDark: false }) }; });
jest.mock('../styles', () => ({ createStyles: () => ({}) }));
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
jest.mock('@/components/AppPressable', () => ({ AppPressable: 'AccountButton' }));
jest.mock('@/components/WarehouseScanInput', () => ({ WarehouseScanInput: 'ScanInput' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/UiRedesign', () => ({ UiPageHeader: 'Header', UiWorkflowSummary: 'Summary' }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/qrcodeParser', () => ({ isQRCode: jest.fn(() => true), shouldWaitForQRCodeContinuation: jest.fn(() => false) }));
jest.mock('@/utils/feedback', () => ({ feedbackAccountSwitched: jest.fn(), feedbackError: jest.fn(), feedbackNotBound: jest.fn(), feedbackQueryFailed: jest.fn(), feedbackQuerySuccess: jest.fn() }));
jest.mock('@/utils/database', () => ({
  requireActiveInternalLabel: jest.fn(),
  initDatabase: jest.fn(async () => undefined), getActiveRules: jest.fn(async () => []),
  getAllWarehouses: jest.fn(async () => []),
  detectRule: jest.fn(async () => ({ id: 'R' })),
  parseWithRule: (code: string) => ({ standardFields: { model: code, version: '' } }),
  getInventoryCodeByModel: jest.fn(async () => 'INV'),
}));
jest.mock('@/utils/erpCurrentStock', () => ({ fetchCurrentStockByInventoryCode: jest.fn(async () => ({ inventoryCode: 'INV', rows: [] })) }));
let root: TestRenderer.ReactTestRenderer;
const input = () => root.root.findByType('ScanInput' as never);
const realParser = jest.requireActual<typeof import('@/utils/qrcodeParser')>('@/utils/qrcodeParser');
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};
const remountWithRuleLoader = async (loadRules: () => Promise<QRCodeRule[]>) => {
  await act(async () => { root.unmount(); });
  jest.mocked(initDatabase).mockClear();
  jest.mocked(getActiveRules).mockClear().mockImplementation(loadRules);
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
};
const reenterStockQuery = async () => {
  await act(async () => { root.unmount(); });
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
};
const selectAccount = async (label: string) => {
  const button = root.root.findAllByType('AccountButton' as never)
    .find(node => node.props.accessibilityLabel === label);
  expect(button).toBeDefined();
  await act(async () => { button!.props.onPress(); });
};
const scan = async (code: string) => {
  await act(async () => {
    input().props.onChangeText(code);
    input().props.onSubmitEditing({ nativeEvent: { text: code } });
  });
};
const visibleText = (node: ReactTestRendererJSON | string | null): string => {
  if (typeof node === 'string') return node;
  if (node?.type === 'Empty') return node.props.title;
  return node?.children?.map(visibleText).join(' ') ?? '';
};
const visibleScreen = () => {
  const rendered = root.toJSON();
  return Array.isArray(rendered) ? rendered.map(visibleText).join(' ') : visibleText(rendered);
};
const stockResult = (
  inventoryCode: string,
  accountKey: CurrentStockQueryResult['accountKey'] = 'shanghai-chipmunk',
): CurrentStockQueryResult => ({
  accountKey,
  accountName: accountKey,
  inventoryCode,
  rows: [{
    availableQuantity: 3,
    inventoryCode,
    inventoryName: inventoryCode,
    quantity: 3,
    raw: {},
    specification: `${inventoryCode}规格`,
    warehouseCode: 'W01',
    warehouseName: '测试仓库',
  }],
});
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.clearAllMocks();
  clearStockQuerySession();
  jest.mocked(fetchCurrentStockByInventoryCode).mockReset().mockResolvedValue({
    accountKey: 'shanghai-chipmunk', accountName: '上海花栗鼠', inventoryCode: 'INV', rows: [],
  });
  jest.mocked(initDatabase).mockResolvedValue(undefined);
  jest.mocked(getActiveRules).mockResolvedValue([]);
  jest.mocked(getAllWarehouses).mockReset().mockResolvedValue([]);
  jest.mocked(getInventoryCodeByModel).mockReset().mockResolvedValue('INV');
  jest.mocked(isQRCode).mockReturnValue(true);
  jest.mocked(shouldWaitForQRCodeContinuation).mockReturnValue(false);
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  jest.useRealTimers();
});
it.each([['不匹配', true], ['', false]] as const)('announces a different account only on a definite mismatch (%s)', async (specification, mismatch) => {
  const { feedbackError, feedbackQueryFailed, feedbackQuerySuccess } = require('@/utils/feedback');
  require('@/utils/database').requireActiveInternalLabel.mockResolvedValueOnce({
    accountKey: 'wuxi-duneng', inventoryCode: 'INV', inventoryName: '物料', specification,
  });
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce(stockResult('INV'));
  await scan('HLS~#~INV~#~10~#~A6Z9H8J4K3R2~#~1');
  expect(feedbackQuerySuccess).not.toHaveBeenCalled();
  if (mismatch) {
    expect(feedbackError).toHaveBeenCalledWith('wrongAccount');
    expect(feedbackQueryFailed).not.toHaveBeenCalled();
  } else {
    expect(feedbackQueryFailed).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
  }
});

it('confirms only an actual account change and preserves current input on reselect', async () => {
  await act(async () => { input().props.onChangeText('SAMPLE'); });
  await selectAccount('上海花栗鼠');
  expect(input().props.value).toBe('SAMPLE');
  expect(mockToast).not.toHaveBeenCalled();
  expect(feedbackAccountSwitched).not.toHaveBeenCalled();
  await selectAccount('无锡笃能');
  expect(input().props.value).toBe('');
  expect(mockToast).toHaveBeenCalledWith('已切换到 无锡笃能', 'success');
  await selectAccount('无锡笃能');
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(feedbackAccountSwitched).toHaveBeenCalledTimes(1);
  expect(feedbackAccountSwitched).toHaveBeenCalledWith('无锡笃能');
  await selectAccount('上海花栗鼠');
  expect(feedbackAccountSwitched).toHaveBeenCalledTimes(2);
  expect(feedbackAccountSwitched).toHaveBeenLastCalledWith('上海花栗鼠');
});

it('queries a complete inventory code without a QR rule or local binding in the chosen account', async () => {
  const code = 'IC.00000742.00';
  jest.mocked(isQRCode).mockImplementation(realParser.isQRCode);
  expect(realParser.isQRCode(code)).toBe(false);
  await selectAccount('无锡笃能');
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce(stockResult(code, 'wuxi-duneng'));
  await scan(code);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(expect.objectContaining({ key: 'wuxi-duneng' }), code);
  expect(visibleScreen()).toContain(`${code}规格`);
  expect(detectRule).not.toHaveBeenCalled();
  expect(getInventoryCodeByModel).not.toHaveBeenCalled();
});

it.each(['ic.00000742.00\r\n', 'RES.01470052.00', 'IC.M0000255.00', 'RES.123A5678.01', 'RES.1234567.00'])(
  'recognizes the entire dotted stock code %j even with a dot separator rule',
  async raw => {
    await remountWithRuleLoader(async () => [{ id: 'DOT', separator: '.' }] as QRCodeRule[]);
    await scan(raw);
    expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(expect.anything(), raw.trim().toUpperCase());
    expect(detectRule).not.toHaveBeenCalled();
  }
);

it('accepts a code with no Enter after the quiet period even while an earlier package is waiting for rules', async () => {
  const pending = deferred<QRCodeRule[]>();
  await remountWithRuleLoader(() => pending.promise);
  const code = 'IC.00000742.00';
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce(stockResult(code));
  await scan('OLD/10/WAIT');
  await act(async () => { input().props.onChangeText(code); });
  await act(async () => { await jest.advanceTimersByTimeAsync(499); });
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(expect.anything(), code);
  await act(async () => { pending.resolve([]); input().props.onSubmitEditing({ nativeEvent: { text: code } }); });
  expect(detectRule).not.toHaveBeenCalled();
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  expect(visibleScreen()).toContain(`${code}规格`);
});

it('keeps a complete package on the rule path when its first field is a stock code', async () => {
  const code = 'IC.00000742.00';
  const raw = `${code}/10/LOT`;
  await act(async () => { input().props.onChangeText(code); await jest.advanceTimersByTimeAsync(300); });
  await scan(raw);
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  expect(detectRule).toHaveBeenCalledWith(raw, []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(expect.anything(), 'INV');
});

it('preserves the scanner and its viewport while querying stock and showing the result', async () => {
  const pending = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode).mockReturnValueOnce(pending.promise);
  const scanner = input();
  const code = 'IC.00000742.00';
  await scan(code);
  expect(input().props.processing).toBe(true);
  expect(root.root.findAllByType(ScrollView)).toHaveLength(0);
  expect(input()).toBe(scanner);
  await act(async () => { pending.resolve(stockResult(code)); });
  expect(visibleScreen()).toContain(`${code}规格`);
  expect(input()).toBe(scanner);
});

it('ignores ordinary barcodes, incomplete codes and models without interrupting a direct stock query', async () => {
  jest.mocked(isQRCode).mockImplementation(realParser.isQRCode);
  const pending = deferred<CurrentStockQueryResult>();
  const code = 'IC.00000742.00';
  jest.mocked(fetchCurrentStockByInventoryCode).mockReturnValueOnce(pending.promise);
  await scan(code);
  for (const other of ['81121310001', '100042', 'IC.00000742.0', 'IC.00000742.00X', 'MODEL.ABCDEFGH.01', 'ABC-123']) {
    await scan(other);
  }
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  expect(input().props.processing).toBe(true);
  await act(async () => { pending.resolve(stockResult(code)); });
  expect(visibleScreen()).toContain(`${code}规格`);
});

it('waits for the shared quiet period when Enter is absent', async () => {
  await act(async () => { input().props.onChangeText('MODEL/10/FAST'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(499); });
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(detectRule).toHaveBeenCalledWith('MODEL/10/FAST', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});
it('accepts the full native Enter text and does not consume its trailing change twice', async () => {
  jest.mocked(shouldWaitForQRCodeContinuation).mockImplementation(text => text === 'MODEL/10');
  await act(async () => { input().props.onChangeText('MODEL/10'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(detectRule).not.toHaveBeenCalled();
  await act(async () => { input().props.onSubmitEditing({ nativeEvent: { text: 'MODEL/10/FULL' } }); });
  await act(async () => { await jest.advanceTimersByTimeAsync(10); input().props.onChangeText('MODEL/10/FULL'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(detectRule).toHaveBeenCalledWith('MODEL/10/FULL', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  await act(async () => { input().props.onSubmitEditing({ nativeEvent: { text: 'MODEL/10/FULL' } }); await jest.advanceTimersByTimeAsync(500); });
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});
it('does not let a late Enter cancel the next pending scan', async () => {
  await act(async () => { input().props.onChangeText('FIRST/10/X'); input().props.onSubmitEditing({ nativeEvent: { text: 'FIRST/10/X' } }); });
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  await act(async () => { input().props.onChangeText('SECOND/10/Y'); input().props.onSubmitEditing({ nativeEvent: { text: 'FIRST/10/X' } }); });
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  expect(detectRule).toHaveBeenLastCalledWith('SECOND/10/Y', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});
it('cancels an incomplete-label continuation when leaving and re-entering', async () => {
  jest.mocked(shouldWaitForQRCodeContinuation).mockReturnValue(true);
  await act(async () => { input().props.onChangeText('OLD/10'); await jest.advanceTimersByTimeAsync(150); });
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); await jest.advanceTimersByTimeAsync(500); });
  expect(detectRule).not.toHaveBeenCalled();
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
});

it('does not replace a shared model prefix with the previous label native Enter', async () => {
  await act(async () => { input().props.onChangeText('MODEL/10/OLD'); input().props.onSubmitEditing({ nativeEvent: { text: 'MODEL/10/OLD' } }); });
  await act(async () => { input().props.onChangeText('MODEL/10/'); input().props.onSubmitEditing({ nativeEvent: { text: 'MODEL/10/OLD' } }); });
  expect(input().props.value).toBe('MODEL/10/');
  await act(async () => { input().props.onChangeText('MODEL/10/NEW'); await jest.advanceTimersByTimeAsync(500); });
  expect(detectRule).toHaveBeenLastCalledWith('MODEL/10/NEW', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});

it('prepares local scan rules on focus without requesting stock', () => {
  expect(initDatabase).toHaveBeenCalledTimes(1);
  expect(getActiveRules).toHaveBeenCalledTimes(1);
  expect(detectRule).not.toHaveBeenCalled();
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
});

it('shares unfinished focus preparation with the first scan', async () => {
  const rules = deferred<QRCodeRule[]>();
  await remountWithRuleLoader(() => rules.promise);
  await act(async () => {
    input().props.onChangeText('FIRST/10/READY');
    input().props.onSubmitEditing({ nativeEvent: { text: 'FIRST/10/READY' } });
  });
  expect(initDatabase).toHaveBeenCalledTimes(1);
  expect(getActiveRules).toHaveBeenCalledTimes(1);
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  await act(async () => { rules.resolve([]); });
  expect(detectRule).toHaveBeenCalledWith('FIRST/10/READY', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});

it('discards an earlier focus preparation and scan without clearing the new preparation', async () => {
  const oldRules = deferred<QRCodeRule[]>();
  const newRules = deferred<QRCodeRule[]>();
  const freshRules = [{ id: 'FRESH' }] as QRCodeRule[];
  let loadCount = 0;
  await remountWithRuleLoader(() => ++loadCount === 1 ? oldRules.promise : newRules.promise);
  await act(async () => {
    input().props.onChangeText('OLD/10/SCAN');
    input().props.onSubmitEditing({ nativeEvent: { text: 'OLD/10/SCAN' } });
  });
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  await act(async () => { oldRules.resolve([{ id: 'OLD' }] as QRCodeRule[]); });
  expect(detectRule).not.toHaveBeenCalled();
  await act(async () => {
    input().props.onChangeText('NEW/10/SCAN');
    input().props.onSubmitEditing({ nativeEvent: { text: 'NEW/10/SCAN' } });
  });
  expect(getActiveRules).toHaveBeenCalledTimes(2);
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  await act(async () => { newRules.resolve(freshRules); });
  expect(detectRule).toHaveBeenCalledTimes(1);
  expect(detectRule).toHaveBeenCalledWith('NEW/10/SCAN', freshRules);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});

it('retries a failed focus preparation when the user scans', async () => {
  let loadCount = 0;
  await remountWithRuleLoader(async () => {
    if (++loadCount === 1) throw new Error('temporary local read failure');
    return [];
  });
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  await act(async () => {
    input().props.onChangeText('RETRY/10/SCAN');
    input().props.onSubmitEditing({ nativeEvent: { text: 'RETRY/10/SCAN' } });
  });
  expect(initDatabase).toHaveBeenCalledTimes(2);
  expect(getActiveRules).toHaveBeenCalledTimes(2);
  expect(detectRule).toHaveBeenCalledWith('RETRY/10/SCAN', []);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});

it('restores the last selected account and its result after leaving, with independent snapshots for both accounts', async () => {
  const firstResponse = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockImplementationOnce(() => firstResponse.promise)
    .mockResolvedValueOnce(stockResult('WUXI-RESULT', 'wuxi-duneng'));
  jest.setSystemTime(new Date(2026, 10, 22, 13, 21, 40));
  await scan('SHANGHAI/10/SCAN');
  expect(visibleScreen()).not.toContain('查询完成于');
  jest.setSystemTime(new Date(2026, 10, 22, 13, 21, 45));
  await act(async () => { firstResponse.resolve(stockResult('SHANGHAI-RESULT')); });
  expect(visibleScreen()).toContain('SHANGHAI-RESULT规格');
  expect(visibleScreen()).toContain('查询完成于 2026-11-22 13:21:45');
  expect(visibleScreen()).toContain('查询时可能有约 30 秒缓存延迟');

  await selectAccount('无锡笃能');
  expect(visibleScreen()).not.toContain('SHANGHAI-RESULT规格');
  expect(visibleScreen()).not.toContain('查询完成于');
  jest.setSystemTime(new Date(2026, 10, 22, 13, 22, 12));
  await scan('WUXI/10/SCAN');
  expect(visibleScreen()).toContain('WUXI-RESULT规格');
  expect(visibleScreen()).toContain('查询完成于 2026-11-22 13:22:12');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenNthCalledWith(1, expect.objectContaining({ key: 'shanghai-chipmunk' }), 'INV');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenNthCalledWith(2, expect.objectContaining({ key: 'wuxi-duneng' }), 'INV');

  jest.setSystemTime(new Date(2026, 10, 22, 14, 5, 0));
  await reenterStockQuery();
  expect(visibleScreen()).toContain('WUXI-RESULT规格');
  expect(visibleScreen()).toContain('查询完成于 2026-11-22 13:22:12');
  expect(visibleScreen()).not.toContain('SHANGHAI-RESULT规格');
  await selectAccount('上海花栗鼠');
  expect(visibleScreen()).toContain('SHANGHAI-RESULT规格');
  expect(visibleScreen()).toContain('查询完成于 2026-11-22 13:21:45');
  expect(visibleScreen()).not.toContain('WUXI-RESULT规格');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});

it('shows every positive warehouse in the current account without loading the global warehouse picker', async () => {
  jest.mocked(getAllWarehouses).mockResolvedValue([
    { id: 'OTHER-ACCOUNT', name: '无锡笃能的无锡仓库' },
  ]);
  const result = stockResult('RES.01470052.00');
  const baseRow = result.rows[0];
  jest.mocked(getInventoryCodeByModel).mockResolvedValueOnce('RES.01470052.00');
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce({
    ...result,
    rows: [
      { ...baseRow, warehouseCode: '001', warehouseName: '无锡总仓', quantity: 21 },
      { ...baseRow, warehouseCode: '101', warehouseName: '翰哲仓', quantity: 32 },
      { ...baseRow, warehouseCode: '002', warehouseName: '零库存仓', quantity: 0 },
      { ...baseRow, warehouseCode: '003', warehouseName: '负库存仓', quantity: -1 },
      { ...baseRow, warehouseCode: '004', warehouseName: '未知数量仓', quantity: null },
    ],
  });
  await scan('CURRENT/10/SCAN');
  const screen = visibleScreen();
  expect(screen).toContain('无锡总仓');
  expect(screen).toContain('翰哲仓');
  expect(screen).toContain('001');
  expect(screen).toContain('101');
  expect(screen).toMatch(/现存量合计\s+53/);
  expect(screen).toMatch(/2\s+仓库/);
  expect(screen).not.toContain('零库存仓');
  expect(screen).not.toContain('负库存仓');
  expect(screen).not.toContain('未知数量仓');
  expect(screen).not.toContain('查询范围');
  expect(screen).not.toContain('无锡笃能的无锡仓库');
  expect(root.root.findAllByProps({ accessibilityLabel: '选择查询仓库' })).toHaveLength(0);
  expect(getAllWarehouses).not.toHaveBeenCalled();
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(expect.objectContaining({ key: 'shanghai-chipmunk' }), 'RES.01470052.00');
  await reenterStockQuery();
  expect(visibleScreen()).toMatch(/现存量合计\s+53/);
  expect(visibleScreen()).toContain('翰哲仓');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});

it('applies current-account positive-stock display to the other account too', async () => {
  await selectAccount('无锡笃能');
  const result = stockResult('WUXI-STOCK', 'wuxi-duneng');
  const baseRow = result.rows[0];
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce({ ...result, rows: [
    { ...baseRow, warehouseCode: '001', warehouseName: '无锡仓库', quantity: 5 },
    { ...baseRow, warehouseCode: '002', warehouseName: '苏州仓', quantity: 7 },
    { ...baseRow, warehouseCode: '003', warehouseName: '无库存仓', quantity: 0 },
  ] });
  await scan('OTHER/10/SCAN');
  expect(visibleScreen()).toMatch(/现存量合计\s+12/);
  expect(visibleScreen()).toContain('无锡仓库');
  expect(visibleScreen()).toContain('苏州仓');
  expect(visibleScreen()).not.toContain('无库存仓');
  await selectAccount('上海花栗鼠');
  expect(visibleScreen()).not.toContain('无锡仓库');
  expect(visibleScreen()).not.toContain('苏州仓');
  expect(visibleScreen()).toContain('等待查询');
  await reenterStockQuery();
  await selectAccount('无锡笃能');
  expect(visibleScreen()).toContain('无锡仓库');
  expect(visibleScreen()).toContain('苏州仓');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
});

it.each(['MISMATCH/10/SCAN', 'IC.00000742.00'])('rejects mismatched ERP account results without polluting either account snapshot (%s)', async raw => {
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockResolvedValueOnce(stockResult('SAVED-SHANGHAI'))
    .mockResolvedValueOnce(stockResult('WRONG-ACCOUNT', 'wuxi-duneng'));
  await scan('VALID/10/SCAN');
  await scan(raw);
  expect(visibleScreen()).toContain('ERP返回的账套与当前账套不一致');
  expect(visibleScreen()).not.toContain('WRONG-ACCOUNT规格');
  await reenterStockQuery();
  expect(visibleScreen()).toContain('ERP返回的账套与当前账套不一致');
  expect(visibleScreen()).not.toContain('SAVED-SHANGHAI规格');
  await selectAccount('无锡笃能');
  expect(visibleScreen()).toContain('等待查询');
  expect(visibleScreen()).not.toContain('WRONG-ACCOUNT规格');
});

it('shows a clear empty state when the current account has no positive stock', async () => {
  const result = stockResult('NO-POSITIVE-STOCK');
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce({ ...result, rows: result.rows.map(row => ({ ...row, quantity: 0 })) });
  await scan('EMPTY/10/SCAN');
  expect(visibleScreen()).toContain('当前账套暂无可显示的库存');
  expect(visibleScreen()).toMatch(/0\s+仓库/);
  expect(visibleScreen()).not.toContain('测试仓库');
});

it('submits a new scan through the normal query and replaces the restored snapshot', async () => {
  const fresh = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockResolvedValueOnce(stockResult('OLD-RESULT'))
    .mockReturnValueOnce(fresh.promise);
  await scan('FIRST/10/SCAN');
  await reenterStockQuery();
  expect(visibleScreen()).toContain('OLD-RESULT规格');

  await scan('SECOND/10/SCAN');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
  expect(visibleScreen()).toContain('正在读取ERP库存');
  expect(visibleScreen()).not.toContain('OLD-RESULT规格');
  await act(async () => { fresh.resolve(stockResult('FRESH-RESULT')); });
  await reenterStockQuery();
  expect(visibleScreen()).toContain('FRESH-RESULT规格');
  expect(visibleScreen()).not.toContain('OLD-RESULT规格');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});

it('shows a new query error without presenting an old result as the latest query', async () => {
  const failed = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockResolvedValueOnce(stockResult('PREVIOUS-SUCCESS'))
    .mockReturnValueOnce(failed.promise);
  await scan('SUCCESS/10/SCAN');
  await scan('FAILURE/10/SCAN');
  await act(async () => { failed.reject(new Error('当前查询失败')); });
  expect(visibleScreen()).toContain('当前查询失败');
  expect(visibleScreen()).not.toContain('PREVIOUS-SUCCESS规格');

  await reenterStockQuery();
  expect(visibleScreen()).not.toContain('PREVIOUS-SUCCESS规格');
  expect(visibleScreen()).toContain('当前查询失败');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});

it.each(['OLDER/10/SCAN', 'IC.00000742.00'])('accepts the next hardware scan before the previous ERP query finishes (%s)', async raw => {
  const old = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(stockResult('LATEST-STOCK'));
  await scan(raw);
  await scan('LATEST/10/SCAN');
  await act(async () => { old.resolve(stockResult('OUTDATED-STOCK')); });
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
  expect(visibleScreen()).toContain('LATEST-STOCK规格');
  expect(visibleScreen()).not.toContain('OUTDATED-STOCK规格');
});

it('keeps a valid ERP query in flight when the next scan is an ignored one-dimensional barcode', async () => {
  const response = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode).mockReturnValueOnce(response.promise);
  jest.mocked(isQRCode).mockImplementation(code => code !== '81121310001');

  await scan('MODEL/10/VALID');
  expect(input().props).toMatchObject({
    placeholder: '正在查询ERP库存...', statusLabel: '正在查询ERP库存', processing: true,
    acceptInputWhileProcessing: true, actionLabel: '查询ERP库存', actionLoading: true,
  });
  await scan('81121310001');
  expect(input().props.processing).toBe(true);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);

  await act(async () => { response.resolve(stockResult('VALID-STOCK')); });
  expect(visibleScreen()).toContain('VALID-STOCK');
  expect(input().props).toMatchObject({
    placeholder: '扫物料码或存货编码', statusLabel: '库存扫码查询', processing: false, actionLoading: false,
  });
});

it('ignores an earlier route response after switching account and completing a new query', async () => {
  const late = deferred<CurrentStockQueryResult>();
  jest.mocked(fetchCurrentStockByInventoryCode)
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(stockResult('OTHER-ACCOUNT-RESULT', 'wuxi-duneng'));
  await scan('OLD/10/SCAN');
  await reenterStockQuery();
  await selectAccount('无锡笃能');
  await scan('NEW/10/SCAN');
  await act(async () => { late.resolve(stockResult('LATE-RESULT')); });
  expect(visibleScreen()).toContain('OTHER-ACCOUNT-RESULT规格');
  expect(visibleScreen()).not.toContain('LATE-RESULT规格');

  await selectAccount('上海花栗鼠');
  expect(visibleScreen()).toContain('等待查询');
  expect(visibleScreen()).not.toContain('LATE-RESULT规格');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
});
