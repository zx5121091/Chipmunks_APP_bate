import TestRenderer, { act } from 'react-test-renderer';
import { BackHandler, FlatList, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import InventoryScreen from '../index';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalActions } from '@/components/AppModalActions';
import { MotionSurface } from '@/components/AppMotion';
import { feedbackAccountSwitched, feedbackSuccess, feedbackError, feedbackWarning, feedbackInventoryComplete, feedbackQuantityUpdated } from '@/utils/feedback';
import { addInventoryCheckRecordsBatch, detectRule, generateCheckNo, generateId, getActiveRules, getExistingInventoryCheckRecordIds, getInternalLabelSpecifications, getInventoryBindingByCode, getInventoryCodeByModel, getInventorySupplierById, requireActiveInternalLabel, updateInventoryCheckDocumentSyncStatus, type QRCodeRule } from '@/utils/database';
import { buildInternalLabel, internalLabelPackageKey, parseInternalLabel } from '@/utils/internalLabelCode';
import { fetchCurrentStockByInventoryCode } from '@/utils/erpCurrentStock';
import { shouldWaitForQRCodeContinuation } from '@/utils/qrcodeParser';
import { reconcileInventoryRecords } from '@/utils/inventoryReconciliation';
import { syncExcelToComputer } from '@/utils/excel';
import { STORAGE_KEYS } from '@/constants/config';

const mockToast = jest.fn();
const mockAlert = { showToast: mockToast, visible: false, showConfirm: jest.fn(), showAlert: jest.fn() };
const mockScannerFocus = jest.fn();
const mockScannerClear = jest.fn();
const mockShowScanRejection = jest.fn();
const mockRouter = { back: jest.fn() };
const mockNavigation = { dispatch: jest.fn() };
let mockFocusCallback: () => (() => void) | void;
let mockFocusCleanup: (() => void) | void;
let mockPreventRemove = false;
const popAction = { type: 'POP', target: 'warehouse-stack', payload: { count: 1 } };
type RemovalEvent = { data: { action: typeof popAction } };
let mockBlockedRouteRemove: (event: RemovalEvent) => void;
let mockHardwareBack: () => boolean | null | undefined;
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/utils/portableSettings', () => require('@/utils/testing/portableSettingsFixture').portableSettingsFixture);
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation, useFocusEffect: (callback: () => (() => void) | void) => require('react').useEffect(() => {
  mockFocusCallback = callback;
  const cleanup = callback();
  mockFocusCleanup = cleanup;
  return () => { cleanup?.(); };
}, [callback]) }));
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: (prevent: boolean, callback: (event: RemovalEvent) => void) => {
  mockPreventRemove = prevent;
  mockBlockedRouteRemove = callback;
} }));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('@/hooks/useTheme', () => {
  const { Colors } = require('@/constants/theme');
  return { useTheme: () => ({ theme: Colors.light, isDark: false }) };
});
jest.mock('../styles', () => ({ createStyles: () => ({}) }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/WarehouseScanInput', () => {
  const React = require('react') as typeof import('react');
  return { WarehouseScanInput: (props: import('@/components/WarehouseScanInput').WarehouseScanInputProps) => {
    React.useImperativeHandle(props.inputRef, () => ({
      focus: mockScannerFocus, clear: mockScannerClear, showRejection: mockShowScanRejection,
    }));
    return React.createElement('ScanInput', props);
  } };
});
jest.mock('@/components/CustomAlert', () => ({ useCustomAlert: () => ({ ...mockAlert }) }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AggregatedRecordItem', () => ({ AggregatedRecordItem: 'Record' }));
jest.mock('@/components/UiRedesign', () => ({ UiPageHeader: 'Header', UiSafeBottomBar: 'Bottom', UiToolbarButton: 'Toolbar', UiWorkflowSummary: 'Summary' }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/utils/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('@/utils/excel', () => ({ syncExcelToComputer: jest.fn(), formatSyncErrorMessage: (text: string) => text }));
jest.mock('@/utils/inventoryReconciliation', () => ({ reconcileInventoryRecords: jest.fn(), getInventoryCodeLookupKey: (text: string) => text }));
jest.mock('@/utils/erpCurrentStock', () => ({ fetchCurrentStockByInventoryCode: jest.fn() }));
jest.mock('@/utils/qrcodeParser', () => ({ recoverConfirmedScannerContent: (code: string) => code, isQRCode: () => true, shouldWaitForQRCodeContinuation: jest.fn(() => false) }));
jest.mock('@/utils/feedback', () => ({
  feedbackAccountSwitched: jest.fn(),
  feedbackSuccess: jest.fn(), feedbackError: jest.fn(), feedbackWarning: jest.fn(), feedbackClear: jest.fn(),
  feedbackClearFailed: jest.fn(), feedbackDuplicate: jest.fn(), feedbackQuantityUpdated: jest.fn(), feedbackInventoryComplete: jest.fn(),
  feedbackNotBound: jest.fn(), feedbackDeleted: jest.fn(),
}));
jest.mock('@/utils/database', () => ({
  QRCodeRuleConflictError: jest.requireActual('@/utils/database').QRCodeRuleConflictError,
  getActiveRules: jest.fn(async () => [{}]), detectRule: jest.fn(async () => ({ id: 'R', name: '规则' })),
  parseWithRule: (code: string) => ({ standardFields: { model: 'MODEL', quantity: '10', traceNo: code }, customFields: {} }),
  getInventoryCodeByModel: jest.fn(async () => 'INV'), generateId: jest.fn(() => 'record-1'),
  getInventorySupplierById: jest.fn(), getInventoryBindingByCode: jest.fn(),
  requireActiveInternalLabel: jest.fn(),
  getExistingInventoryCheckRecordIds: jest.fn(),
  getInternalLabelSpecifications: jest.fn(async () => new Map()),
  getInventoryCheckArchiveSnapshot: jest.fn(async () => ({ inventoryArchiveId: 'archive-1', inventoryArchiveRevision: 1 })),
  addInventoryCheckRecordsBatch: jest.fn(), generateCheckNo: jest.fn(), updateInventoryCheckDocumentSyncStatus: jest.fn(),
}));

const DRAFT_KEY = 'inventory_check_records_by_erp_account_v1';
const SCOPE = 'shanghai-chipmunk::erp-account:shanghai-chipmunk';
const supplierRule: QRCodeRule = {
  id: 'R', name: '规则', description: '', separator: '/', fieldOrder: ['model', 'quantity', 'traceNo'],
  supplierId: 'SUPPLIER-A', isActive: true, created_at: '', updated_at: '',
};
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};
let root: TestRenderer.ReactTestRenderer;
const scanner = () => root.root.findByType('ScanInput' as never).props;
const scan = async (code = 'MODEL/10/TRACE') => {
  await act(async () => { scanner().onChangeText(code); });
  await act(async () => { scanner().onSubmitEditing(); });
};
const records = () => root.root.findByType(FlatList).props.data;
const modalCard = (title: string) => root.root.findAllByType(AppModalCard).find(card => card.props.title === title);
const expectScanCounts = (models: number, pieces: number) => {
  const label = `${models} 个型号`;
  expect(root.root.findAllByType(Text).map(node => node.props.children)).toContain(`${label} / ${pieces} 件`);
  expect(root.root.findByType('Summary' as never).props.items).toContainEqual(
    expect.objectContaining({ label: '本次盘点', value: label }),
  );
};

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  jest.clearAllMocks();
  jest.mocked(getInventorySupplierById).mockReset().mockResolvedValue({ id: 'SUPPLIER-A', name: '供应商A', binding_count: 1, created_at: '' });
  jest.mocked(getInventoryBindingByCode).mockReset().mockResolvedValue({ id: 'B', scan_model: 'MODEL', inventory_code: 'INV', supplier: '供应商A', created_at: '' });
  mockPreventRemove = false;
  jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, callback) => {
    mockHardwareBack = callback;
    return { remove: jest.fn() };
  });
  jest.mocked(reconcileInventoryRecords).mockReset().mockResolvedValue({
    differenceRows: [], erpQuantityByInventoryCode: new Map([['INV', 10]]), queryCount: 1, batchCount: 1,
  });
  jest.mocked(generateCheckNo).mockReset().mockResolvedValue('CHECK-1');
  jest.mocked(addInventoryCheckRecordsBatch).mockReset().mockResolvedValue({ ids: ['record-1'], checkNo: 'CHECK-1', reusedExisting: false });
  jest.mocked(getExistingInventoryCheckRecordIds).mockReset().mockResolvedValue(new Set());
  jest.mocked(requireActiveInternalLabel).mockReset();
  jest.mocked(fetchCurrentStockByInventoryCode).mockReset();
  jest.mocked(updateInventoryCheckDocumentSyncStatus).mockReset().mockResolvedValue(undefined);
  jest.mocked(syncExcelToComputer).mockReset().mockResolvedValue({ success: true, fileName: '盘点.xlsx' });
  jest.mocked(shouldWaitForQRCodeContinuation).mockReturnValue(false);
  await AsyncStorage.clear();
});

const openSaveConfirmation = async () => {
  await act(async () => {
    root.root.findAllByType('Toolbar' as never).find(button => button.props.label === '完成盘点')!.props.onPress();
  });
};

it('preserves the conflicting pack and following scans across rule configuration and repeated retries', async () => {
  const { QRCodeRuleConflictError } = jest.requireActual('@/utils/database');
  const conflict = new QRCodeRuleConflictError(['甲', '乙']);
  let reject!: (reason: Error) => void;
  jest.mocked(detectRule).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }))
    .mockRejectedValueOnce(conflict);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('A/10/FIRST');
  await scan('B/10/NEXT');
  await act(async () => { reject(conflict); });
  await act(async () => { await jest.advanceTimersByTimeAsync(20); });
  expect(scanner()).toMatchObject({
    placeholder: '规则冲突，待处理 2 条', actionIcon: 'play', actionLabel: '继续处理待扫码队列',
  });
  expect(mockPreventRemove).toBe(true);
  expect(modalCard('完成盘点')).toBeUndefined();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  await act(async () => { scanner().onActionPress(); });
  expect(mockAlert.showAlert).toHaveBeenCalledTimes(2);
  await act(async () => { scanner().onActionPress(); });
  await act(async () => { await jest.advanceTimersByTimeAsync(20); });
  expect(jest.mocked(detectRule).mock.calls.map(([code]) => code)).toEqual(['A/10/FIRST','A/10/FIRST','A/10/FIRST','B/10/NEXT']);
  expect(scanner().actionIcon).toBeUndefined();
  expect(scanner().actionLabel).toBe('提交盘点扫码内容');
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toHaveLength(2);
});
it('requires a new clear confirmation after another pack enters the draft', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('A/10/FIRST');
  await act(async () => {
    root.root.findAllByType('Toolbar' as never).find(button => button.props.label === '清空盘点')!.props.onPress();
  });
  const [, description, confirm] = mockAlert.showConfirm.mock.calls[0];
  expect(description).toContain('1 条盘点暂存');
  await scan('B/10/SECOND');
  await act(async () => { confirm(); });
  expect(mockToast).toHaveBeenCalledWith('盘点暂存已变化，请重新核对后清空', 'warning');
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toHaveLength(2);
});

const confirmSave = async () => {
  await openSaveConfirmation();
  await act(async () => {
    modalCard('完成盘点')!.findByType(AppModalActions).props.onPrimaryPress();
    expect(mockHardwareBack()).toBe(true);
  });
};
const expectNavigationBlocked = async () => {
  expect(mockPreventRemove).toBe(true);
  await act(async () => {
    expect(mockHardwareBack()).toBe(true);
    root.root.findByType('Header' as never).props.onBack();
    mockBlockedRouteRemove({ data: { action: popAction } });
  });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith('正在完成盘点，请稍候', 'warning');
};

it.each([
  ['share a stock code', 'INV-A', 1],
  ['use different stock codes', 'INV-B', 2],
  ['have no stock code in a legacy draft', undefined, 2],
] as const)('counts a restored model by how its versions %s', async (_description, secondCode, expectedCount) => {
  const firstCode = secondCode === undefined ? undefined : 'INV-A';
  const packages = [
    { model: 'MODEL-A', version: 'V1', batch: 'LOT-1', inventoryCode: firstCode },
    { model: 'MODEL-A', version: 'V1', batch: 'LOT-2', inventoryCode: firstCode },
    { model: 'MODEL-A', version: 'V2', batch: 'LOT-3', inventoryCode: secondCode },
  ];
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: packages.map((item, index) => ({
    ...item, id: `draft-${index}`, traceCode: `trace-${index}`, quantity: 10, scanTime: '2026-11-19',
  })) }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  expect(records()).toHaveLength(2);
  expectScanCounts(expectedCount, 3);
});

it('shows two models and ten pieces for six and four saved scans, then updates after deletion', async () => {
  const entries = Array.from({ length: 10 }, (_, index) => ({
    id: `draft-${index}`, traceCode: `trace-${index}`, scanTime: '2026-12-17',
    model: index < 6 ? 'A' : 'B', inventoryCode: index < 6 ? 'INV-A' : 'INV-B',
    quantity: 3000, sourceNo: 'BOX-1',
  }));
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: entries }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  expectScanCounts(2, 10);
  expect(records()).toHaveLength(2);
  const list = root.root.findByType(FlatList);
  const group = records().find((item: { model: string }) => item.model === 'A');
  const card = list.props.renderItem({ item: group });
  expect(card.props.subtitle).toBe('版本: - · 已扫 6 件');
  const other = records().find((item: { model: string }) => item.model === 'B');
  expect(list.props.renderItem({ item: other }).props.subtitle).toBe('版本: - · 已扫 4 件');
  const detail = card.props.renderDetail(group.records[0]);
  await act(async () => { detail.props.onLongPress(); });
  await act(async () => { mockAlert.showConfirm.mock.lastCall![2](); });
  expectScanCounts(2, 9);
  const updatedGroup = records().find((item: { model: string }) => item.model === 'A');
  expect(root.root.findByType(FlatList).props.renderItem({ item: updatedGroup }).props.subtitle)
    .toBe('版本: - · 已扫 5 件');
});

it('counts equal-quantity internal packs separately, groups by stock code and rejects a repeat scan', async () => {
  const specification = '川土微,CA-IS2062VW,集成隔离电源,CAN隔离器,独立逻辑电源,封装:SOIC16-WB';
  const codes = ['RES.A', 'RES.A', 'RES.B'].map((inventoryCode, index) => buildInternalLabel({
    inventoryCode, quantity: 10, packageId: `PACKAGEID00${index}`, revision: 1,
  }));
  jest.mocked(requireActiveInternalLabel).mockImplementation(async raw => ({
    ...parseInternalLabel(raw), accountKey: 'shanghai-chipmunk', warehouseCode: '001', warehouseName: '无锡总仓',
    inventoryName: '隔离芯片', specification,
  }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  for (const code of [...codes, codes[0]]) {
    await scan(code);
    await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  }
  expect(records()).toHaveLength(2);
  expect(records()).toEqual(expect.arrayContaining([
    expect.objectContaining({ model: specification, totalQuantity: 20, count: 2, records: expect.arrayContaining([
      expect.objectContaining({ inventoryCode: 'RES.A', model: '隔离芯片', internalSpecification: specification }),
    ]) }),
    expect.objectContaining({ model: specification, totalQuantity: 10, count: 1, records: expect.arrayContaining([
      expect.objectContaining({ inventoryCode: 'RES.B', model: '隔离芯片', internalSpecification: specification }),
    ]) }),
  ]));
  expectScanCounts(2, 3);
  const group = records()[0];
  const card = root.root.findByType(FlatList).props.renderItem({ item: group });
  expect(card.props.titleNumberOfLines).toBe(2);
  const detail = card.props.renderDetail(group.records[0]);
  expect(detail.props.children[0].props.children).toEqual(['规格型号: ', specification]);
  expect(detail.props.children[0].props.numberOfLines).toBeUndefined();
  expect(mockToast).toHaveBeenCalledWith('本盘点单已扫过此包装', 'warning');
  expect(mockShowScanRejection).toHaveBeenCalledTimes(1);
  expect(getInventoryCodeByModel).not.toHaveBeenCalled();
  expect(getInventorySupplierById).not.toHaveBeenCalled();
  expect(getInventoryBindingByCode).not.toHaveBeenCalled();
});

it.each(['no matching row', 'ERP offline'])('only announces a confirmed label mismatch (%s)', async outcome => {
  const packageId = 'PACKAGEID001';
  const code = buildInternalLabel({ inventoryCode: 'INV', quantity: 10, packageId, revision: 1 });
  jest.mocked(requireActiveInternalLabel).mockResolvedValue({
    inventoryCode: 'INV', quantity: 10, packageId, revision: 1, accountKey: 'wuxi-duneng',
    inventoryName: 'MODEL', specification: '12K', warehouseCode: '001', warehouseName: '无锡总仓',
  });
  if (outcome === 'ERP offline') jest.mocked(fetchCurrentStockByInventoryCode).mockRejectedValueOnce(Error('ERP offline'));
  else jest.mocked(fetchCurrentStockByInventoryCode).mockResolvedValue({
    accountKey: 'shanghai-chipmunk', accountName: '上海花栗鼠', inventoryCode: 'INV', rows: [],
  });

  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan(code);

  expect(records()).toEqual([]);
  expect(mockToast).toHaveBeenCalledWith(outcome === 'ERP offline' ? 'ERP offline' : '此内部标签不在当前账套，请切换账套后重扫', 'error');
  expect(feedbackError).toHaveBeenCalledTimes(1);
  expect(feedbackError).toHaveBeenCalledWith(outcome === 'ERP offline' ? 'scanFailed' : 'wrongAccount');
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
});

it.each(['same', 'unknown', 'unlinked'] as const)('preserves %s supplier compatibility before persisting an inventory scan', async mode => {
  jest.mocked(detectRule).mockResolvedValueOnce(mode === 'unlinked' ? { ...supplierRule, supplierId: undefined } : supplierRule);
  if (mode === 'unknown') jest.mocked(getInventoryBindingByCode).mockResolvedValueOnce(null);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  expect(records()).toHaveLength(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toHaveLength(1);
  if (mode === 'unlinked') {
    expect(getInventorySupplierById).not.toHaveBeenCalled();
    expect(getInventoryBindingByCode).not.toHaveBeenCalled();
  } else {
    expect(getInventorySupplierById).toHaveBeenCalledWith('SUPPLIER-A');
    expect(getInventoryBindingByCode).toHaveBeenCalledWith('INV');
  }
});

it.each(['mismatched', 'missing'] as const)('rejects a %s explicitly linked supplier without writing a count draft', async mode => {
  jest.mocked(detectRule).mockResolvedValueOnce(supplierRule);
  if (mode === 'missing') jest.mocked(getInventorySupplierById).mockResolvedValueOnce(null);
  else jest.mocked(getInventoryBindingByCode).mockResolvedValueOnce({
    id: 'B', scan_model: 'MODEL', inventory_code: 'INV', supplier: '供应商B', created_at: '',
  });
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining(mode === 'missing' ? '关联的供应商已不存在' : '物料绑定中的供应商：供应商B'), 'error');
  expect(feedbackError).toHaveBeenCalledWith('supplierInvalid');
});

it('does not save or acknowledge supplier validation from an earlier visit after re-entry', async () => {
  const supplier = deferred<Awaited<ReturnType<typeof getInventorySupplierById>>>();
  jest.mocked(detectRule).mockResolvedValueOnce(supplierRule);
  jest.mocked(getInventorySupplierById).mockReturnValueOnce(supplier.promise);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('OLD/10/TRACE');
  expect(getInventorySupplierById).toHaveBeenCalledTimes(1);
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  await act(async () => { supplier.resolve({ id: 'SUPPLIER-A', name: '供应商A', binding_count: 1, created_at: '' }); });
  expect(records()).toEqual([]);
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await scan('NEW/10/TRACE');
  expect(records()[0].records[0].traceCode).toBe('NEW/10/TRACE');
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('recovers the specification from the local label registry for an older inventory draft', async () => {
  const packageId = 'PACKAGEID000';
  const packageKey = internalLabelPackageKey(packageId);
  const traceCode = buildInternalLabel({ inventoryCode: 'RES.A', quantity: 10, packageId, revision: 1 });
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: [{
    id: 'older-draft', traceCode, model: '贴片电阻', batch: '', quantity: 10, inventoryCode: 'RES.A',
    scanTime: '2026-11-11', package_key: packageKey,
  }] }));
  jest.mocked(getInternalLabelSpecifications).mockResolvedValueOnce(new Map([[packageKey, '12KΩ,±1%,0402']]));

  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });

  expect(getInternalLabelSpecifications).toHaveBeenCalledWith([packageKey]);
  expect(records()).toEqual([expect.objectContaining({
    model: '12KΩ,±1%,0402', records: [expect.objectContaining({ model: '贴片电阻', inventoryCode: 'RES.A' })],
  })]);
  expect(requireActiveInternalLabel).not.toHaveBeenCalled();
});

it('protects number reservation, DB and draft cleanup, then releases the page while the receipt finishes', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  const reconciliation = deferred<Awaited<ReturnType<typeof reconcileInventoryRecords>>>();
  const reservation = deferred<string>();
  const databaseSave = deferred<Awaited<ReturnType<typeof addInventoryCheckRecordsBatch>>>();
  const draftCleanup = deferred<void>();
  const sync = deferred<Awaited<ReturnType<typeof syncExcelToComputer>>>();
  const status = deferred<void>();
  const result = { differenceRows: [], erpQuantityByInventoryCode: new Map([['INV', 10]]), queryCount: 1, batchCount: 1 };
  jest.mocked(reconcileInventoryRecords).mockReturnValueOnce(reconciliation.promise);
  jest.mocked(generateCheckNo).mockReturnValueOnce(reservation.promise);
  jest.mocked(addInventoryCheckRecordsBatch).mockReturnValueOnce(databaseSave.promise);
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(() => draftCleanup.promise);
  jest.mocked(syncExcelToComputer).mockReturnValueOnce(sync.promise);
  jest.mocked(updateInventoryCheckDocumentSyncStatus).mockReturnValueOnce(status.promise);
  await confirmSave();
  await act(async () => { await jest.advanceTimersByTimeAsync(220); });
  expect(modalCard('完成盘点')).toBeUndefined();
  const [, message, confirmExit] = mockAlert.showConfirm.mock.lastCall!;
  expect(message).toContain('离开将停止本次盘点提交');
  await act(async () => { reconciliation.resolve(result); });
  expect(generateCheckNo).toHaveBeenCalledTimes(1);
  expect(addInventoryCheckRecordsBatch).not.toHaveBeenCalled();
  await act(async () => { confirmExit(); });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith('正在完成盘点，请稍候', 'warning');
  await act(async () => { reservation.resolve('CHECK-1'); });
  expect(addInventoryCheckRecordsBatch).toHaveBeenCalledTimes(1);
  await expectNavigationBlocked();
  await act(async () => { databaseSave.resolve({ ids: ['record-1'], checkNo: 'CHECK-1', reusedExisting: false }); });
  expect(syncExcelToComputer).not.toHaveBeenCalled();
  await expectNavigationBlocked();
  await act(async () => { draftCleanup.resolve(); });
  expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
  expect(mockPreventRemove).toBe(false);
  expect(records()).toEqual([]);
  await act(async () => { root.root.findByType('Header' as never).props.onBack(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  // The mocked parent kept this visit. The old receipt must not erase the next job.
  await scan('MODEL/10/NEXT-BATCH');
  await act(async () => { sync.resolve({ success: true, fileName: '盘点.xlsx' }); });
  expect(updateInventoryCheckDocumentSyncStatus).toHaveBeenCalledWith('CHECK-1', expect.any(String),
    'success', '盘点.xlsx', undefined, ['record-1']);
  expect(mockPreventRemove).toBe(false);
  await act(async () => { status.resolve(); });
  expect(mockPreventRemove).toBe(false);
  expect(mockHardwareBack()).toBe(false);
  expect(records()[0].records.map((r: {traceCode: string}) => r.traceCode)).toEqual(['MODEL/10/NEXT-BATCH']);
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
});

it.each(['confirmed exit', 'loss of focus'])('abandons a pending ERP reconciliation on %s and ignores its late result', async exit => {
  const stale = deferred<Awaited<ReturnType<typeof reconcileInventoryRecords>>>();
  jest.mocked(reconcileInventoryRecords).mockReturnValueOnce(stale.promise);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('MODEL/10/FIRST');
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await confirmSave();
  if (exit === 'confirmed exit') {
    await act(async () => { mockAlert.showConfirm.mock.lastCall![2](); });
    expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  } else {
    await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  }
  expect(scanner().editable).toBe(true);
  await scan('MODEL/10/SECOND');
  await act(async () => { stale.resolve({
    differenceRows: [], erpQuantityByInventoryCode: new Map([['INV', 10]]), queryCount: 1, batchCount: 1,
  }); });
  expect(generateCheckNo).not.toHaveBeenCalled();
  expect(addInventoryCheckRecordsBatch).not.toHaveBeenCalled();
  expect(syncExcelToComputer).not.toHaveBeenCalled();
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE].map((r: {traceCode: string}) => r.traceCode))
    .toEqual(['MODEL/10/SECOND', 'MODEL/10/FIRST']);
});

it('canceling completion restores scanner focus and leaves the draft intact without ERP work', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await openSaveConfirmation();
  const confirmation = modalCard('完成盘点')!;
  expect(confirmation.props.size).toBe('auto');
  expect(confirmation.props.stretchBody).toBeUndefined();
  expect(confirmation.findAllByType(ScrollView)).toHaveLength(1);
  const body = confirmation.findAllByType(View).find(view => view.props.testID === 'app-modal-card-body')!;
  expect(StyleSheet.flatten(body.props.style).flex).toBeUndefined();
  const actions = confirmation.findByType(AppModalActions);
  expect(StyleSheet.flatten(actions.props.containerStyle).marginTop).toBe(0);
  expect(root.root.findByType('ScanInput' as never).props.autoFocus).toBe(false);
  mockScannerFocus.mockClear();
  await act(async () => {
    modalCard('完成盘点')!.findByType(AppModalActions).props.onSecondaryPress();
  });
  expect(root.root.findByType('ScanInput' as never).props.autoFocus).toBe(true);
  expect(mockScannerFocus).toHaveBeenCalled();
  expect(reconcileInventoryRecords).not.toHaveBeenCalled();
  expect(records()).toHaveLength(1);
  expect(mockPreventRemove).toBe(false);
  expect(mockHardwareBack()).toBe(false);
});

it.each(['ERP', 'database'])('releases leave protection after %s failure while preserving the unsaved draft', async stage => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  let reject!: (reason: Error) => void;
  const promise = new Promise<never>((_resolve, fail) => { reject = fail; });
  if (stage === 'ERP') jest.mocked(reconcileInventoryRecords).mockReturnValueOnce(promise);
  else jest.mocked(addInventoryCheckRecordsBatch).mockReturnValueOnce(promise);
  await confirmSave();
  if (stage === 'database') await expectNavigationBlocked();
  else expect(mockAlert.showConfirm.mock.lastCall?.[1]).toContain('离开将停止本次盘点提交');
  await act(async () => { reject(new Error(`${stage} unavailable`)); });
  expect(mockPreventRemove).toBe(false);
  expect(mockHardwareBack()).toBe(false);
  expect(records()).toHaveLength(1);
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('扫描暂存已保留'), 'error');
  expect(feedbackError).toHaveBeenCalledWith(stage === 'ERP' ? 'verificationFailed' : 'saveFailed');
  expect(feedbackInventoryComplete).not.toHaveBeenCalled();
});

it('saves the count locally and never sends without a valid pairing field', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080', pairingKey: 42 }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await confirmSave();
  expect(records()).toEqual([]);
  expect(addInventoryCheckRecordsBatch).toHaveBeenCalledTimes(1);
  expect(syncExcelToComputer).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('配对密钥'), 'warning');
  expect(feedbackWarning).toHaveBeenCalledWith('savedPendingSync');
});

it('reports the accepted file separately from a failed local sync status write', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  jest.mocked(updateInventoryCheckDocumentSyncStatus).mockRejectedValueOnce(new Error('storage busy'));
  await confirmSave();
  expect(records()).toEqual([]);
  expect(addInventoryCheckRecordsBatch).toHaveBeenCalledTimes(1);
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('电脑已接收文件'), 'warning');
  expect(feedbackWarning).toHaveBeenCalledWith('savedNeedsReview');
  expect(feedbackInventoryComplete).not.toHaveBeenCalled();
});

it('allows leaving after a saved count finishes with a computer sync failure', async () => {
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  jest.mocked(syncExcelToComputer).mockRejectedValueOnce(new Error('computer offline'));
  await confirmSave();
  expect(mockPreventRemove).toBe(false);
  expect(mockHardwareBack()).toBe(false);
  expect(records()).toEqual([]);
  expect(updateInventoryCheckDocumentSyncStatus).toHaveBeenCalledWith('CHECK-1', expect.any(String), 'failed', undefined, 'computer offline', ['record-1']);
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('盘点已保存，稍后可在盘点记录重新同步'), 'warning');
  expect(feedbackWarning).toHaveBeenCalledWith('savedPendingSync');
  expect(feedbackInventoryComplete).not.toHaveBeenCalled();
});

it('recovers only unsaved scans after a committed inventory batch could not clear its draft', async () => {
  const otherAccountScope = 'wuxi-duneng::erp-account:wuxi-duneng';
  const otherDraft = { id: 'other-account', traceCode: 'OTHER', model: 'OTHER', quantity: 10, scanTime: '2026-11-19' };
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [otherAccountScope]: [otherDraft] }));
  await AsyncStorage.setItem(STORAGE_KEYS.SYNC_CONFIG, JSON.stringify({ ip: '127.0.0.1', port: '8080' }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('clean-up unavailable'));
  await confirmSave();
  expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
  expect(records()).toEqual([]);
  expect(mockToast).toHaveBeenLastCalledWith(expect.stringContaining('本地草稿未清理'), 'warning');
  expect(mockToast.mock.lastCall![0]).toContain('盘点已保存并同步');
  expect(feedbackWarning).toHaveBeenCalledWith('savedNeedsReview');
  expect(feedbackInventoryComplete).not.toHaveBeenCalled();
  expect(scanner().editable).toBe(false);
  expect(scanner().actionDisabled).toBe(true);
  expect(mockHardwareBack()).toBe(false);

  const staleDrafts = JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!);
  expect(staleDrafts[SCOPE]).toEqual([expect.objectContaining({ id: 'record-1' })]);
  const pending = { ...staleDrafts[SCOPE][0], id: 'record-pending', traceCode: 'MODEL/10/PENDING' };
  staleDrafts[SCOPE].push(pending);
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify(staleDrafts));
  jest.mocked(getExistingInventoryCheckRecordIds).mockResolvedValue(new Set(['record-1']));
  await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryScreen />); });

  expect(getExistingInventoryCheckRecordIds).toHaveBeenLastCalledWith(['record-1', 'record-pending']);
  expect(scanner().editable).toBe(true);
  expect(records()[0].records).toEqual([pending]);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)).toEqual({
    [SCOPE]: [pending], [otherAccountScope]: [otherDraft],
  });
  expect(reconcileInventoryRecords).toHaveBeenCalledTimes(1);
  expect(addInventoryCheckRecordsBatch).toHaveBeenCalledTimes(1);
  expect(syncExcelToComputer).toHaveBeenCalledTimes(1);
});

it('restores a delayed write after leaving and re-entering without a stale success acknowledgment', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const write = deferred<void>();
  const realSet = AsyncStorage.setItem;
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (key, value) => {
    await write.promise;
    await realSet(key, value);
  });
  await scan();
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  expect(root.root.findByType('ScanInput' as never).props.editable).toBe(false);
  await act(async () => { write.resolve(); });
  expect(records()).toHaveLength(1);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(root.root.findByType('ScanInput' as never).props.editable).toBe(true);
});

it('ignores an outdated draft cleanup after another visit has already scanned a pack', async () => {
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: [{
    id: 'old-draft', traceCode: 'OLD', model: 'OLD', quantity: 10, scanTime: '2026-11-19',
  }] }));
  const staleCheck = deferred<Set<string>>();
  jest.mocked(getExistingInventoryCheckRecordIds).mockReturnValueOnce(staleCheck.promise)
    .mockResolvedValueOnce(new Set(['old-draft']));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryScreen />); });
  await scan('MODEL/10/NEW');
  await act(async () => { staleCheck.resolve(new Set(['old-draft'])); });
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE])
    .toEqual([expect.objectContaining({ traceCode: 'MODEL/10/NEW' })]);
});

it('guards the write that removes committed records during initial draft recovery', async () => {
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: [{ id: 'committed' }] }));
  jest.mocked(getExistingInventoryCheckRecordIds).mockResolvedValueOnce(new Set(['committed']));
  const cleanup = deferred<void>();
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(() => cleanup.promise);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  expect(mockPreventRemove).toBe(true);
  await act(async () => { expect(mockHardwareBack()).toBe(true); });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith('正在整理已提交的盘点草稿，请稍候再返回', 'warning');
  await act(async () => { cleanup.resolve(); });
  expect(mockPreventRemove).toBe(false);
});

it('an old visit finishing cannot unlock a new scan or consume its queued input', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const oldBinding = deferred<string>();
  const newBinding = deferred<string>();
  jest.mocked(getInventoryCodeByModel).mockReturnValueOnce(oldBinding.promise).mockReturnValueOnce(newBinding.promise);
  await scan('OLD/10/TRACE');
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  await scan('NEW/10/TRACE');
  await act(async () => { oldBinding.resolve('INV'); });
  await scan('QUEUED/10/TRACE');
  expect(getInventoryCodeByModel).toHaveBeenCalledTimes(2);
  await act(async () => { newBinding.resolve('INV'); await jest.advanceTimersByTimeAsync(1); });
  expect(records()[0].records).toHaveLength(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
});
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('does not acknowledge or add a scan whose durable draft write failed; retry saves one record', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const write = jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'))
    .mockRejectedValueOnce(new Error('disk still full'));
  await scan();
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('盘点暂存结果未确认'), 'error');
  expect(feedbackError).toHaveBeenCalledWith('draftUnconfirmed');
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(scanner().actionLabel).toBe('重试保存扫码');
  expect(scanner()).toMatchObject({
    placeholder: '待保存 1 条，点右侧重试', statusLabel: '暂存未确认 · 待保存 1 条', actionIcon: 'rotate-cw',
  });
  expect(mockPreventRemove).toBe(true);
  await act(async () => {
    expect(mockHardwareBack()).toBe(true);
    root.root.findByType('Header' as never).props.onBack();
    mockBlockedRouteRemove({ data: { action: popAction } });
  });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  expect(mockAlert.showConfirm).toHaveBeenCalledWith('离开盘点？', expect.stringContaining('暂存结果未确认'),
    expect.any(Function), false, '离开盘点');

  await act(async () => { scanner().onActionPress(); scanner().onActionPress(); });
  expect(write).toHaveBeenCalledTimes(2);
  expect(scanner().actionLabel).toBe('重试保存扫码');
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();

  await act(async () => { scanner().onActionPress(); });
  expect(records()).toHaveLength(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(getInventoryCodeByModel).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[2]).toEqual(write.mock.calls[0]);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toEqual([
    expect.objectContaining({ id: 'record-1', traceCode: 'MODEL/10/TRACE' }),
  ]);
  expect(scanner().actionLabel).toBe('提交盘点扫码内容');
  expect(mockPreventRemove).toBe(false);
});

it('keeps accepting scans into the paused queue and saves them in order after retry', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const firstWrite = deferred<void>();
  const traces = ['MODEL/10/FIRST', 'MODEL/10/SECOND', 'MODEL/10/THIRD'];
  jest.mocked(generateId).mockReturnValueOnce('first').mockReturnValueOnce('second').mockReturnValueOnce('third');
  const write = jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async () => {
    await firstWrite.promise;
    throw new Error('disk full');
  });
  await scan(traces[0]);
  await scan(traces[1]);
  await act(async () => { firstWrite.resolve(); await jest.advanceTimersByTimeAsync(1); });
  expect(scanner().placeholder).toBe('待保存 2 条，点右侧重试');
  expect(scanner().editable).toBe(true);
  await scan(traces[2]);
  expect(scanner().placeholder).toBe('待保存 3 条，点右侧重试');
  expect(write).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).not.toHaveBeenCalled();

  await act(async () => { scanner().onActionPress(); await jest.advanceTimersByTimeAsync(10); });
  expect(write.mock.calls.map(([, value]) => JSON.parse(value)[SCOPE][0].traceCode)).toEqual([
    traces[0], ...traces,
  ]);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toHaveLength(3);
  expect(feedbackSuccess).toHaveBeenCalledTimes(3);
  expect(scanner().actionLabel).toBe('提交盘点扫码内容');
});

it('confirms an ambiguous draft write after focus restoration without a second record', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const write = deferred<void>();
  const realSet = AsyncStorage.setItem;
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (key, value) => {
    await realSet(key, value);
    await write.promise;
    throw new Error('write completed but acknowledgment was lost');
  });
  await scan();
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); });
  await act(async () => { write.resolve(); });
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(scanner().actionLabel).toBe('重试保存扫码');

  await act(async () => { scanner().onActionPress(); });
  expect(records()).toHaveLength(1);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE]).toHaveLength(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('waits for the durable write before showing success and restores that scan after remount', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const write = deferred<void>();
  const realSet = AsyncStorage.setItem;
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (key, value) => {
    await write.promise;
    await realSet(key, value);
  });
  await scan();
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await act(async () => { write.resolve(); });
  expect(records()).toHaveLength(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryScreen />); });
  expect(records()).toHaveLength(1);
});

it('keeps scanning disabled until the initial draft has been restored', async () => {
  const restore = deferred<string | null>();
  jest.spyOn(AsyncStorage, 'getItem').mockReturnValueOnce(restore.promise);
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  expect(root.root.findByType('ScanInput' as never).props.editable).toBe(false);
  await scan();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await act(async () => { restore.resolve(null); });
  expect(root.root.findByType('ScanInput' as never).props.editable).toBe(true);
});

it('places the account selector immediately before scanning, after the workflow summary', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const summary = root.root.findByType('Summary' as never);
  const input = root.root.findByType('ScanInput' as never);
  const accountButtons = root.root.findAllByType(TouchableOpacity).filter(button =>
    typeof button.props.accessibilityState?.selected === 'boolean'
  );

  expect(accountButtons).toHaveLength(2);
  for (const button of accountButtons) {
    expect(StyleSheet.flatten(button.props.style).minHeight).toBeGreaterThanOrEqual(48);
  }
  expect(root.root.findAll(node => node === summary || node === input || accountButtons.includes(node)))
    .toEqual([summary, ...accountButtons, input]);
});

it.each(['success', 'failure', 'exit'] as const)('keeps the scanner steady and isolates scans during an account switch (%s)', async outcome => {
  const targetScope = 'wuxi-duneng::erp-account:wuxi-duneng';
  const originalRecord = { id: 'original-draft', traceCode: 'ORIGINAL', model: 'ORIGINAL', quantity: 10, scanTime: '2026-11-19' };
  const targetRecord = { id: 'target-draft', traceCode: 'TARGET', model: 'TARGET', quantity: 10, scanTime: '2026-11-19' };
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: [originalRecord], [targetScope]: [targetRecord] }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });

  const originalScanner = root.root.findByType('ScanInput' as never);
  const { placeholder, statusLabel } = scanner();
  const expectSteadyScanner = () => {
    expect(root.root.findByType('ScanInput' as never)).toBe(originalScanner);
    expect(scanner()).toMatchObject({ editable: true, actionDisabled: false, actionLoading: false, placeholder, statusLabel });
  };
  expectSteadyScanner();

  const restore = deferred<void>();
  jest.mocked(getExistingInventoryCheckRecordIds).mockImplementationOnce(async () => {
    await restore.promise;
    if (outcome === 'failure') throw new Error('target draft unavailable');
    return new Set();
  });
  const targetButton = root.root.findAllByType(TouchableOpacity).find(button =>
    button.props.accessibilityState?.selected === false &&
    button.findAllByType(Text).some(label => String(label.props.children).includes('无锡笃能'))
  )!;
  mockScannerFocus.mockClear();
  mockScannerClear.mockClear();
  await act(async () => { targetButton.props.onPress(); });
  expect(getExistingInventoryCheckRecordIds).toHaveBeenLastCalledWith(['target-draft']);
  expect(feedbackAccountSwitched).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalledWith(expect.stringContaining('已切换到'), 'success');
  expectSteadyScanner();
  await scan('MODEL/10/DURING-SWITCH');
  await act(async () => { scanner().onActionPress(); await jest.advanceTimersByTimeAsync(600); });
  expect(detectRule).not.toHaveBeenCalled();
  expect(mockScannerClear).not.toHaveBeenCalled();
  expect(mockScannerFocus).not.toHaveBeenCalled();
  expect(records().flatMap((item: { records: unknown[] }) => item.records)).toEqual([originalRecord]);

  if (outcome === 'exit') {
    await act(async () => { expect(mockHardwareBack()).toBe(true); });
    const [, message, confirm] = mockAlert.showConfirm.mock.lastCall!;
    expect(message).toContain('停止读取');
    await act(async () => { confirm(); restore.resolve(); });
    expect(feedbackAccountSwitched).not.toHaveBeenCalled();
    expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
    expect(records().flatMap((item: { records: unknown[] }) => item.records)).toEqual([originalRecord]);
    await scan('MODEL/10/AFTER-EXIT');
    expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE][0].traceCode).toBe('MODEL/10/AFTER-EXIT');
    return;
  }
  await act(async () => { restore.resolve(); });
  expectSteadyScanner();
  expect(mockScannerClear).toHaveBeenCalledWith({ discardPendingSubmits: true });
  const completed = outcome === 'success';
  expect(records().flatMap((item: { records: unknown[] }) => item.records)).toEqual([completed ? targetRecord : originalRecord]);
  if (completed) {
    expect(mockScannerFocus).toHaveBeenCalledWith(120);
    expect(mockToast).toHaveBeenCalledWith('已切换到 无锡笃能，恢复 1 条暂存', 'success');
    expect(feedbackAccountSwitched).toHaveBeenCalledTimes(1);
    expect(feedbackAccountSwitched).toHaveBeenCalledWith('无锡笃能');
  } else {
    expect(feedbackAccountSwitched).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith('切换账套失败，当前盘点暂存未改变', 'error');
    expect(mockToast).not.toHaveBeenCalledWith(expect.stringContaining('已切换到'), 'success');
  }

  await scan('MODEL/10/AFTER-SWITCH');
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(detectRule).toHaveBeenCalledTimes(1);
  const drafts = JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!);
  const addedRecord = expect.objectContaining({ traceCode: 'MODEL/10/AFTER-SWITCH' });
  expect(drafts[SCOPE]).toEqual(expect.arrayContaining(completed ? [originalRecord] : [originalRecord, addedRecord]));
  expect(drafts[SCOPE]).toHaveLength(completed ? 1 : 2);
  expect(drafts[targetScope]).toEqual(expect.arrayContaining(completed ? [targetRecord, addedRecord] : [targetRecord]));
  expect(drafts[targetScope]).toHaveLength(completed ? 2 : 1);
});

const openActualQuantityEditor = async () => {
  const list = root.root.findByType(FlatList);
  const group = list.props.data[0];
  let row!: TestRenderer.ReactTestRenderer;
  await act(async () => { row = TestRenderer.create(list.props.renderItem({ item: group })); });
  const renderer = row.root.findByType('Record' as never).props.renderDetail;
  let detail!: TestRenderer.ReactTestRenderer;
  await act(async () => { detail = TestRenderer.create(renderer(group.records[0])); });
  await act(async () => { detail.root.findByType(TouchableOpacity).props.onPress(); });
  await act(async () => { detail.unmount(); row.unmount(); });
};

it.each([[320, 480, 1.3], [360, 640, 1]])('keeps the actual quantity editor compact on a %i dp PDA', async (width, height, fontScale) => {
  jest.spyOn(require('react-native'), 'useWindowDimensions').mockReturnValue({ width, height, scale: 1, fontScale });
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await openActualQuantityEditor();
  const card = modalCard('修改实盘数量')!;
  const surface = card.findByType(MotionSurface);
  const viewport = root.root.findAllByType(View).find(node => node.props.testID === 'app-modal-viewport')!;
  const section = (name: 'header' | 'body' | 'footer') => card.findAllByType(View)
    .find(node => node.props.testID === `app-modal-card-${name}`)!;
  const measure = async (node: TestRenderer.ReactTestInstance, measuredHeight: number) => {
    await act(async () => { node.props.onLayout({ nativeEvent: { layout: { height: measuredHeight } } }); });
  };
  await measure(section('header'), 112);
  await measure(section('footer'), 76);
  await measure(viewport, height - 40);
  expect(StyleSheet.flatten(surface.props.style)).toMatchObject({ width: width - 40, maxHeight: height - 40 });
  expect(StyleSheet.flatten(surface.props.style).height).toBeUndefined();
  expect(StyleSheet.flatten(section('body').props.style).flex).toBeUndefined();
  expect(card.findByType(ScrollView).props.scrollEnabled).toBe(false);
  const actions = section('footer').findByType(AppModalActions);
  expect(StyleSheet.flatten(actions.props.containerStyle)).toMatchObject({ marginTop: 0 });
  expect(actions.findAllByType(Text).map(node => node.props.children)).toEqual(['取消', '保存']);

  const input = card.findByType(TextInput);
  expect(input.props.keyboardType).toBe('number-pad');
  const feedback = card.findByProps({ testID: 'app-modal-error-space' });
  const space = StyleSheet.flatten(feedback.props.style).minHeight;
  await act(async () => { input.props.onChangeText('0'); });
  expect(feedback.findByProps({ accessibilityRole: 'alert' }).props.children).toBe('请输入大于 0 的整数');
  expect(StyleSheet.flatten(feedback.props.style).minHeight).toBe(space);
  await act(async () => { input.props.onChangeText('7'); });
  expect(feedback.findAllByProps({ accessibilityRole: 'alert' })).toHaveLength(0);
  expect(StyleSheet.flatten(feedback.props.style).minHeight).toBe(space);
  await act(async () => { input.props.onChangeText('8\n'); });
  expect(input.props.value).toBe('7');
  await measure(viewport, 180);
  expect(card.findByType(ScrollView).props.scrollEnabled).toBe(true);
  expect(StyleSheet.flatten(section('body').props.style).height).toBeUndefined();
  expect(card.findByType(TextInput)).toBe(input);
  expect(input.props.value).toBe('7');
  await measure(viewport, height - 40);
  expect(card.findByType(ScrollView).props.scrollEnabled).toBe(false);

  await act(async () => { actions.props.onSecondaryPress(); });
  await act(async () => { await jest.advanceTimersByTimeAsync(220); });
  expect(records()[0].records[0].actualQuantity).toBe(10);
  expect(modalCard('修改实盘数量')).toBeUndefined();
  await openActualQuantityEditor();
  const saveCard = modalCard('修改实盘数量')!;
  expect(saveCard.findByType(TextInput).props.value).toBe('10');
  await act(async () => { saveCard.findByType(TextInput).props.onChangeText('7'); });
  await act(async () => { await saveCard.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(records()[0].records[0].actualQuantity).toBe(7);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE][0].actualQuantity).toBe(7);
  expect(feedbackQuantityUpdated).toHaveBeenCalledTimes(1);
});

it('rejects zero on Enter and Save, then lets Enter save a positive quantity to the draft only', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await openActualQuantityEditor();
  const card = modalCard('修改实盘数量')!;
  const input = card.findByType(TextInput);
  const error = () => card.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert');
  const before = await AsyncStorage.getItem(DRAFT_KEY);

  await act(async () => { input.props.onChangeText('0'); });
  expect(error()?.props.children).toBe('请输入大于 0 的整数');
  await act(async () => { input.props.onSubmitEditing(); });
  expect(modalCard('修改实盘数量')).toBe(card);
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBe(before);
  await act(async () => { input.props.onChangeText('00'); });
  await act(async () => { await card.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(error()?.props.children).toBe('请输入大于 0 的整数');
  expect(records()[0].records[0].actualQuantity).toBe(10);
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBe(before);
  expect(feedbackQuantityUpdated).not.toHaveBeenCalled();

  await act(async () => { input.props.onChangeText('100'); });
  expect(error()).toBeUndefined();
  await act(async () => { input.props.onSubmitEditing(); });
  expect(records()[0].records[0].actualQuantity).toBe(100);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE][0].actualQuantity).toBe(100);
  expect(feedbackQuantityUpdated).toHaveBeenCalledTimes(1);
  expect(reconcileInventoryRecords).not.toHaveBeenCalled();
  expect(generateCheckNo).not.toHaveBeenCalled();
  expect(addInventoryCheckRecordsBatch).not.toHaveBeenCalled();
});

it('preserves a legacy zero in the draft when the quantity editor is cancelled', async () => {
  const legacy = { id: 'legacy', traceCode: 'OLD', model: 'OLD', quantity: 10, actualQuantity: 0, scanTime: '2026-11-19' };
  await AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ [SCOPE]: [legacy] }));
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await openActualQuantityEditor();
  const card = modalCard('修改实盘数量')!;
  expect(card.findByType(TextInput).props.value).toBe('0');
  await act(async () => { card.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(records()[0].records[0].actualQuantity).toBe(0);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE][0]).toEqual(legacy);
});

it('keeps the original actual quantity and editor open if saving a quantity adjustment fails', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan();
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  await openActualQuantityEditor();
  const card = modalCard('修改实盘数量')!;
  const input = card.findByType(TextInput);
  const error = () => card.findAllByType(Text).find(node => node.props.accessibilityRole === 'alert');
  await act(async () => { input.props.onChangeText(''); });
  await act(async () => { await card.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(error()?.props.children).toBe('请输入大于 0 的整数');
  expect(records()[0].records[0].actualQuantity).toBe(10);
  await act(async () => { input.props.onChangeText('1'); });
  expect(error()).toBeUndefined();
  jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
  await act(async () => { await card.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(records()[0].records[0].actualQuantity).toBe(10);
  expect(modalCard('修改实盘数量')).toBe(card);
  expect(feedbackQuantityUpdated).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith('saveFailed');
  expect(error()?.props.children).toContain('原数量未修改');
  expect(input.props.value).toBe('1');
  await act(async () => { await card.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(records()[0].records[0].actualQuantity).toBe(1);
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE][0].actualQuantity).toBe(1);
});

it('submits a complete label after the 500ms quiet window without Enter', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await act(async () => { root.root.findByType('ScanInput' as never).props.onChangeText('MODEL/10/FAST'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(499); });
  expect(records()).toEqual([]);
  await act(async () => { await jest.advanceTimersByTimeAsync(1); });
  expect(records()[0].records[0].traceCode).toBe('MODEL/10/FAST');
});

it('waits for a split label and keeps the complete native Enter text until its final change event', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  jest.mocked(shouldWaitForQRCodeContinuation).mockImplementation(text => text === 'MODEL/10');
  await act(async () => { root.root.findByType('ScanInput' as never).props.onChangeText('MODEL/10'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(150); });
  expect(records()).toEqual([]);
  const full = 'MODEL/10/COMPLETE';
  await act(async () => { root.root.findByType('ScanInput' as never).props.onSubmitEditing({ nativeEvent: { text: full } }); });
  await act(async () => { await jest.advanceTimersByTimeAsync(10); root.root.findByType('ScanInput' as never).props.onChangeText(full); });
  // Once the true final change agrees with native Submit, no merge timer remains.
  expect(root.root.findByType('ScanInput' as never).props.value).toBe('');
  expect(records()[0].records).toHaveLength(1);
  expect(records()[0].records[0].traceCode).toBe(full);
  await act(async () => { root.root.findByType('ScanInput' as never).props.onSubmitEditing({ nativeEvent: { text: full } }); await jest.advanceTimersByTimeAsync(500); });
  expect(records()[0].records).toHaveLength(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
});

it('a late Enter from the previous scan does not submit or cancel the next scan', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('OLD/10/TRACE');
  await act(async () => { await jest.advanceTimersByTimeAsync(1); root.root.findByType('ScanInput' as never).props.onChangeText('NEW/10/TRACE'); });
  await act(async () => { root.root.findByType('ScanInput' as never).props.onSubmitEditing({ nativeEvent: { text: 'OLD/10/TRACE' } }); });
  expect(records()[0].records).toHaveLength(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  expect(records()[0].records).toHaveLength(2);
  expect(records()[0].records.map((item: { traceCode: string }) => item.traceCode)).toEqual(['NEW/10/TRACE', 'OLD/10/TRACE']);
});

it('splits a coalesced native change at the first confirmed Enter boundary', async () => {
  const first = 'MODEL/10/FIRST';
  const second = 'MODEL/10/SECOND';
  const combined = first + second;
  jest.mocked(generateId).mockReturnValueOnce('first').mockReturnValueOnce('second');
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await act(async () => {
    scanner().onChangeText('MODEL/10/');
    scanner().onSubmitEditing({ nativeEvent: { text: first } });
    scanner().onChangeText(combined);
    scanner().onSubmitEditing({ nativeEvent: { text: combined } });
    await jest.advanceTimersByTimeAsync(501);
  });

  expect(records()[0].records.map((item: { traceCode: string }) => item.traceCode)).toEqual([second, first]);
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
});

it('a completion check from an old visit cannot save a scan after re-entry', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const oldRules = deferred<Awaited<ReturnType<typeof getActiveRules>>>();
  jest.mocked(getActiveRules).mockReturnValueOnce(oldRules.promise);
  await act(async () => { root.root.findByType('ScanInput' as never).props.onChangeText('OLD/10/TRACE'); await jest.advanceTimersByTimeAsync(500); });
  await act(async () => { mockFocusCleanup?.(); mockFocusCleanup = mockFocusCallback(); oldRules.resolve([]); });
  await act(async () => { await jest.advanceTimersByTimeAsync(500); });
  expect(records()).toEqual([]);
  expect(feedbackSuccess).not.toHaveBeenCalled();
});

it('ignores the old label Enter while receiving the next label with the same model prefix', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('MODEL/10/OLD');
  await act(async () => { await jest.advanceTimersByTimeAsync(1); root.root.findByType('ScanInput' as never).props.onChangeText('MODEL/10/'); });
  await act(async () => { root.root.findByType('ScanInput' as never).props.onSubmitEditing({ nativeEvent: { text: 'MODEL/10/OLD' } }); await jest.advanceTimersByTimeAsync(10); });
  expect(root.root.findByType('ScanInput' as never).props.value).toBe('MODEL/10/');
  await act(async () => { root.root.findByType('ScanInput' as never).props.onChangeText('MODEL/10/NEW'); await jest.advanceTimersByTimeAsync(500); });
  expect(records()[0].records.map((item: { traceCode: string }) => item.traceCode)).toEqual(['MODEL/10/NEW', 'MODEL/10/OLD']);
});


it.each(['header', 'hardware', 'native'])('discards uncommitted parsing and queued scans on confirmed %s exit', async source => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('MODEL/10/SAVED');
  const lookup = deferred<{ id: string; name: string }>();
  const { detectRule } = jest.requireMock('@/utils/database');
  detectRule.mockReturnValueOnce(lookup.promise);
  await scan('MODEL/10/NAVIGATION');
  await scan('MODEL/10/QUEUED');
  expect(records()[0].records).toHaveLength(1);
  expect(mockPreventRemove).toBe(true);
  await act(async () => {
    if (source === 'native') mockBlockedRouteRemove({ data: { action: popAction } });
    else if (source === 'hardware') expect(mockHardwareBack()).toBe(true);
    else root.root.findByType('Header' as never).props.onBack();
  });
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  const [title, , confirm] = mockAlert.showConfirm.mock.lastCall!;
  expect(title).toBe('离开盘点？');
  mockNavigation.dispatch.mockImplementationOnce(() => { expect(mockPreventRemove).toBe(false); });
  await act(async () => { confirm(); confirm(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(mockNavigation.dispatch).toHaveBeenCalledWith(source === 'native' ? popAction : { type: 'GO_BACK' });
  // The mock parent kept this visit mounted. Old work cannot overwrite a subsequent scan.
  await scan('MODEL/10/NEW');
  await act(async () => { lookup.resolve({ id: 'R', name: 'rule' }); await jest.advanceTimersByTimeAsync(1); });
  expect(JSON.parse((await AsyncStorage.getItem(DRAFT_KEY))!)[SCOPE].map((r: {traceCode: string}) => r.traceCode))
    .toEqual(['MODEL/10/NEW', 'MODEL/10/SAVED']);
});

it('rechecks the durable write boundary when the leave dialog was opened during parsing', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const binding = deferred<string>();
  jest.mocked(getInventoryCodeByModel).mockReturnValueOnce(binding.promise);
  const pendingWrite = deferred<void>();
  const original = AsyncStorage.setItem;
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (key, value) => {
    await pendingWrite.promise;
    await original(key, value);
  });
  await scan();
  await act(async () => { root.root.findByType('Header' as never).props.onBack(); });
  const confirm = mockAlert.showConfirm.mock.lastCall![2];
  await act(async () => { binding.resolve('INV'); });
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  await act(async () => { confirm(); });
  expect(mockToast).toHaveBeenCalledWith('正在保存本次扫码，保存完成后可返回', 'warning');
  expect(mockNavigation.dispatch).not.toHaveBeenCalled();
  await act(async () => { pendingWrite.resolve(); });
  expect(records()).toHaveLength(1);
  await act(async () => { root.root.findByType('Header' as never).props.onBack(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
});

it('can abandon a blocked draft read before the durable write starts', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const pendingRead = deferred<string | null>();
  jest.spyOn(AsyncStorage, 'getItem').mockReturnValueOnce(pendingRead.promise);
  await scan();
  await act(async () => { expect(mockHardwareBack()).toBe(true); });
  await act(async () => { mockAlert.showConfirm.mock.lastCall![2](); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  await act(async () => { pendingRead.resolve(null); });
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
  expect(feedbackSuccess).not.toHaveBeenCalled();
});

it('leaves an ambiguous draft write intact and restores the actual stored pack on the next visit', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const original = AsyncStorage.setItem;
  jest.spyOn(AsyncStorage, 'setItem').mockImplementationOnce(async (key, value) => {
    await original(key, value);
    throw new Error('acknowledgment lost');
  });
  await scan('MODEL/10/STORED');
  await scan('MODEL/10/QUEUED');
  await act(async () => { root.root.findByType('Header' as never).props.onBack(); });
  const [, description, confirm] = mockAlert.showConfirm.mock.lastCall!;
  expect(description).toContain('暂存结果未确认');
  await act(async () => { confirm(); });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryScreen />); });
  expect(records()[0].records.map((r: {traceCode: string}) => r.traceCode)).toEqual(['MODEL/10/STORED']);
});

it('can leave a rule conflict and its queue without changing saved records', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const { QRCodeRuleConflictError } = jest.requireActual('@/utils/database');
  jest.mocked(detectRule).mockRejectedValueOnce(new QRCodeRuleConflictError(['甲', '乙']));
  await scan('MODEL/10/CONFLICT');
  await scan('MODEL/10/QUEUED');
  await act(async () => { mockBlockedRouteRemove({ data: { action: popAction } }); });
  await act(async () => { mockAlert.showConfirm.mock.lastCall![2](); });
  expect(mockNavigation.dispatch).toHaveBeenCalledWith(popAction);
  expect(scanner().actionLabel).toBe('提交盘点扫码内容');
  expect(await AsyncStorage.getItem(DRAFT_KEY)).toBeNull();
});

it('discards unsubmitted text and cancels its debounce when leaving', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await act(async () => { scanner().onChangeText('MODEL/10/INPUT'); });
  await act(async () => { expect(mockHardwareBack()).toBe(true); });
  await act(async () => {
    mockAlert.showConfirm.mock.lastCall![2]();
    await jest.advanceTimersByTimeAsync(500);
  });
  expect(mockNavigation.dispatch).toHaveBeenCalledTimes(1);
  expect(scanner().value).toBe('');
  expect(detectRule).not.toHaveBeenCalled();
});

it('keeps the inventory scroll owner and replaces the empty state with a scanned record', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  const screen = root.root.findByType('Screen' as never);
  expect(screen.props.disableAutoScroll).toBe(true);
  const list = screen.findByType(FlatList);
  expect(list.props).toMatchObject({ keyboardShouldPersistTaps: 'handled', initialNumToRender: 12, windowSize: 7 });
  expect(list.props.ListEmptyComponent.props.description).toBe('盘点扫码后的记录会在这里显示');
  expect(records()).toHaveLength(0);
  expectScanCounts(0, 0);
  await scan();
  expect(screen.findByType(FlatList)).toBe(list);
  expect(records()).toHaveLength(1);
  expectScanCounts(1, 1);
});

it('keeps the work list from rendering for unsubmitted scanner text edits', async () => {
  await act(async () => { root = TestRenderer.create(<InventoryScreen />); });
  await scan('FIRST/10/TRACE');
  const renderList = jest.spyOn(FlatList.prototype, 'render');
  try {
    for (const text of ['M', 'MO', 'MOD']) {
      await act(async () => { scanner().onChangeText(text); });
      expect(scanner().value).toBe(text);
    }
    expect(renderList).not.toHaveBeenCalled();
  } finally {
    renderList.mockRestore();
  }
});
