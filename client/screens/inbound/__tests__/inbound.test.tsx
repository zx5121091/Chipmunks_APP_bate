import TestRenderer, { act } from 'react-test-renderer';
import { AppPressable } from '@/components/AppPressable';
import * as motion from '@/components/AppMotion';
import { AppState, FlatList, StyleSheet, Text, TouchableOpacity } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import InboundScreen from '../index';
import PurchaseReceiveScreen from '../../purchase-receive';
import InventoryScreen from '../../inventory';
import StockQueryScreen from '../../stock-query';
import * as database from '@/utils/database';
import * as erp from '@/utils/erpPurchaseReceive';
import { ERP_ACCOUNTS } from '@/utils/erpAccounts';
import { WarehouseScanInput } from '@/components/WarehouseScanInput';
import { WarehouseConnectionStatus } from '@/components/WarehouseConnectionStatus';
import { UiPageHeader, UiToolbarButton } from '@/components/UiRedesign';
import {
  feedbackSuccess, feedbackInboundStart, feedbackInboundScanComplete, feedbackInboundComplete,
  feedbackError, feedbackWarning, feedbackClear, feedbackClearFailed, feedbackDeleted,
  feedbackOverQuantity, feedbackNotBound, feedbackQueryFailed, feedbackQuerySuccess,
} from '@/utils/feedback';
import { fetchCurrentStockByInventoryCode } from '@/utils/erpCurrentStock';
import { useToast } from '@/utils/toast';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { AppModalActions } from '@/components/AppModalActions';
import { getInventoryCodeLookupKey, reconcileInventoryRecords } from '@/utils/inventoryReconciliation';
import { syncExcelToComputer } from '@/utils/excel';
import { STORAGE_KEYS } from '@/constants/config';
import { logger } from '@/utils/logger';
import { buildRuleConflictDiagnostic, formatRuleConflictDiagnostic } from '@/utils/ruleConflictDiagnosis';
import { GEEHY_SCAN_SAMPLES } from '@/utils/testFixtures/geehyScans';

let mockInboundScreenFocused = true;
const initialAppState = AppState.currentState;
let mockInboundVoucherCode: string | undefined;
const mockNavigation = { dispatch: jest.fn() };

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/utils/portableSettings', () => require('@/utils/testing/portableSettingsFixture').portableSettingsFixture);
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (callback: () => void) => require('react').useEffect(
    () => mockInboundScreenFocused ? callback() : undefined,
    [callback, mockInboundScreenFocused]
  ),
}));
// These screen unit tests mock navigation; inventory also registers a removal guard.
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('@/hooks/useSafeRouter', () => {
  const router = { back: jest.fn(), push: jest.fn() };
  return {
    useSafeRouter: () => router,
    useSafeSearchParams: () => ({
      accountKey: 'shanghai-chipmunk',
      voucherCode: mockInboundVoucherCode ?? 'II-2026-09-06-01',
    }),
  };
});
jest.mock('@/hooks/useTheme', () => {
  const theme = jest.requireActual('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('../../purchase-receive/styles', () => ({ createStyles: () => ({}) }));
jest.mock('../../inventory/styles', () => ({ createStyles: () => ({}) }));
jest.mock('../../stock-query/styles', () => ({ createStyles: () => ({}) }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/UiRedesign', () => ({
  UiPageHeader: 'Header', UiWorkflowSummary: 'Summary', UiSafeBottomBar: 'Bar', UiToolbarButton: 'Button',
}));
jest.mock('@/components/WarehouseConnectionStatus', () => ({ WarehouseConnectionStatus: 'ConnectionStatus' }));
const mockShowScanRejection = jest.fn();
jest.mock('@/components/WarehouseScanInput', () => {
  const React = require('react') as typeof import('react');
  return { WarehouseScanInput: (props: import('@/components/WarehouseScanInput').WarehouseScanInputProps) => {
    React.useImperativeHandle(props.inputRef, () => ({
      focus: () => undefined, clear: () => undefined, showRejection: mockShowScanRejection,
    }));
    return React.createElement('ScanInput', props);
  } };
});
jest.mock('@/components/CustomAlert', () => {
  const alert = { showAlert: jest.fn(), showConfirm: jest.fn(), AlertComponent: null,
    showToast: require('@/utils/toast').useToast().showToast };
  return { useCustomAlert: () => ({ ...alert }) };
});
jest.mock('@/utils/ruleConflictDiagnosis', () => ({
  buildRuleConflictDiagnostic: jest.fn(),
  formatRuleConflictDiagnostic: jest.fn(),
}));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon', FontAwesome6: 'Icon' }));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/toast', () => {
  const toast = { showToast: jest.fn(), ToastContainer: () => null };
  return { useToast: () => toast };
});
jest.mock('@/utils/feedback', () => ({
  feedbackSuccess: jest.fn(), feedbackError: jest.fn(), feedbackWarning: jest.fn(),
  feedbackDuplicate: jest.fn(), feedbackClear: jest.fn(), feedbackInboundComplete: jest.fn(),
  feedbackInboundScanComplete: jest.fn(),
  feedbackNotBound: jest.fn(), feedbackNotInOrder: jest.fn(), feedbackOverQuantity: jest.fn(),
  feedbackQuerySuccess: jest.fn(), feedbackQueryFailed: jest.fn(), feedbackClearFailed: jest.fn(),
  feedbackInboundStart: jest.fn(), feedbackDeleted: jest.fn(), feedbackAccountSwitched: jest.fn(),
}));
jest.mock('@/utils/excel', () => ({ formatSyncErrorMessage: jest.fn(), syncExcelToComputer: jest.fn() }));
jest.mock('@/utils/erpPurchaseReceive', () => ({
  ...jest.requireActual('@/utils/erpPurchaseReceive'),
  fetchPurchaseReceiveVoucher: jest.fn(), fetchPurchaseReceiveVoucherStatuses: jest.fn(),
  loadCachedPurchaseReceiveVoucher: jest.fn(), loadCachedPurchaseReceiveVoucherStatuses: jest.fn(),
  savePurchaseReceiveVoucherCache: jest.fn(), savePurchaseReceiveVoucherStatusesCache: jest.fn(),
  fetchAllPendingPurchaseReceives: jest.fn(), loadCachedPendingPurchaseReceives: jest.fn(),
  savePendingPurchaseReceivesCache: jest.fn(),
  getPendingPurchaseReceivesSnapshot: jest.fn(), revalidatePendingPurchaseReceives: jest.fn(),
}));
jest.mock('@/utils/database', () => ({
  initDatabase: jest.fn(),
  getAllWarehouses: jest.fn(), getInboundRecordsByNo: jest.fn(), getInboundDocumentSummaries: jest.fn(),
  getInboundArchiveSnapshot: jest.fn(),
  checkInboundTraceNoExists: jest.fn(),
  getInventoryCodeByModel: jest.fn(), addInboundRecordsBatch: jest.fn(),
  getInventorySupplierById: jest.fn(), getInventoryBindingByCode: jest.fn(),
  getActiveRules: jest.fn(), detectRule: jest.fn(), parseWithRule: jest.fn(),
  inspectQRCodeRule: jest.requireActual('@/utils/database').inspectQRCodeRule,
  QRCodeRuleConflictError: jest.requireActual('@/utils/database').QRCodeRuleConflictError,
  generateId: jest.fn(), updateInboundDocumentSyncStatus: jest.fn(),
  generateCheckNo: jest.fn(), addInventoryCheckRecordsBatch: jest.fn(), updateInventoryCheckDocumentSyncStatus: jest.fn(),
  getExistingInventoryCheckRecordIds: jest.fn(async () => new Set()),
}));
jest.mock('@/utils/inventoryReconciliation', () => ({
  ...jest.requireActual('@/utils/inventoryReconciliation'), reconcileInventoryRecords: jest.fn(),
}));
jest.mock('@/utils/erpCurrentStock', () => ({ fetchCurrentStockByInventoryCode: jest.fn() }));

const account = ERP_ACCOUNTS.find(item => item.key === 'shanghai-chipmunk')!;
const stockQueryResult = (
  selected = account,
): Awaited<ReturnType<typeof fetchCurrentStockByInventoryCode>> => ({
  accountKey: selected.key,
  accountName: selected.name,
  inventoryCode: 'A',
  rows: [],
});
const no = 'II-2026-09-06-01';
const warehouse = { id: 'W1', name: account.expectedWarehouseName, is_default: true, created_at: '' };
const draftKey = `inbound_scan_records:${account.key}:${warehouse.id}:${no}`;
const voucher = (quantity = 300, code = no) => erp.mapPurchaseReceiveVoucher(account, {
  Code: code, Partner: { Name: 'Demo supplier' }, Warehouse: { Name: warehouse.name },
  VoucherState: { Code: '00', Name: '未审' },
  RDRecordDetails: [{ Inventory: { Code: 'A', Specification: 'Model A' }, Quantity: quantity }],
});
let root: TestRenderer.ReactTestRenderer | undefined;
const scanner = () => root!.root.findByType(WarehouseScanInput);
const erpConnectionStatus = () => root!.root.findByType(WarehouseConnectionStatus).props.erpStatus;
const complete = () => root!.root.findAllByType(UiToolbarButton).find(button => button.props.icon === 'check-circle')!;
async function tick(ms = 200) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
async function mount() {
  await act(async () => { root = TestRenderer.create(<InboundScreen />); });
  await tick();
}
async function scan(code = 'Model A/100') {
  await act(async () => { scanner().props.onChangeText(code); });
  await act(async () => { scanner().props.onSubmitEditing(); });
  await tick();
}
async function refresh() {
  await act(async () => { root!.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();
}

const commitInboundRows: typeof database.addInboundRecordsBatch = async (rows, options) => {
  const previous = await database.getInboundRecordsByNo(rows[0].inbound_no, rows[0].warehouse_id);
  const persisted = rows.map((row, index) => ({
    ...row,
    id: row.id ?? `test-inbound-${index}`,
    created_at: '2026-10-31T09:00:00Z',
    completion_status: options?.completionStatus,
  }));
  jest.mocked(database.getInboundRecordsByNo).mockResolvedValue([...previous, ...persisted]);
  return persisted.map(row => row.id);
};

beforeEach(async () => {
  mockInboundScreenFocused = true;
  mockInboundVoucherCode = undefined;
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  await AsyncStorage.clear();
  jest.mocked(database.getAllWarehouses).mockResolvedValue([warehouse]);
  jest.mocked(database.getInboundRecordsByNo).mockResolvedValue([]);
  jest.mocked(database.getInboundArchiveSnapshot).mockImplementation(async (...args) => {
    const records = await database.getInboundRecordsByNo(...args);
    return records.length ? {
      records, sharedFileName: false, archive: { inboundArchiveId: 'inbound-1', inboundArchiveRevision: 2 },
    } : null;
  });
  jest.mocked(database.addInboundRecordsBatch).mockReset().mockImplementation(commitInboundRows);
  jest.mocked(database.checkInboundTraceNoExists).mockReset().mockResolvedValue(false);
  jest.mocked(database.getActiveRules).mockResolvedValue([]);
  jest.mocked(buildRuleConflictDiagnostic).mockReset();
  jest.mocked(formatRuleConflictDiagnostic).mockReset().mockReturnValue('规则冲突诊断');
  jest.mocked(database.generateCheckNo).mockResolvedValue('COUNT-TEST');
  jest.mocked(database.addInventoryCheckRecordsBatch).mockReset().mockRejectedValue(new Error('TEST-SAVE-STOP'));
  jest.mocked(reconcileInventoryRecords).mockResolvedValue({ erpQuantityByInventoryCode: new Map([[getInventoryCodeLookupKey('A'), 100000]]), queryCount: 1, batchCount: 1 });
  jest.mocked(database.detectRule).mockResolvedValue({ id: 'rule', name: 'Rule', separator: '/' } as database.QRCodeRule);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '100' }, customFields: {} });
  jest.mocked(database.getInventoryCodeByModel).mockResolvedValue('A');
  jest.mocked(database.getInventorySupplierById).mockReset();
  jest.mocked(database.getInventoryBindingByCode).mockReset();
  jest.mocked(fetchCurrentStockByInventoryCode).mockReset()
    .mockImplementation(async selected => stockQueryResult(selected));
  jest.mocked(database.generateId).mockImplementation(() => `scan-${jest.mocked(database.generateId).mock.calls.length}`);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockReset().mockResolvedValue(voucher());
  jest.mocked(erp.fetchPurchaseReceiveVoucherStatuses).mockResolvedValue([]);
  jest.mocked(erp.loadCachedPurchaseReceiveVoucher).mockResolvedValue(null);
  jest.mocked(erp.loadCachedPurchaseReceiveVoucherStatuses).mockResolvedValue(null);
  jest.mocked(database.getInboundDocumentSummaries).mockResolvedValue([]);
  jest.mocked(erp.fetchAllPendingPurchaseReceives).mockResolvedValue({ items: [], pageIndex: 0, totalCount: 0, totalPageNum: 0 });
  jest.mocked(erp.loadCachedPendingPurchaseReceives).mockResolvedValue(null);
  jest.mocked(erp.getPendingPurchaseReceivesSnapshot).mockReturnValue(null);
  jest.mocked(erp.revalidatePendingPurchaseReceives).mockImplementation(async () => ({
    data: { items: [], pageIndex: 0, totalCount: 0, totalPageNum: 0 },
    cachedAt: new Date().toISOString(),
  }));
  jest.mocked(erp.savePendingPurchaseReceivesCache).mockImplementation(async (_key, data) => ({ data, cachedAt: new Date().toISOString() }));
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  AppState.currentState = initialAppState;
  jest.useRealTimers();
});

describe.each([
  ['inbound', InboundScreen],
  ['inventory', InventoryScreen],
] as const)('%s material input', (_name, Screen) => {
  it('consumes 30 Geehy packs immediately when the delayed final change agrees with native Enter', async () => {
    const rule = { id: 'geehy-burst', name: '极海', separator: '/', fieldOrder: [
      'model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo',
    ], isActive: true } as database.QRCodeRule;
    jest.mocked(database.getActiveRules).mockResolvedValue([rule]);
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    jest.mocked(database.parseWithRule).mockImplementation(jest.requireActual('@/utils/database').parseWithRule);
    jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(30000));
    await act(async () => { root = TestRenderer.create(<Screen />); });
    await tick();
    for (const [index, sample] of GEEHY_SCAN_SAMPLES.entries()) {
      await act(async () => {
        scanner().props.onChangeText(sample.raw.slice(0, -7));
        scanner().props.onSubmitEditing({ nativeEvent: { text: sample.raw } });
      });
      await tick(10);
      expect(feedbackSuccess).toHaveBeenCalledTimes(index);
      await act(async () => { scanner().props.onChangeText(sample.raw); });
      expect(scanner().props.value).toBe('');
      await tick(0);
      expect(feedbackSuccess).toHaveBeenCalledTimes(index + 1);
    }
    const raw = await AsyncStorage.getItem(_name === 'inbound' ? draftKey : 'inventory_check_records_by_erp_account_v1');
    const data = JSON.parse(raw!);
    const stored = (_name === 'inbound' ? data : Object.values(data).flat()) as Array<{
      id: string; traceNo: string; model: string; sourceNo: string; quantity: number;
    }>;
    expect(stored).toHaveLength(30);
    expect(new Set(stored.map(row => row.id)).size).toBe(30);
    expect(new Set(stored.map(row => row.traceNo))).toEqual(new Set(GEEHY_SCAN_SAMPLES.map(row => row.traceNo)));
    expect(stored.every(row => row.model === 'APM32F103RBT6' && row.sourceNo === 'OPGD144429023')).toBe(true);
    expect(stored.reduce((sum, row) => sum + row.quantity, 0)).toBe(28800);
    expect(feedbackNotBound).not.toHaveBeenCalled();
  });

  it('keeps a matching but unfinished last field until its continuation and Enter arrive', async () => {
    await act(async () => { root = TestRenderer.create(<Screen />); });
    await tick();
    const rule = { id: 'tail', name: 'Tail', separator: '/', fieldOrder: ['model', 'quantity', 'sourceNo'], isActive: true } as database.QRCodeRule;
    jest.mocked(database.getActiveRules).mockResolvedValue([rule]);
    await act(async () => { scanner().props.onChangeText('Model A/100/BOX-'); });
    await tick(220);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(scanner().props.value).toBe('Model A/100/BOX-');
    await act(async () => {
      scanner().props.onChangeText('Model A/100/BOX-12345');
      scanner().props.onSubmitEditing({ nativeEvent: { text: 'Model A/100/BOX-12345' } });
    });
    await tick();
    expect(database.detectRule).toHaveBeenCalledWith('Model A/100/BOX-12345', [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    await act(async () => { scanner().props.onChangeText('Model A/100/BOX-12345Model A/100/BOX-67890'); });
    await tick(500);
    expect(database.detectRule).toHaveBeenLastCalledWith('Model A/100/BOX-67890', [rule]);
  });

  it('consumes same-event Enter once and accepts repeated physical scans without a trace number', async () => {
    await act(async () => { root = TestRenderer.create(<Screen />); });
    await tick();
    for (let index = 0; index < 2; index++) {
      await act(async () => {
        const props = scanner().props;
        props.onChangeText('Model A/100');
        props.onSubmitEditing();
        props.onSubmitEditing();
      });
      await tick();
      expect(scanner().props.value).toBe('');
      expect(feedbackSuccess).toHaveBeenCalledTimes(index + 1);
    }
    await act(async () => { scanner().props.onChangeText('Model A/100'); });
    await tick();
    await act(async () => { scanner().props.onSubmitEditing(); });
    await tick();
    expect(feedbackSuccess).toHaveBeenCalledTimes(_name === 'inbound' ? 2 : 3);
    expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(_name === 'inbound' ? 1 : 0);
    expect(database.parseWithRule).toHaveBeenCalledTimes(3);
  });

  it('silently clears separator-free scans before parsing, and accepts the next QR', async () => {
    await act(async () => { root = TestRenderer.create(<Screen />); });
    await tick(1000);
    jest.clearAllMocks();
    for (const code of ['123', 'IC.00000305.01', 'ABC-123', '123\r\n']) {
      await scan(code);
      expect(scanner().props.value).toBe('');
    }
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(database.getInventoryCodeByModel).not.toHaveBeenCalled();
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(feedbackWarning).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    expect(useToast().showToast).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
    expect(erp.fetchPurchaseReceiveVoucher).not.toHaveBeenCalled();
    await scan();
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });

  it('keeps configured space separators and reports unmatched structured codes', async () => {
    const rule = { id: 'space', name: 'Space', separator: ' ' } as database.QRCodeRule;
    jest.mocked(database.getActiveRules).mockResolvedValue([rule]);
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    await act(async () => { root = TestRenderer.create(<Screen />); });
    await tick();
    await scan('MD85E33YA2 100');
    expect(database.detectRule).toHaveBeenCalledWith('MD85E33YA2 100', [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    jest.mocked(database.detectRule).mockResolvedValue(null);
    await scan('Unknown/100');
    expect(feedbackError).toHaveBeenCalledTimes(1);
    expect(feedbackError).toHaveBeenCalledWith('scanInvalid');
  });
});

it.each(['不在ERP采购入库单', '超出本单数量', '已扫过此追溯码'])('highlights a rejected inbound scan for %s', async message => {
  await mount();
  const duplicate = message === '已扫过此追溯码';
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model: 'Model A', quantity: message === '超出本单数量' ? '301' : '100', traceNo: 'TRACE-1' },
    customFields: {},
  });
  if (message === '不在ERP采购入库单') {
    jest.mocked(database.getInventoryCodeByModel).mockResolvedValueOnce('OTHER-INVENTORY');
  }
  if (duplicate) await scan('Model A/FIRST/100');
  await scan('Model A/REJECTED/100');
  expect(mockShowScanRejection).toHaveBeenCalledTimes(1);
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining(message), expect.any(String));
  expect(feedbackSuccess).toHaveBeenCalledTimes(duplicate ? 1 : 0);
});

it('keeps an ambiguous binding out of the inbound draft and looks it up again on rescan', async () => {
  const { InventoryBindingConflictError } = jest.requireActual<typeof database>('@/utils/database');
  await mount();
  jest.mocked(database.getInventoryCodeByModel).mockRejectedValueOnce(new InventoryBindingConflictError('V1'));

  await scan('Model A/V1/100');
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('物料绑定冲突'), 'error');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(draftKey)).toBeNull();

  await scan('Model A/V1/100');
  expect(database.getInventoryCodeByModel).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('checks historical receipts before accepting a package and distinguishes a failed lookup from a duplicate', async () => {
  await mount();
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model: 'Model A', quantity: '100', traceNo: ' trace-1 ' }, customFields: {},
  });
  jest.mocked(database.checkInboundTraceNoExists).mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('历史入库追溯码核对失败，请重试'));
  await scan('Model A/T1/100');
  expect(database.checkInboundTraceNoExists).toHaveBeenCalledWith('trace-1');
  expect(useToast().showToast).toHaveBeenCalledWith('已扫过此追溯码', 'warning');
  await scan('Model A/T2/100');
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('历史入库追溯码核对失败'), 'error');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(await AsyncStorage.getAllKeys()).not.toEqual(expect.arrayContaining([expect.stringContaining('inbound_scan_records')]));
  await scan('Model A/T2/100');
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('shows a read-only diagnostic for a true rule conflict without saving inbound data', async () => {
  await mount();
  jest.mocked(database.detectRule).mockRejectedValueOnce(new database.QRCodeRuleConflictError(['规则 A', '规则 B']));
  jest.mocked(buildRuleConflictDiagnostic).mockResolvedValue({
    candidates: [{
      ruleId: 'rule-a',
      ruleName: '候选规则 A',
      model: 'Model A',
      version: '',
      inventoryCode: 'A',
      isInCurrentDocument: true,
    }],
    hiddenCandidateCount: 0,
  });

  await scan('Model A/100');

  expect(buildRuleConflictDiagnostic).toHaveBeenCalledWith(
    'Model A/100',
    [],
    expect.objectContaining({ isInventoryCodeInCurrentDocument: expect.any(Function) })
  );
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '解析规则冲突',
    expect.stringContaining('规则冲突诊断\n待处理 1 条已暂停'),
    expect.any(Array),
    'warning'
  );
  expect(feedbackWarning).toHaveBeenCalled();
});

it('preserves the conflicting scan and the queued scans in order through repeated rule conflicts', async () => {
  const saved = 'Model A/SAVED/100';
  const conflict = 'Model A/CONFLICT/100';
  const next = 'Model A/NEXT/100';
  const last = 'Model A/LAST/100';
  const late = 'Model A/LATE/100';
  const ruleConflict = new database.QRCodeRuleConflictError(['规则 A', '规则 B']);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(500));
  jest.mocked(buildRuleConflictDiagnostic).mockResolvedValue({ candidates: [], hiddenCandidateCount: 0 });
  await mount();
  await scan(saved);

  let rejectRule!: (error: Error) => void;
  jest.mocked(database.detectRule).mockImplementationOnce(() => new Promise((_, reject) => {
    rejectRule = reject;
  }));
  await scan(conflict);
  await scan(next);
  await scan(last);
  await act(async () => { rejectRule(ruleConflict); });
  await tick();

  const parsedCodes = () => jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw);
  expect(parsedCodes()).toEqual([saved, conflict]);
  expect(scanner().props).toMatchObject({
    placeholder: '待处理 3 条，点右侧继续', statusLabel: '待处理 3 条已暂停', actionIcon: 'play',
  });
  expect(complete().props.disabled).toBe(true);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  await scan(late);
  expect(parsedCodes()).toEqual([saved, conflict]);
  expect(scanner().props.placeholder).toBe('待处理 4 条，点右侧继续');

  const resume = async () => {
    expect(scanner().props.actionLabel).toBe('继续处理待扫码队列');
    await act(async () => { scanner().props.onActionPress(); });
    await tick();
  };
  jest.mocked(database.detectRule).mockRejectedValueOnce(ruleConflict);
  await resume();
  expect(parsedCodes()).toEqual([saved, conflict, conflict]);
  expect(scanner().props.placeholder).toBe('待处理 4 条，点右侧继续');
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);

  const updatedRule = { id: 'fixed-rule', name: '固定规则', separator: '/' } as database.QRCodeRule;
  jest.mocked(database.getActiveRules).mockResolvedValue([updatedRule]);
  jest.mocked(database.detectRule).mockResolvedValue(updatedRule);
  await resume();
  expect(parsedCodes()).toEqual([saved, conflict, conflict, conflict, next, last, late]);
  expect(database.detectRule).toHaveBeenLastCalledWith(late, [updatedRule]);
  expect(feedbackSuccess).toHaveBeenCalledTimes(4);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  const draft = JSON.parse((await AsyncStorage.getItem(draftKey))!) as { rawContent: string }[];
  expect(draft.map(record => record.rawContent)).toEqual([late, last, next, conflict, saved]);
  expect(scanner().props.editable).toBe(true);
  expect(complete().props.disabled).toBe(false);
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
});

it.each([true, false])('scopes paused scans to their inbound document after visiting rule settings (same voucher=%s)', async sameVoucher => {
  const conflict = 'Model A/CONFLICT/100';
  jest.mocked(database.detectRule).mockRejectedValueOnce(new database.QRCodeRuleConflictError(['规则 A', '规则 B']));
  jest.mocked(buildRuleConflictDiagnostic).mockResolvedValue({ candidates: [], hiddenCandidateCount: 0 });
  await mount();
  await scan(conflict);
  expect(scanner().props.actionLabel).toBe('继续处理待扫码队列');

  const goToRules = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!
    .find(button => button.text === '去配置规则')!.onPress!;
  await act(async () => {
    goToRules();
    mockInboundScreenFocused = false;
    root!.update(<InboundScreen />);
  });
  expect(useSafeRouter().push).toHaveBeenCalledWith('/rules');
  if (!sameVoucher) {
    mockInboundVoucherCode = 'II-2026-09-06-02';
    jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(300, mockInboundVoucherCode));
  }
  await act(async () => {
    mockInboundScreenFocused = true;
    root!.update(<InboundScreen />);
  });
  await tick();
  expect(database.detectRule).toHaveBeenCalledTimes(1);

  if (sameVoucher) {
    expect(scanner().props.placeholder).toBe('待处理 1 条，点右侧继续');
    await act(async () => { scanner().props.onActionPress(); });
    await tick();
    expect(database.detectRule).toHaveBeenCalledTimes(2);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toEqual([
      expect.objectContaining({ rawContent: conflict }),
    ]);
  } else {
    expect(scanner().props.actionLabel).toBe('提交入库扫码内容');
    expect(scanner().props.editable).toBe(true);
    expect(useToast().showToast).toHaveBeenCalledWith(
      '入库作业已变更，原单有 1 条待处理扫码未计入，请核对后重扫', 'warning'
    );
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  }
});

it('preserves pending scans when conflict diagnostics fail and only discards them after confirmation', async () => {
  await mount();
  await scan();
  const savedDraft = await AsyncStorage.getItem(draftKey);
  jest.mocked(database.detectRule).mockRejectedValueOnce(new database.QRCodeRuleConflictError(['规则 A', '规则 B']));
  jest.mocked(buildRuleConflictDiagnostic).mockRejectedValueOnce(new Error('diagnostic read failed'));
  await scan('Model A/CONFLICT/100');

  expect(scanner().props.placeholder).toBe('待处理 1 条，点右侧继续');
  expect(formatRuleConflictDiagnostic).not.toHaveBeenCalled();
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '解析规则冲突',
    expect.stringContaining('待处理 1 条已暂停'),
    expect.any(Array),
    'warning'
  );

  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  expect(useSafeRouter().back).not.toHaveBeenCalled();
  expect(scanner().props.actionLabel).toBe('继续处理待扫码队列');
  const [title, message, discard] = jest.mocked(useCustomAlert().showConfirm).mock.lastCall!;
  expect(title).toBe('确认离开入库？');
  expect(message).toContain('有 1 条扫码排队');
  await act(async () => { discard(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(mockNavigation.dispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
  expect(scanner().props.actionLabel).toBe('提交入库扫码内容');
  expect(await AsyncStorage.getItem(draftKey)).toBe(savedDraft);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('leaves a stalled rule lookup with its queue and ignores its late result', async () => {
  await mount();
  await scan('Model A/SAVED/100');
  const savedDraft = await AsyncStorage.getItem(draftKey);
  let finish!: (rule: database.QRCodeRule | null) => void;
  jest.mocked(database.detectRule).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await scan('Model A/WAIT/100');
  await scan('Model A/QUEUED/100');
  const action = { type: 'POP', target: 'inbound-stack', payload: { count: 1 } };
  const guard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  await act(async () => { guard.mock.lastCall[1]({ data: { action } }); });
  const confirm = jest.mocked(useCustomAlert().showConfirm).mock.lastCall![2];
  await act(async () => { confirm(); confirm(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(mockNavigation.dispatch).toHaveBeenCalledWith(action);
  await act(async () => { finish({ id: 'rule', name: 'Rule' } as database.QRCodeRule); });
  await tick();
  expect(await AsyncStorage.getItem(draftKey)).toBe(savedDraft);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  // A parent can keep the route mounted. The abandoned scan must not own its lock.
  await scan('Model A/NEW/100');
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
});

it('rechecks draft persistence when the user confirms an earlier exit prompt', async () => {
  await mount();
  let finishRule!: (rule: database.QRCodeRule | null) => void;
  let finishWrite!: () => void;
  jest.mocked(database.detectRule).mockReturnValueOnce(new Promise(resolve => { finishRule = resolve; }));
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
  await scan();
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  const leave = jest.mocked(useCustomAlert().showConfirm).mock.lastCall![2];
  await act(async () => { finishRule({ id: 'rule', name: 'Rule' } as database.QRCodeRule); });
  await act(async () => { leave(); });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith('正在写入入库草稿，请等写入完成后返回', 'warning');
  await act(async () => { finishWrite(); });
  await tick();
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('can leave pre-commit ERP verification without submitting an inbound receipt', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  await scan();
  const savedDraft = await AsyncStorage.getItem(draftKey);
  let finish!: (result: erp.PurchaseReceiveVoucher) => void;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { void complete().props.onPress(); });
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  const [, message, leave] = jest.mocked(useCustomAlert().showConfirm).mock.lastCall!;
  expect(message).toContain('核验 ERP');
  await act(async () => { leave(); });
  await act(async () => { finish(voucher(100)); });
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(draftKey)).toBe(savedDraft);
  expect(complete().props.disabled).toBe(false);
});

it('protects an inbound commit and permits departure while the saved receipt is syncing', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  let finishSync!: (result: Awaited<ReturnType<typeof syncExcelToComputer>>) => void;
  jest.mocked(syncExcelToComputer).mockReturnValueOnce(new Promise(resolve => { finishSync = resolve; }));
  await mount();
  await scan();
  let finishWrite!: (ids: string[]) => void;
  jest.mocked(database.addInboundRecordsBatch).mockImplementationOnce(async (rows, options) => {
    await new Promise<string[]>(resolve => { finishWrite = resolve; });
    return commitInboundRows(rows, options);
  });
  await act(async () => { void complete().props.onPress(); });
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  expect(useToast().showToast).toHaveBeenCalledWith('入库单正在保存，请等本机写入完成后返回', 'warning');
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  await act(async () => { finishWrite([]); });
  expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(draftKey)).toBeNull();
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  await act(async () => { root!.unmount(); root = undefined; });
  await act(async () => { finishSync({ success: false, message: 'offline' }); });
  expect(feedbackWarning).not.toHaveBeenCalledWith('savedPendingSync');
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  expect(database.addInboundRecordsBatch).toHaveBeenCalledTimes(1);
  expect(database.updateInboundDocumentSyncStatus).toHaveBeenCalledTimes(1);
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
});

it('reopens the actual stored rows after leaving a scan whose write acknowledgement failed', async () => {
  await mount();
  await scan('Model A/SAVED/100');
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(async entries => {
    for (const [key, value] of entries) await AsyncStorage.setItem(key, value);
    throw new Error('acknowledgement lost');
  });
  await scan('Model A/UNCONFIRMED/100');
  await scan('Model A/QUEUED/100');
  await act(async () => { root!.root.findByType(UiPageHeader).props.onBack(); });
  const [, message, leave] = jest.mocked(useCustomAlert().showConfirm).mock.lastCall!;
  expect(message).toContain('先核对草稿再重扫');
  await act(async () => { leave(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(scanner().props.editable).toBe(false);
  await refresh();
  expect(scanner().props.editable).toBe(true);
  const rows = JSON.parse((await AsyncStorage.getItem(draftKey))!) as { rawContent: string }[];
  expect(rows.map(row => row.rawContent)).toEqual(['Model A/UNCONFIRMED/100', 'Model A/SAVED/100']);
  expect(database.detectRule).toHaveBeenCalledTimes(2);
});

it('ignores ordinary barcodes and incomplete inventory codes without clearing the previous result', async () => {
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  await tick();
  await scan();
  jest.clearAllMocks();
  for (const code of ['1', '123', 'IC.00000305.0', 'ABC-123', '123\r\n']) {
    await act(async () => { scanner().props.onChangeText(code); });
    await tick();
    await act(async () => { scanner().props.onSubmitEditing(); });
    expect(scanner().props.value).toBe('');
  }
  expect(database.detectRule).not.toHaveBeenCalled();
  expect(database.getInventoryCodeByModel).not.toHaveBeenCalled();
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  expect(feedbackQuerySuccess).not.toHaveBeenCalled();
  expect(feedbackQueryFailed).not.toHaveBeenCalled();
  expect(feedbackNotBound).not.toHaveBeenCalled();
  expect(feedbackClear).not.toHaveBeenCalled();
  expect(root!.root.findAllByType(Text).some(text => text.props.children === 'A')).toBe(true);
});

it('queries a complete inventory code once even if Enter follows automatic submission', async () => {
  const code = 'IC.00000305.01';
  jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValueOnce({ ...stockQueryResult(), inventoryCode: code });
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  await tick();
  await act(async () => { scanner().props.onChangeText(code); });
  await tick();
  await act(async () => { scanner().props.onSubmitEditing(); });
  await tick();
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(account, code);
  expect(database.detectRule).not.toHaveBeenCalled();
  expect(feedbackQuerySuccess).toHaveBeenCalledTimes(1);
});

it.each(ERP_ACCOUNTS)('queries only the selected account $key and announces one success per query', async selected => {
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  if (selected.key !== ERP_ACCOUNTS[0].key) await switchAccount();
  // Same-event Enter must read the latest input even before React re-renders.
  await act(async () => {
    const props = scanner().props;
    props.onChangeText('Model A/100');
    props.onSubmitEditing();
    props.onSubmitEditing();
  });
  await tick();
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledWith(selected, 'A');
  expect(feedbackQuerySuccess).toHaveBeenCalledTimes(1);
  expect(feedbackQueryFailed).not.toHaveBeenCalled();
  await act(async () => { scanner().props.onChangeText('Model A/100'); });
  await tick(499);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(2);
  expect(feedbackQuerySuccess).toHaveBeenCalledTimes(2);
  expect(database.getActiveRules).toHaveBeenCalledTimes(1);
});

it('shows ERP query results without a local batch ledger', async () => {
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  await scan();
  const text = root!.root.findAllByType(Text).map(node => node.props.children);
  expect(text).not.toContain('已登记批次');
  expect(text).not.toContain('批次号');
  expect(feedbackQuerySuccess).toHaveBeenCalledTimes(1);
});

it('keeps parsed batches immutable and confirms only scanned packages without a full-count option', async () => {
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', quantity: '100', batch: 'PARSED-BATCH', traceNo: 'PARSED-TRACE', productionDate: '2617',
  }, customFields: {} });
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await tick(1000);
  await scan('Model A/PARSED-BATCH/100/PARSED-TRACE');
  await act(async () => { complete().props.onPress(); });
  expect(root!.root.findAllByType(TouchableOpacity).filter(node => node.props.accessibilityRole === 'checkbox')).toHaveLength(0);
  expect(scanner().props.autoFocus).toBe(false);
  // Scanner input is blocked while the confirmation is open.
  const parsedCount = jest.mocked(database.parseWithRule).mock.calls.length;
  await scan('DO-NOT-ACCEPT/100');
  expect(database.parseWithRule).toHaveBeenCalledTimes(parsedCount);
  await act(async () => {
    root!.root.findAllByType(AppModalActions).find(node => node.props.primaryLabel === '确认完成')!.props.onPrimaryPress();
  });
  await tick();
  expect(logger.error).toHaveBeenLastCalledWith('[库存盘点] 保存失败:', new Error('TEST-SAVE-STOP'));
  expect(database.addInventoryCheckRecordsBatch).toHaveBeenCalledWith(
    [expect.objectContaining({ batch: 'PARSED-BATCH', traceNo: 'PARSED-TRACE', productionDate: '2617', quantity: 100, erp_quantity: 100000 })]
  );
});

it('distinguishes unbound stock labels, unmatched rules and failed ERP queries', async () => {
  const spaceRule = { id: 'space', name: 'Space', separator: ' ' } as database.QRCodeRule;
  jest.mocked(database.getActiveRules).mockResolvedValue([spaceRule]);
  jest.mocked(database.getInventoryCodeByModel).mockResolvedValueOnce(null);
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  await scan('MODEL 100');
  expect(feedbackNotBound).toHaveBeenCalledTimes(1);
  expect(fetchCurrentStockByInventoryCode).not.toHaveBeenCalled();
  expect(feedbackQueryFailed).not.toHaveBeenCalled();
  jest.mocked(database.detectRule).mockResolvedValueOnce(null);
  await scan('Unknown/100');
  expect(feedbackQueryFailed).toHaveBeenCalledTimes(1);
  jest.mocked(fetchCurrentStockByInventoryCode).mockRejectedValueOnce(new Error('network unavailable'));
  await scan();
  expect(feedbackQueryFailed).toHaveBeenCalledTimes(2);
  expect(feedbackQuerySuccess).not.toHaveBeenCalled();
  await scan();
  expect(feedbackQuerySuccess).toHaveBeenCalledTimes(1);
});

it('does not announce a late stock response after leaving the page', async () => {
  let finish!: (result: Awaited<ReturnType<typeof fetchCurrentStockByInventoryCode>>) => void;
  jest.mocked(fetchCurrentStockByInventoryCode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { root = TestRenderer.create(<StockQueryScreen />); });
  await scan();
  await act(async () => {
    scanner().props.onChangeText('123');
    scanner().props.onSubmitEditing();
  });
  expect(scanner().props.value).toBe('');
  expect(fetchCurrentStockByInventoryCode).toHaveBeenCalledTimes(1);
  await act(async () => { root!.unmount(); });
  root = undefined;
  await act(async () => { finish(stockQueryResult()); });
  expect(feedbackQuerySuccess).not.toHaveBeenCalled();
  expect(feedbackQueryFailed).not.toHaveBeenCalled();
});

it.each(['inbound', 'inventory'])('announces %s clear only after storage succeeds and announces failures separately', async name => {
  await act(async () => { root = TestRenderer.create(name === 'inbound' ? <InboundScreen /> : <InventoryScreen />); });
  await tick(1000);
  await scan();
  await tick(1000);
  const pressClear = async () => {
    await act(async () => {
      root!.root.findAllByType(UiToolbarButton).find(button => button.props.icon === 'trash-2')!.props.onPress();
    });
    expect(feedbackClear).not.toHaveBeenCalled();
    await act(async () => { jest.mocked(useCustomAlert().showConfirm).mock.calls.at(-1)![2](); });
    await tick();
  };
  if (name === 'inbound') jest.mocked(AsyncStorage.multiRemove).mockRejectedValueOnce(new Error('disk failure'));
  else jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('disk failure'));
  await pressClear();
  expect(feedbackClearFailed).toHaveBeenCalledTimes(1);
  expect(feedbackClear).not.toHaveBeenCalled();
  if (name === 'inbound') await refresh();
  await pressClear();
  expect(feedbackClear).toHaveBeenCalledTimes(1);
});

it('keeps identical no-trace packages and writes once before each success voice', async () => {
  await mount();
  await scan();
  await scan();
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  expect(AsyncStorage.multiSet).toHaveBeenCalledTimes(2);
  expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(2);
  expect(database.getActiveRules).toHaveBeenCalledTimes(1);
  expect(database.getInventoryCodeByModel).toHaveBeenCalledTimes(1);
});

describe('inbound rule supplier validation', () => {
  const rule = { id: 'rule-supplier', name: '极海标签', separator: '/', supplierId: 'supplier-apm', supplierName: '极海科技' } as database.QRCodeRule;
  const supplier = { id: 'supplier-apm', name: '极海科技', binding_count: 1, created_at: '' };
  const binding = { id: 'binding-a', scan_model: 'Model A', inventory_code: 'A', version: '', supplier: '极海科技', description: '', created_at: '' };

  it('accepts a matching supplier into the inbound draft before completion', async () => {
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    jest.mocked(database.getInventorySupplierById).mockResolvedValue(supplier);
    jest.mocked(database.getInventoryBindingByCode).mockResolvedValue(binding);
    await mount();
    await scan();
    expect(database.getInventorySupplierById).toHaveBeenCalledWith(supplier.id);
    expect(database.getInventoryBindingByCode).toHaveBeenCalledWith('A');
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toEqual([
      expect.objectContaining({ model: 'Model A', inventoryCode: 'A', quantity: 100 }),
    ]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
    expect(useCustomAlert().showAlert).not.toHaveBeenCalledWith('规则与物料供应商不一致', expect.anything(), expect.anything(), expect.anything());
  });

  it('preserves earlier inbound draft records when the rule and bound material suppliers disagree', async () => {
    await mount();
    await scan();
    const previousDraft = await AsyncStorage.getItem(draftKey);
    const previousWrites = jest.mocked(AsyncStorage.multiSet).mock.calls.length;
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    jest.mocked(database.getInventorySupplierById).mockResolvedValue(supplier);
    jest.mocked(database.getInventoryBindingByCode).mockResolvedValue({ ...binding, supplier: '珠海博雅科技' });
    await scan();
    expect(await AsyncStorage.getItem(draftKey)).toBe(previousDraft);
    expect(AsyncStorage.multiSet).toHaveBeenCalledTimes(previousWrites);
    expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    const alert = jest.mocked(useCustomAlert().showAlert).mock.calls.find(call => call[0] === '规则与物料供应商不一致');
    expect(alert?.[1]).toContain('解析规则「极海标签」所属供应商：极海科技');
    expect(alert?.[1]).toContain('物料绑定中的供应商：珠海博雅科技');
    expect(alert?.[1]).toContain('本次未录入或打印');
    const diagnose = alert?.[2]?.find(button => button.text === '解析诊断');
    expect(diagnose).toBeDefined();
    await act(async () => { diagnose?.onPress?.(); });
    expect(useSafeRouter().push).toHaveBeenCalledWith('/rule-diagnostics', { expectedRuleId: rule.id });
  });

  it('rejects only the mismatched supplier label and resumes the following two in scan order', async () => {
    jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(500));
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    let resolveSupplier!: (value: typeof supplier) => void;
    jest.mocked(database.getInventorySupplierById).mockResolvedValue(supplier)
      .mockImplementationOnce(() => new Promise(resolve => { resolveSupplier = resolve; }));
    jest.mocked(database.getInventoryBindingByCode).mockResolvedValue(binding)
      .mockResolvedValueOnce({ ...binding, supplier: '其他供应商' });
    await mount();
    const codes = ['Model A/BAD/100', 'Model A/NEXT/100', 'Model A/LAST/100'];
    for (const code of codes) await scan(code);
    await act(async () => { resolveSupplier(supplier); });
    await tick();
    expect(scanner().props.placeholder).toBe('待处理 2 条，点右侧继续');
    expect(feedbackSuccess).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onActionPress(); });
    await tick();
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual(codes);
    const draft = JSON.parse((await AsyncStorage.getItem(draftKey))!) as { rawContent: string }[];
    expect(draft.map(record => record.rawContent)).toEqual([codes[2], codes[1]]);
  });

  it('retains compatibility for a legacy supplier note without a formal supplier link', async () => {
    jest.mocked(database.detectRule).mockResolvedValue({ ...rule, supplierId: undefined, supplierName: '历史供应商备注' });
    await mount();
    await scan();
    expect(database.getInventorySupplierById).not.toHaveBeenCalled();
    expect(database.getInventoryBindingByCode).not.toHaveBeenCalled();
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(1);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });
});

describe('inbound scanner delivery boundaries', () => {
  const completeCode = 'Model A/LOT/100';
  const partialCode = 'Model A/LOT';
  const rule = {
    id: 'three-fields', name: 'Three fields', separator: '/', isActive: true,
    fieldOrder: ['model', 'batch', 'quantity'], matchConditions: [],
  } as database.QRCodeRule;

  const useCompleteRule = () => {
    jest.mocked(database.getActiveRules).mockReset().mockResolvedValue([rule]);
    jest.mocked(database.detectRule).mockReset().mockImplementation(async code =>
      database.inspectQRCodeRule(code, rule).matched ? rule : null
    );
  };

  it('waits for the fallback quiet period when complete packages have no Enter', async () => {
    useCompleteRule();
    await mount();
    await act(async () => { scanner().props.onChangeText(completeCode); });
    await tick(499);
    expect(database.detectRule).not.toHaveBeenCalled();
    await tick(1);
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    await act(async () => { scanner().props.onChangeText('Model A/LOT-2/100'); });
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledTimes(2);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(2);
  });

  it.each([false, true])('keeps both immediately consecutive Enter-confirmed frames (cumulative=%s)', async cumulative => {
    useCompleteRule();
    await mount();
    const next = 'Model A/LOT-2/100';
    await act(async () => {
      scanner().props.onChangeText(partialCode);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } });
      scanner().props.onChangeText(cumulative ? completeCode + 'Model A/LOT-2' : 'Model A/LOT-2');
      scanner().props.onChangeText(cumulative ? completeCode + next : next);
      scanner().props.onSubmitEditing({ nativeEvent: { text: cumulative ? completeCode + next : next } });
    });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([completeCode, next]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(2);
    expect(scanner().props.value).toBe('');
  });

  it('recovers the next frame when native clear after a quiet-period submission is late', async () => {
    useCompleteRule();
    await mount();
    const next = 'Model A/LOT-2/100';
    await act(async () => { scanner().props.onChangeText(completeCode); });
    await tick(500);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    await act(async () => { scanner().props.onChangeText(completeCode + next); });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([completeCode, next]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  });

  it('recovers the next frame when native clear after a normal Enter is late', async () => {
    useCompleteRule();
    await mount();
    const next = 'Model A/LOT-2/100';
    await act(async () => {
      scanner().props.onChangeText(completeCode);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } });
    });
    await tick(10);
    await act(async () => {
      scanner().props.onChangeText(completeCode + next);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode + next } });
    });
    await tick(10);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([completeCode, next]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(2);
  });

  it('keeps each confirmed frame boundary while the first rules read is blocked', async () => {
    useCompleteRule();
    let finishRules!: (value: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    await mount();
    const next = 'Model A/LOT-2/100';
    const third = 'Model A/LOT-3/100';
    await act(async () => {
      scanner().props.onChangeText(completeCode);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } });
      scanner().props.onChangeText(completeCode + next);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode + next } });
      scanner().props.onChangeText(completeCode + next + third);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode + next + third } });
    });
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(scanner().props.value).toBe('');
    await act(async () => { finishRules([rule]); });
    await tick(250);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([completeCode, next, third]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
    expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(3);
  });

  it('uses full native Enter text before the final change event without duplicating that scan', async () => {
    useCompleteRule();
    await mount();
    await act(async () => {
      scanner().props.onChangeText(partialCode);
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } });
      scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } });
    });
    await tick(10);
    expect(database.detectRule).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onChangeText(completeCode); });
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenLastCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onSubmitEditing({ nativeEvent: { text: completeCode } }); });
    await tick();
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);

    // A fresh physical scan of the same no-trace package is still a separate package.
    await scan(completeCode);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
    expect(JSON.parse((await AsyncStorage.getItem(draftKey))!)).toHaveLength(2);
  });

  it('retains a partial QR after a 150ms pause and processes its continuation once', async () => {
    useCompleteRule();
    await mount();
    await act(async () => { scanner().props.onChangeText(partialCode); });
    await tick(151);
    expect(scanner().props.value).toBe(partialCode);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    await act(async () => { scanner().props.onChangeText(completeCode); });
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenLastCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
    await tick(400);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });

  it('reports a genuinely incomplete unknown QR after the single bounded continuation wait', async () => {
    useCompleteRule();
    await mount();
    await act(async () => { scanner().props.onChangeText('Unknown/LOT'); });
    await tick(499);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(scanner().props.value).toBe('Unknown/LOT');
    await tick(1);
    expect(database.detectRule).toHaveBeenCalledWith('Unknown/LOT', [rule]);
    expect(feedbackError).toHaveBeenCalledTimes(1);
    expect(scanner().props.value).toBe('');
    expect(feedbackSuccess).not.toHaveBeenCalled();
  });

  it('does not let a stale asynchronous completion check clear the next scan', async () => {
    useCompleteRule();
    let finishRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    await mount();
    await act(async () => { scanner().props.onChangeText(partialCode); });
    await tick(150);
    await act(async () => {
      scanner().props.onChangeText(completeCode);
      finishRules([rule]);
    });
    expect(scanner().props.value).toBe(completeCode);
    expect(database.detectRule).not.toHaveBeenCalled();
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenLastCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
  });

  it('does not let a previous page completion check submit or clear the new page input', async () => {
    useCompleteRule();
    let finishRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    await mount();
    await act(async () => { scanner().props.onChangeText(partialCode); });
    await tick(150);
    await act(async () => { root!.unmount(); });
    root = undefined;
    await mount();
    await act(async () => {
      scanner().props.onChangeText(completeCode);
      finishRules([rule]);
    });
    expect(scanner().props.value).toBe(completeCode);
    expect(database.detectRule).not.toHaveBeenCalled();
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
  });

  it('waits for first-use rules before parsing a complete Enter scan', async () => {
    useCompleteRule();
    let finishRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    await mount();
    await scan(completeCode);
    expect(database.getActiveRules).toHaveBeenCalledTimes(1);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    await act(async () => { finishRules([rule]); });
    await tick();
    expect(database.detectRule).toHaveBeenCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
    expect(feedbackError).not.toHaveBeenCalled();
  });

  it('ignores a delayed Enter from a different QR without cancelling the current timer', async () => {
    useCompleteRule();
    await mount();
    await act(async () => {
      scanner().props.onChangeText(completeCode);
      scanner().props.onSubmitEditing({ nativeEvent: { text: 'Other/LOT/100' } });
    });
    expect(scanner().props.value).toBe(completeCode);
    expect(database.detectRule).not.toHaveBeenCalled();
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledWith(completeCode, [rule]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });
});

it('does not enable scanning or overwrite a draft when restoration fails', async () => {
  jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('disk read failed'));
  await mount();
  expect(scanner().props.editable).toBe(false);
  await scan();
  expect(AsyncStorage.multiSet).not.toHaveBeenCalled();
  await refresh();
  expect(scanner().props.editable).toBe(true);
});

it.each(['read error', 'binding conflict'])('keeps an inbound draft reviewable after a %s and recovers on refresh', async failure => {
  const records = [{ id: 'saved-scan', model: 'Model A', batch: '', quantity: 100, scanTime: '', rawContent: 'Model A/100' }];
  await AsyncStorage.setItem(draftKey, JSON.stringify(records));
  await AsyncStorage.setItem(draftKey.replace('scan_records', 'pending_data'), JSON.stringify({
    inboundNo: no, warehouseId: warehouse.id, accountKey: account.key,
  }));
  const { InventoryBindingConflictError } = jest.requireActual<typeof database>('@/utils/database');
  jest.mocked(database.getInventoryCodeByModel).mockRejectedValueOnce(failure === 'binding conflict'
    ? new InventoryBindingConflictError('V1') : new Error('NativeDatabase.getFirstAsync failed'));

  await mount();
  expect(scanner().props.editable).toBe(false);
  const hasDraftRecord = () => root!.root.findAllByType(FlatList).some(list =>
    list.props.data?.some((item: { records?: { id: string }[]; scannedRecords?: { id: string }[] }) =>
      (item.records || item.scannedRecords)?.some(record => record.id === 'saved-scan'))
  );
  expect(hasDraftRecord()).toBe(true);
  expect(await AsyncStorage.getItem(draftKey)).toBe(JSON.stringify(records));

  await refresh();
  expect(scanner().props.editable).toBe(true);
  expect(hasDraftRecord()).toBe(true);
});

it('preserves corrupt drafts and requires recovery', async () => {
  await AsyncStorage.setItem(draftKey, '{invalid');
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try { await mount(); } finally { log.mockRestore(); }
  expect(scanner().props.editable).toBe(false);
  await scan();
  expect(await AsyncStorage.getItem(draftKey)).toBe('{invalid');
});

it('distinguishes an inbound cached voucher from a successful live refresh', async () => {
  jest.mocked(erp.loadCachedPurchaseReceiveVoucher).mockResolvedValueOnce({
    data: voucher(), cachedAt: new Date().toISOString(),
  });
  await mount();
  expect(erp.fetchPurchaseReceiveVoucher).not.toHaveBeenCalled();
  expect(erpConnectionStatus()).toBe('cached');
  expect(scanner().props.editable).toBe(true);

  let completeRefresh!: (result: erp.PurchaseReceiveVoucher) => void;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockImplementationOnce(() => new Promise(resolve => {
    completeRefresh = resolve;
  }));
  await refresh();
  expect(erpConnectionStatus()).toBe('checking');
  await act(async () => { completeRefresh(voucher()); });
  expect(erpConnectionStatus()).toBe('verified');
});

it('revokes ERP verification on failure instead of allowing local-only completion', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  await scan();
  const submit = complete().props.onPress;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockRejectedValueOnce(new Error('ERP unavailable'));
  await refresh();
  expect(erpConnectionStatus()).toBe('failed');
  expect(complete().props.disabled).toBe(true);
  await act(async () => { await submit(); });
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  await refresh();
  expect(erpConnectionStatus()).toBe('verified');
  expect(complete().props.disabled).toBe(false);
});

it('keeps the pending receipt checkbox and model expansion independent after a failed ERP refresh', async () => {
  await mount();
  await scan();
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockRejectedValueOnce(new Error('ERP unavailable'));
  await refresh();

  const list = root!.root.findByType(FlatList);
  const checkbox = () => list.findAllByType(AppPressable).find(node => node.props.accessibilityRole === 'checkbox')!;
  const modelButton = () => list.findAllByType(AppPressable).find(node =>
    typeof node.props.onPress === 'function' && node.findAllByType(motion.MotionChevron).length > 0
  )!;
  const expanded = () => list.findByType(motion.MotionCollapse).props.open;
  expect(StyleSheet.flatten(checkbox().props.style)).toMatchObject({ width: 48, minHeight: 48 });
  expect(checkbox().props.accessibilityLabel).toBe('确认入库 Model A');
  expect(checkbox().props.accessibilityState.checked).toBe(false);
  expect(expanded()).toBe(false);

  await act(async () => { checkbox().props.onPress(); });
  expect(checkbox().props.accessibilityState.checked).toBe(true);
  expect(expanded()).toBe(false);
  await act(async () => { modelButton().props.onPress(); });
  expect(expanded()).toBe(true);
  expect(checkbox().props.accessibilityState.checked).toBe(true);
  await act(async () => { checkbox().props.onPress(); });
  expect(checkbox().props.accessibilityState.checked).toBe(false);
  expect(expanded()).toBe(true);
});

it('announces the last inbound pack only after all five codes and their full quantities are stored', async () => {
  const base = voucher(100);
  const lines = ['A', 'B', 'C', 'D', 'E', 'e'].map(inventoryCode => ({
    ...base.lines[0], inventoryCode, specification: `Model ${inventoryCode.toUpperCase()}`,
  }));
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue({ ...base, lines });
  await mount();
  for (const code of ['C', 'B', 'A', 'D', 'E']) {
    const model = `Model ${code}`;
    jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model, quantity: '100' }, customFields: {} });
    jest.mocked(database.getInventoryCodeByModel).mockResolvedValue(code);
    await scan(`${model}/100`);
  }
  expect(complete().props.label).toBe('保存本次入库');
  expect(feedbackSuccess).toHaveBeenCalledTimes(5);
  expect(feedbackInboundScanComplete).not.toHaveBeenCalled();

  let finishWrite!: () => void;
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
  await scan('Model E/100');
  expect(feedbackInboundScanComplete).not.toHaveBeenCalled();
  await act(async () => { finishWrite(); });
  await tick();
  expect(complete().props.label).toBe('完成入库');
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(5);
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();

  await scan('Model E/100');
  expect(feedbackOverQuantity).toHaveBeenCalledTimes(1);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(5);
});

it('keeps a restored complete inbound draft silent and announces a new completion after deletion and rescan', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  await scan();
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  await refresh();
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  const list = root!.root.findByType(FlatList);
  await act(async () => { list.findAllByType(AppPressable)[0].props.onPress(); });
  const detail = list.findAllByType(TouchableOpacity).find(item => item.props.onLongPress);
  await act(async () => { detail!.props.onLongPress(); });
  await act(async () => { jest.mocked(useCustomAlert().showConfirm).mock.lastCall![2](); });
  await tick();
  expect(feedbackDeleted).toHaveBeenCalledTimes(1);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  await scan();
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
});

it('waits for durable storage and rejects completion/clear during queued scanning', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(300));
  await mount();
  await scan();
  let resolveWrite!: () => void;
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(() => new Promise(resolve => { resolveWrite = resolve; }));
  await scan();
  await scan();
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  await act(async () => { await complete().props.onPress(); });
  await act(async () => {
    root!.root.findAllByType(UiToolbarButton).find(button => button.props.icon === 'trash-2')!.props.onPress();
    jest.mocked(useCustomAlert().showConfirm).mock.calls.at(-1)![2]();
  });
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  expect(AsyncStorage.multiRemove).not.toHaveBeenCalled();
  await act(async () => { resolveWrite(); });
  await tick();
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(complete().props.disabled).toBe(false);
});

it('retains failed and queued inbound scans until an explicit retry saves them in order', async () => {
  const saved = 'Model A/SAVED/100';
  const first = 'Model A/FIRST/100';
  const second = 'Model A/SECOND/100';
  const third = 'Model A/THIRD/100';
  const late = 'Model A/LATE/100';
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(500));
  await mount();
  await scan(saved);
  const savedDraft = await AsyncStorage.getItem(draftKey);
  let rejectWrite!: (error: Error) => void;
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectWrite = reject; }));
  await scan(first);
  await scan(second);
  await scan(third);
  await act(async () => { rejectWrite(new Error('disk full')); });
  await tick();

  expect(feedbackError).toHaveBeenCalledWith('draftUnconfirmed');
  expect(scanner().props).toMatchObject({
    placeholder: '待保存 3 条，点右侧重试', statusLabel: '暂存未确认 · 待保存 3 条', actionIcon: 'rotate-cw',
  });
  expect(scanner().props.editable).toBe(true);
  expect(scanner().props.actionLabel).toBe('重试保存扫码');
  await scan(late);
  expect(scanner().props.placeholder).toBe('待保存 4 条，点右侧重试');
  expect(database.detectRule).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(draftKey)).toBe(savedDraft);

  const header = root!.root.findByType(UiPageHeader);
  const clear = root!.root.findAllByType(UiToolbarButton).find(button => button.props.icon === 'trash-2')!;
  expect(header.props.rightDisabled).toBe(true);
  expect(clear.props.disabled).toBe(true);
  expect(complete().props.disabled).toBe(true);
  await refresh();
  await act(async () => { header.props.onBack(); });
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenCalledTimes(1);
  expect(useSafeRouter().back).not.toHaveBeenCalled();

  jest.mocked(AsyncStorage.multiSet).mockRejectedValueOnce(new Error('disk still full'));
  await act(async () => { scanner().props.onActionPress(); });
  await tick();
  expect(scanner().props.placeholder).toBe('待保存 4 条，点右侧重试');
  expect(database.detectRule).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(draftKey)).toBe(savedDraft);

  await act(async () => { scanner().props.onActionPress(); });
  await tick();
  expect(jest.mocked(database.detectRule).mock.calls.map(([code]) => code)).toEqual([saved, first, second, third, late]);
  const writes = jest.mocked(AsyncStorage.multiSet).mock.calls;
  expect(writes[2]).toEqual(writes[1]);
  expect(writes[3]).toEqual(writes[1]);
  const draft = JSON.parse((await AsyncStorage.getItem(draftKey))!) as { id: string; rawContent: string; quantity: number }[];
  expect(draft.map(record => record.rawContent)).toEqual([late, third, second, first, saved]);
  expect(new Set(draft.map(record => record.id)).size).toBe(5);
  expect(draft.reduce((sum, record) => sum + record.quantity, 0)).toBe(500);
  expect(feedbackSuccess).toHaveBeenCalledTimes(4);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(scanner().props.actionLabel).toBe('提交入库扫码内容');
  expect(complete().props.disabled).toBe(false);
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
});

it.each([100, 300])('counts the last unconfirmed inbound pack only on retry after refocus (required=%i)', async required => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  jest.mocked(AsyncStorage.multiSet).mockImplementationOnce(async entries => {
    for (const [key, value] of entries) {
      if (key === draftKey) await AsyncStorage.setItem(key, value);
    }
    throw new Error('draft metadata write failed');
  });
  await scan();
  const partialDraft = await AsyncStorage.getItem(draftKey);
  expect(partialDraft).not.toBeNull();
  expect(complete()).toBeUndefined();
  expect(feedbackError).toHaveBeenCalledWith('draftUnconfirmed');
  expect(feedbackInboundScanComplete).not.toHaveBeenCalled();
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(required));

  await act(async () => {
    mockInboundScreenFocused = false;
    root!.update(<InboundScreen />);
  });
  await act(async () => {
    mockInboundScreenFocused = true;
    root!.update(<InboundScreen />);
  });
  await tick();
  expect(scanner().props.actionLabel).toBe('重试保存扫码');
  expect(complete()).toBeUndefined();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackInboundScanComplete).not.toHaveBeenCalled();

  await act(async () => { scanner().props.onActionPress(); });
  await tick();
  expect(await AsyncStorage.getItem(draftKey)).toBe(partialDraft);
  expect(database.generateId).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(required === 100 ? 0 : 1);
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(required === 100 ? 1 : 0);
  expect(complete().props.disabled).toBe(false);
});

it('revalidates quantities with the selected account and blocks stale completion', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  await scan();
  let completeVerification!: (result: erp.PurchaseReceiveVoucher) => void;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockImplementationOnce(() => new Promise(resolve => {
    completeVerification = resolve;
  }));
  let submit!: Promise<void>;
  await act(async () => { submit = complete().props.onPress(); });
  expect(erpConnectionStatus()).toBe('checking');
  await act(async () => { completeVerification(voucher(200)); await submit; });
  expect(erpConnectionStatus()).toBe('verified');
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenLastCalledWith(account, no, { bypassCache: true });
  expect(complete().props.disabled).toBe(false);
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith('本单尚未扫齐', expect.any(String), expect.any(Array), 'warning');
  expect(feedbackWarning).toHaveBeenCalledWith('inboundNoLongerComplete');
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
});

it.each(['珠海极海半导体有限公司', '珠海领芯科技有限公司'])(
  'scans, restores and completes %s M-code receipts using the single existing binding', async supplier => {
    const incoming = erp.mapPurchaseReceiveVoucher(account, {
      Code: no, Partner: { Name: supplier }, Warehouse: { Name: warehouse.name },
      VoucherState: { Code: '00', Name: '未审' },
      RDRecordDetails: [{ Inventory: { Code: 'IC.M0000255.00', Specification: 'Model A' }, Quantity: 100 }],
    });
    jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(incoming);
    jest.mocked(database.getInventoryCodeByModel).mockResolvedValue('IC.00000255.00');
    jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
      model: 'Model A', version: 'V1', quantity: '100', batch: 'LOT-01', productionDate: '2617', traceNo: 'TRACE-01',
    }, customFields: {} });
    await mount();
    await scan();
    expect(database.getInventoryCodeByModel).toHaveBeenCalledWith('Model A', 'V1');
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
    expect(complete().props.disabled).toBe(false);
    await act(async () => { root!.unmount(); });
    root = undefined;
    await mount();
    expect(complete().props.disabled).toBe(false);
    expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
    await act(async () => { await complete().props.onPress(); });
    expect(database.addInboundRecordsBatch).toHaveBeenCalledWith([expect.objectContaining({
      erp_account_key: account.key, inventory_code: 'IC.00000255.00', quantity: 100,
      batch: 'LOT-01', productionDate: '2617', traceNo: 'TRACE-01', version: 'V1',
    })], { completionStatus: 'complete', expectedSavedIds: [] });
    expect(feedbackInboundComplete).toHaveBeenCalledTimes(1);
    expect(incoming.lines[0].inventoryCode).toBe('IC.M0000255.00');
  }
);

it('blocks completion when a refreshed M-code receipt changes to an ineligible supplier', async () => {
  const incoming = { ...voucher(100), partnerName: '珠海极海半导体有限公司' };
  incoming.lines[0].inventoryCode = 'IC.M0000255.00';
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(incoming);
  jest.mocked(database.getInventoryCodeByModel).mockResolvedValue('IC.00000255.00');
  await mount();
  await scan();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue({ ...incoming, partnerName: '其他供应商' });
  await act(async () => { await complete().props.onPress(); });
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('不在ERP单内'), 'error');
});

it('keeps removed ERP lines visible and blocks completion after refresh', async () => {
  await mount();
  await scan();
  const updated = voucher(100);
  updated.lines[0].inventoryCode = 'B';
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(updated);
  await refresh();
  expect(root!.root.findAllByType(Text).some(node =>
    Array.isArray(node.props.children) && node.props.children.includes('已不在本单'))).toBe(true);
  expect(complete().props.disabled).toBe(true);
});

it('locks scanning while saving and commits once when confirmation is tapped twice', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await mount();
  await scan();
  let resolveVoucher!: (value: erp.PurchaseReceiveVoucher) => void;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockImplementationOnce(() => new Promise(resolve => { resolveVoucher = resolve; }));
  let save!: Promise<void>;
  await act(async () => {
    const submit = complete().props.onPress;
    save = submit();
    await submit();
  });
  expect(scanner().props.editable).toBe(false);
  await scan();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  const removalGuard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  expect(removalGuard.mock.calls.at(-1)[0]).toBe(true);
  mockNavigation.dispatch.mockImplementationOnce(() => {
    expect(removalGuard.mock.calls.at(-1)[0]).toBe(false);
  });
  await act(async () => { resolveVoucher(voucher(100)); await save; });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(database.addInboundRecordsBatch).toHaveBeenCalledTimes(1);
  expect(database.addInboundRecordsBatch).toHaveBeenCalledWith([expect.objectContaining({
    warehouse_id: 'W1', inbound_no: no, quantity: 100, inventory_code: 'A',
  })], { completionStatus: 'complete', expectedSavedIds: [] });
  expect(feedbackInboundComplete).toHaveBeenCalledTimes(1);
  expect(await AsyncStorage.getItem(draftKey)).toBeNull();
});

async function mountList() {
  AppState.currentState = 'active';
  await act(async () => { root = TestRenderer.create(<PurchaseReceiveScreen />); });
  await tick();
}
async function switchAccount() {
  const other = ERP_ACCOUNTS.find(item => item.key !== account.key)!;
  await act(async () => {
    root!.root.findAllByType(TouchableOpacity).find(node =>
      node.findAllByType(Text).some(text => text.props.children === other.name))!.props.onPress();
  });
  await tick();
}

it('auto-submits a two-digit Shanghai receipt without needing Enter', async () => {
  await mountList();
  await act(async () => { scanner().props.onChangeText(no); });
  await tick();
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenCalledWith(account, no, { bypassCache: true });
  expect(feedbackInboundStart).toHaveBeenCalledTimes(1);
  expect(useSafeRouter().push).toHaveBeenCalledWith('/inbound', { accountKey: account.key, voucherCode: no });
});

it('keeps the purchase scanner keyboard hidden and clears failed scans before the next same-event Enter', async () => {
  await mountList();
  expect(scanner().props.showSoftInputOnFocus).toBe(false);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockRejectedValueOnce(new Error('Not found'));
  await act(async () => {
    const props = scanner().props;
    props.onChangeText('II-2026-09-06-99');
    props.onSubmitEditing();
    props.onSubmitEditing();
  });
  await tick();
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenCalledTimes(1);
  expect(scanner().props.value).toBe('');
  expect(feedbackError).toHaveBeenCalledTimes(1);
  expect(feedbackError).toHaveBeenCalledWith('orderUnavailable');
  expect(feedbackInboundStart).not.toHaveBeenCalled();
  expect(useSafeRouter().push).not.toHaveBeenCalled();
  await act(async () => {
    const props = scanner().props;
    props.onChangeText(no);
    props.onSubmitEditing();
    props.onSubmitEditing();
  });
  await tick();
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenCalledTimes(2);
  expect(erp.fetchPurchaseReceiveVoucher).toHaveBeenLastCalledWith(account, no, { bypassCache: true });
  expect(feedbackInboundStart).toHaveBeenCalledTimes(1);
  expect(useSafeRouter().push).toHaveBeenCalledTimes(1);
  expect(scanner().props.value).toBe('');
});

it('cancels pending auto-submit and old detail results when switching accounts', async () => {
  await mountList();
  await act(async () => { scanner().props.onChangeText(no); });
  await switchAccount();
  expect(erp.fetchPurchaseReceiveVoucher).not.toHaveBeenCalled();
  const otherNo = `${no}1`;
  let resolveDetail!: (data: erp.PurchaseReceiveVoucher) => void;
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockImplementationOnce(() => new Promise(resolve => { resolveDetail = resolve; }));
  await act(async () => { scanner().props.onChangeText(otherNo); });
  await tick();
  await act(async () => { root!.unmount(); });
  root = undefined;
  await act(async () => { resolveDetail(voucher()); });
  expect(feedbackInboundStart).not.toHaveBeenCalled();
  expect(feedbackError).not.toHaveBeenCalled();
  expect(useSafeRouter().push).not.toHaveBeenCalled();
});

it('checks the daily pending list on resume and polls only local statuses while foreground and idle', async () => {
  const listener = jest.spyOn(AppState, 'addEventListener');
  const previousState = AppState.currentState;
  AppState.currentState = 'active';
  await mountList();
  const callback = listener.mock.calls.find(([event]) => event === 'change')![1];
  expect(erp.revalidatePendingPurchaseReceives).toHaveBeenCalledTimes(1);
  await act(async () => { callback('background'); });
  await tick(60_000);
  expect(erp.revalidatePendingPurchaseReceives).toHaveBeenCalledTimes(1);
  await act(async () => { callback('active'); });
  await tick();
  expect(erp.revalidatePendingPurchaseReceives).toHaveBeenCalledTimes(2);
  await tick(30_000);
  expect(erp.revalidatePendingPurchaseReceives).toHaveBeenCalledTimes(2);
  expect(erp.fetchPurchaseReceiveVoucherStatuses).toHaveBeenCalledTimes(3);
  await act(async () => { scanner().props.onChangeText('II-'); });
  await tick(30_000);
  expect(erp.revalidatePendingPurchaseReceives).toHaveBeenCalledTimes(2);
  expect(erp.fetchPurchaseReceiveVoucherStatuses).toHaveBeenCalledTimes(3);
  AppState.currentState = previousState;
  listener.mockRestore();
});


it('saves a partial receipt only after confirmation and speaks the partial outcome', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(200));
  await mount();
  await scan();
  expect(complete().props.disabled).toBe(false);
  expect(complete().props.label).toBe('保存本次入库');
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(feedbackInboundScanComplete).not.toHaveBeenCalled();
  await act(async () => { complete().props.onPress(); });
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  expect(database.addInboundRecordsBatch).not.toHaveBeenCalled();
  const buttons = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!;
  expect(buttons.map(button => button.text)).toEqual(['继续扫码', '保存本次入库']);
  await act(async () => { await buttons[1].onPress!(); });
  expect(database.addInboundRecordsBatch).toHaveBeenCalledWith(expect.any(Array), { completionStatus: 'partial', expectedSavedIds: [] });
  expect(feedbackInboundComplete).toHaveBeenCalledTimes(1);
  expect(feedbackInboundComplete).toHaveBeenCalledWith(false);
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
});

it('resumes saved quantity, exports the full cumulative receipt and only saves new rows', async () => {
  const previous = { id: 'previous-package', inbound_no: no, warehouse_id: warehouse.id,
    warehouse_name: warehouse.name, erp_account_key: account.key, inventory_code: 'A', scan_model: 'Model A',
    batch: 'B', quantity: 60, in_date: '2026-10-31', created_at: '', traceNo: 'PREVIOUS-TRACE', completion_status: 'partial' as const };
  jest.mocked(database.getInboundRecordsByNo).mockResolvedValue([previous]);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '40', traceNo: 'NEW-TRACE' }, customFields: {} });
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  jest.mocked(syncExcelToComputer).mockResolvedValue({ success: true, fileName: 'receipt.xlsx' });
  await mount();
  await scan();
  expect(complete().props.label).toBe('完成入库');
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  await act(async () => { await complete().props.onPress(); });
  expect(database.addInboundRecordsBatch).toHaveBeenCalledWith([expect.objectContaining({ quantity: 40, traceNo: 'NEW-TRACE' })],
    { completionStatus: 'complete', expectedSavedIds: [previous.id] });
  expect(feedbackInboundComplete).toHaveBeenCalledWith(true);
  const exported = JSON.stringify(jest.mocked(syncExcelToComputer).mock.calls.at(-1)![0]);
  expect(exported).toContain('PREVIOUS-TRACE');
  expect(exported).toContain('NEW-TRACE');
  expect(jest.mocked(syncExcelToComputer).mock.calls.at(-1)?.[7]).toMatchObject({
    inboundArchiveId: 'inbound-1', inboundArchiveRevision: 2,
  });
});

it('saves inbound locally and warns without sending a file when the helper port field is missing', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1' }));
  await mount();
  await scan();
  await act(async () => { await complete().props.onPress(); });
  expect(database.addInboundRecordsBatch).toHaveBeenCalledTimes(1);
  expect(syncExcelToComputer).not.toHaveBeenCalled();
  expect(feedbackWarning).toHaveBeenCalledWith('savedPendingSync');
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
});

it('warns about local receipt failure after a completed inbound file reached the computer', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  jest.mocked(syncExcelToComputer).mockResolvedValueOnce({ success: true, fileName: 'accepted.xlsx' });
  jest.mocked(database.updateInboundDocumentSyncStatus).mockRejectedValueOnce(new Error('storage busy'));
  await mount();
  await scan();
  await act(async () => { await complete().props.onPress(); });
  expect(database.addInboundRecordsBatch).toHaveBeenCalledTimes(1);
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith('入库已保存', expect.stringContaining('电脑已接收文件'), expect.any(Array), 'warning');
  expect(feedbackWarning).toHaveBeenCalledWith('savedNeedsReview');
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
});

it.each([[100, 'savedPendingSync'], [200, 'inboundPartialPendingSync']] as const)(
  'announces a saved receipt with pending sync once for ERP quantity %i', async (quantity, event) => {
    jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(quantity));
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
    jest.mocked(syncExcelToComputer).mockResolvedValueOnce({ success: false, message: 'offline' });
    await mount();
    await scan();
    await act(async () => { await complete().props.onPress(); });
    if (quantity > 100) {
      const buttons = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!;
      await act(async () => { await buttons[1].onPress!(); });
    }
    expect(database.addInboundRecordsBatch).toHaveBeenCalledTimes(1);
    expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
    expect(feedbackWarning).toHaveBeenCalledTimes(1);
    expect(feedbackWarning).toHaveBeenCalledWith(event);
    expect(feedbackInboundComplete).not.toHaveBeenCalled();
  }
);

it('reports failed inbound confirmation without repeating a scan notice on a successful save retry', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  jest.mocked(database.addInboundRecordsBatch).mockRejectedValueOnce(new Error('disk full'));
  await mount();
  await scan();
  await act(async () => { await complete().props.onPress(); });
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(feedbackError).toHaveBeenCalledWith('saveFailed');
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  await act(async () => { await complete().props.onPress(); });
  expect(feedbackInboundScanComplete).toHaveBeenCalledTimes(1);
  expect(feedbackInboundComplete).toHaveBeenCalledTimes(1);
  expect(feedbackInboundComplete).toHaveBeenCalledWith(true);
  expect(feedbackSuccess).not.toHaveBeenCalled();
});

it('does not announce success or leave when partial persistence fails', async () => {
  jest.mocked(database.addInboundRecordsBatch).mockRejectedValueOnce(new Error('disk full'));
  await mount();
  await scan();
  await act(async () => { complete().props.onPress(); });
  const buttons = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!;
  await act(async () => { await buttons[1].onPress!(); });
  expect(feedbackInboundComplete).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith('saveFailed');
  expect(useSafeRouter().back).not.toHaveBeenCalled();
  expect(complete().props.disabled).toBe(false);
});


it.each(['partial', 'complete', undefined] as const)('purchase lookup only reopens partial receipts (state=%s)', async status => {
  jest.mocked(database.getInboundDocumentSummaries).mockResolvedValue([{
    inbound_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    in_date: '', created_at: '', record_count: 1, model_count: 1, total_quantity: 60,
    sync_status: 'success', completion_status: status,
  }]);
  await mountList();
  await scan(no);
  if (status === 'partial') {
    expect(useSafeRouter().push).toHaveBeenCalledWith('/inbound', { accountKey: account.key, voucherCode: no });
    expect(feedbackInboundStart).toHaveBeenCalledTimes(1);
  } else {
    expect(useSafeRouter().push).not.toHaveBeenCalled();
    expect(feedbackInboundStart).not.toHaveBeenCalled();
    expect(feedbackError).toHaveBeenCalledWith('orderComplete');
  }
});

it('drops a previously committed package from stale draft recovery and retains only new scans', async () => {
  const previous = { id: 'previous-package', inbound_no: no, warehouse_id: warehouse.id,
    warehouse_name: warehouse.name, erp_account_key: account.key, inventory_code: 'A', scan_model: 'Model A',
    batch: '', quantity: 60, in_date: '', created_at: '', traceNo: 'PREVIOUS', completion_status: 'partial' as const };
  jest.mocked(database.getInboundRecordsByNo).mockResolvedValue([previous]);
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(100));
  await AsyncStorage.setItem(draftKey, JSON.stringify([{ id: previous.id, model: 'Model A', batch: '', quantity: 60, scanTime: '', rawContent: 'Model A/60', inventoryCode: 'A' }]));
  await AsyncStorage.setItem(draftKey.replace('scan_records', 'pending_data'), JSON.stringify({
    inboundNo: no, warehouseId: warehouse.id, accountKey: account.key,
  }));
  await mount();
  expect(root!.root.findAllByType(UiToolbarButton).filter(button => button.props.icon === 'check-circle')).toHaveLength(0);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '40' }, customFields: {} });
  await scan();
  await act(async () => { await complete().props.onPress(); });
  expect(database.addInboundRecordsBatch).toHaveBeenCalledWith([expect.objectContaining({ quantity: 40 })],
    { completionStatus: 'complete', expectedSavedIds: [previous.id] });
});

it.each(['missing voucher', 'loaded voucher'])('keeps the inbound list scroll owner, empty message and batching for a %s', async scenario => {
  if (scenario === 'missing voucher') mockInboundVoucherCode = '';
  await mount();
  const screen = root!.root.findByType('Screen' as never);
  expect(screen.props.disableAutoScroll).toBe(true);
  const list = screen.findByType(FlatList).props;
  expect(list.keyboardShouldPersistTaps).toBe('handled');
  if (scenario === 'missing voucher') {
    expect(list.ListEmptyComponent.props).toMatchObject({
      title: 'ERP单据加载失败', description: '请先从采购入库列表选择ERP单据',
    });
    expect(list).toMatchObject({ initialNumToRender: 12, maxToRenderPerBatch: 16, windowSize: 7 });
  } else {
    expect(list.ListEmptyComponent.props.title).toBe('ERP单据无明细');
    expect(list.initialNumToRender).toBeUndefined();
  }
});

it('keeps the work list from rendering for unsubmitted scanner text edits', async () => {
  await mount();
  const renderList = jest.spyOn(FlatList.prototype, 'render');
  try {
    for (const text of ['M', 'MO', 'MOD']) {
      await act(async () => { scanner().props.onChangeText(text); });
      expect(scanner().props.value).toBe(text);
    }
    expect(renderList).not.toHaveBeenCalled();
  } finally {
    renderList.mockRestore();
  }
});

it('keeps the inbound quantity labels and only shows empty details when expanded', async () => {
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue(voucher(300));
  await mount();
  const list = root!.root.findByType(FlatList);
  const text = () => list.findAllByType(Text).map(node => node.props.children).flat().join('');
  const toggle = () => list.findAllByType(AppPressable)[0].props.onPress();
  expect(text()).toContain('应入 300 / 已扫 0');
  expect(text()).toContain('剩余 300 · 待扫');
  expect(text()).not.toContain('尚未扫描本物料');
  await act(async () => { toggle(); });
  expect(text()).toContain('尚未扫描本物料');
  await act(async () => { toggle(); });
  await tick();
  expect(text()).not.toContain('尚未扫描本物料');
});

it('renders only the expanded ERP row when its sibling rows stay collapsed', async () => {
  const base = voucher();
  const lines = ['A', 'B', 'C'].map(inventoryCode => ({
    ...base.lines[0], inventoryCode, specification: `Model ${inventoryCode}`,
  }));
  jest.mocked(erp.fetchPurchaseReceiveVoucher).mockResolvedValue({ ...base, lines });
  const chevron = jest.spyOn(motion, 'MotionChevron');
  try {
    await mount();
    const rowButtons = root!.root.findByType(FlatList).findAllByType(AppPressable);
    expect(rowButtons).toHaveLength(3);
    chevron.mockClear();
    await act(async () => { rowButtons[0].props.onPress(); });
    expect(chevron.mock.calls.map(([props]) => props.expanded)).toEqual([true]);
  } finally {
    chevron.mockRestore();
  }
});
