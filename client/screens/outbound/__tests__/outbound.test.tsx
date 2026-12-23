import TestRenderer, { act } from 'react-test-renderer';
import { AppPressable } from '@/components/AppPressable';
import * as motion from '@/components/AppMotion';
import AsyncStorage from '@react-native-async-storage/async-storage';
import PDAScanScreen from '../index';
import * as database from '@/utils/database';
import { fetchSaleDispatchVoucher, mapSaleDispatchVoucher } from '@/utils/erpSaleDispatch';
import { getErpAccountByOutboundOrderNo } from '@/utils/erpAccounts';
import { WarehouseScanInput } from '@/components/WarehouseScanInput';
import { WarehouseConnectionStatus } from '@/components/WarehouseConnectionStatus';
import { UiPageHeader, UiToolbarButton, UiWorkflowSummary } from '@/components/UiRedesign';
import { AppModalCard } from '@/components/AppModalCard';
import { Colors } from '@/constants/theme';
import { feedbackDuplicate, feedbackError, feedbackSuccess, feedbackWarning, feedbackPrintResult, feedbackUnpackRequired, feedbackUnpackComplete, feedbackOutboundOrderComplete, feedbackOutboundOrderReady, feedbackOverQuantity, feedbackNotBound, feedbackSalesReturnOrderReady, feedbackSalesReturnSaved } from '@/utils/feedback';
import { useToast } from '@/utils/toast';
import { STORAGE_KEYS } from '@/constants/config';
import { useCustomAlert } from '@/components/CustomAlert';
import { buildRuleConflictDiagnostic, formatRuleConflictDiagnostic } from '@/utils/ruleConflictDiagnosis';
import { AppState, BackHandler, FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DEFAULT_OUTBOUND_ORDER_RULE } from '@/utils/outboundOrderRule';
import { OUTBOUND_VERIFICATION_TTL_MS } from '@/utils/outboundProgress';
import { scanQueue, QueueItemStatus, type QueueItem } from '@/utils/scanQueue';
import { loadUnpackPrintTasks, submitUnpackPrintTask } from '@/utils/unpackPrintTasks';
import { buildInternalLabel, internalLabelPackageKey, type InternalLabelPackage } from '@/utils/internalLabelCode';
import { SalesReturnScanRejectionError } from '@/utils/salesReturn';

let mockScreenFocused = true;
const mockRouter = { back: jest.fn(), push: jest.fn() };

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
const mockNativeDispatch = jest.fn();
const mockNativeNavigation = { dispatch: mockNativeDispatch, isFocused: () => mockScreenFocused };
jest.mock('expo-router/react-navigation', () => ({ usePreventRemove: jest.fn() }));
jest.mock('expo-router', () => ({
  useNavigation: () => mockNativeNavigation,
  useFocusEffect: (callback: () => void) => require('react').useEffect(
    () => mockScreenFocused ? callback() : undefined, [callback, mockScreenFocused]
  ),
}));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('@/hooks/useTheme', () => {
  const theme = jest.requireActual('@/constants/theme').Colors.light as typeof Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('../styles', () => ({ createStyles: () => ({}) }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AggregatedRecordItem', () => ({ AggregatedRecordItem: 'Record' }));
jest.mock('@/components/AppFormField', () => ({ AppFormField: 'Field' }));
jest.mock('@/components/UiRedesign', () => ({ UiPageHeader: 'Header', UiWorkflowSummary: 'Summary', UiToolbarButton: 'ToolbarButton' }));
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
  return { useCustomAlert: jest.fn(() => alert) };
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
jest.mock('expo-speech', () => ({
  getAvailableVoicesAsync: jest.fn(async () => []),
  stop: jest.fn(async () => undefined),
  speak: jest.fn((_text: string, options: { onStart: () => void; onDone: () => void }) => {
    options.onStart();
    options.onDone();
  }),
}));
jest.mock('@/utils/feedback', () => ({
  orderReadyMessage: jest.requireActual('@/utils/feedback').orderReadyMessage,
  feedbackSuccess: jest.fn(), feedbackError: jest.fn(), feedbackWarning: jest.fn(),
  feedbackDuplicate: jest.fn(), feedbackNewOrder: jest.fn(), feedbackSwitchOrder: jest.fn(),
  feedbackNotBound: jest.fn(), feedbackNotInOrder: jest.fn(), feedbackOverQuantity: jest.fn(),
  feedbackUnpackRequired: jest.fn(), feedbackUnpackComplete: jest.fn(), feedbackOutboundOrderComplete: jest.fn(),
  feedbackOutboundOrderReady: jest.fn(), feedbackDeleted: jest.fn(),
  feedbackSalesReturnOrderReady: jest.fn(), feedbackSalesReturnSaved: jest.fn(),
  initSoundSetting: jest.fn(), feedbackPrintResult: jest.fn(),
}));
jest.mock('@/utils/scanQueue', () => ({
  QueueItemStatus: { PENDING: 'pending', WRITING: 'writing', SUCCESS: 'success', FAILED: 'failed' },
  getRecoveryMaterialId: (item: { id: string; materialId?: string }) => item.materialId || `outbound-scan-${item.id}`,
  scanQueue: {
  setBatchWriteFunction: jest.fn(), startTimer: jest.fn(), stopTimer: jest.fn(),
  subscribe: jest.fn(() => jest.fn()), getStats: jest.fn(),
  restoreForReview: jest.fn(), acknowledgeRecovered: jest.fn(), markReviewFailed: jest.fn(), discardReviewed: jest.fn(),
} }));
jest.mock('@/utils/unpackPrintTasks', () => ({
  loadUnpackPrintTasks: jest.fn(), submitUnpackPrintTask: jest.fn(), isUnpackPrintTaskInFlight: jest.fn(() => false),
}));
jest.mock('@/utils/unpackWorkflow', () => ({
  getUnpackSyncFailureMessage: jest.fn(),
}));
jest.mock('@/utils/erpSaleDispatch', () => ({
  ...jest.requireActual('@/utils/erpSaleDispatch'), fetchSaleDispatchVoucher: jest.fn(),
}));
jest.mock('@/utils/portableSettings', () => ({
  ...jest.requireActual('@/utils/portableSettings'),
  ...require('@/utils/testing/portableSettingsFixture').portableSettingsFixture,
}));
jest.mock('@/utils/database', () => ({
  initDatabase: jest.fn(), waitForDatabaseConnectionReady: jest.fn(), upsertOrder: jest.fn(), getOrder: jest.fn(),
  getAllWarehouses: jest.fn(), getDefaultWarehouse: jest.fn(), getMaterialsByOrder: jest.fn(),
  findOutboundOrderWarehouseConflict: jest.fn(),
  getInventoryCodeByModel: jest.fn(), getInventoryBindingMatchByModel: jest.fn(),
  requireActiveInternalLabel: jest.fn(), getInternalLabelSpecifications: jest.fn(),
  getInventorySupplierById: jest.fn(), getInventoryBindingByCode: jest.fn(),
  checkMaterialExists: jest.fn(), addMaterialWithOrder: jest.fn(), getMaterialById: jest.fn(),
  getSalesReturnsByOrder: jest.fn(), getSalesReturnById: jest.fn(), saveSalesReturnWithOrder: jest.fn(), deleteSalesReturn: jest.fn(),
  getActiveRules: jest.fn(), detectRule: jest.fn(), parseWithRule: jest.fn(),
  inspectQRCodeRule: jest.requireActual('@/utils/database').inspectQRCodeRule,
  QRCodeRuleConflictError: class QRCodeRuleConflictError extends Error {},
  generateId: jest.fn(() => 'unpack-1'), getNextUnpackIndex: jest.fn(), saveUnpackOperation: jest.fn(), deleteMaterial: jest.fn(),
}));

const no = 'IO-2026-09-06-001';
const warehouse = { id: 'W1', name: '无锡仓库', is_default: true, created_at: '' };
const shanghaiWarehouse = { ...warehouse, id: 'W2', name: '无锡总仓' };
function voucher(quantity = 3000, orderNo = no, inventoryCode = 'A') {
  const account = getErpAccountByOutboundOrderNo(orderNo)!;
  return mapSaleDispatchVoucher(account, {
    Code: orderNo, Partner: { Name: 'Demo customer' }, Warehouse: { Name: account.expectedWarehouseName },
    RDRecordDetails: [{ Inventory: { Code: inventoryCode, Specification: 'Model A' }, Quantity: quantity }],
  });
}

const initialAppState = AppState.currentState;
let root: TestRenderer.ReactTestRenderer;
async function tick(ms = 200) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
async function scan(code: string) {
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(code); });
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing(); });
  await tick();
}
function summaryValue(key: string) {
  return root.root.findByType(UiWorkflowSummary).props.items.find((item: { key: string }) => item.key === key)?.value;
}
function expectErpStatus(label: string) {
  expect(root.root.findByType(WarehouseConnectionStatus).findAllByType(Text).map(node => node.props.children))
    .toContain(`ERP单据 ${label}`);
}
function expectMaterialSummary(summary: string) {
  expect(root.root.findAllByType(Text).map(node => node.props.children)).toContain(summary);
}
function findAlertButton(title: string, label: string) {
  const matchingAlert = [...jest.mocked(jest.mocked(useCustomAlert)().showAlert).mock.calls]
    .reverse().find(call => call[0] === title);
  const button = matchingAlert?.[2]?.find(candidate => candidate.text === label);
  expect(button).toBeDefined();
  return button!;
}
function expectSilentDeferredButton(title: string, label: string) {
  const button = findAlertButton(title, label);
  expect(button.style).not.toBe('cancel');
  expect(button.text).not.toBe('取消');
}
async function pressAlertButton(title: string, label: string) {
  const button = findAlertButton(title, label);
  await act(async () => { button!.onPress?.(); });
  await tick();
}
const historical = (quantity = 100): database.MaterialRecord => ({
  id: 'saved-1', model: 'Model A', batch: 'B', inventory_code: 'A', quantity,
  customer_name: '', package: '', version: '', productionDate: '', traceNo: '', sourceNo: '',
  order_no: no, warehouse_id: 'W1', warehouse_name: warehouse.name,
  scanned_at: new Date().toISOString(), operation_type: 'outbound', raw_content: 'QR',
});

const internalPackage = (packageId = 'P6Z9H8J4K3R2'): InternalLabelPackage => ({
  packageId, quantity: 100, revision: 1, inventoryCode: 'A', inventoryName: '内部零件',
  specification: 'Ｍodel A', accountKey: 'shanghai-chipmunk', warehouseName: '无锡总仓', warehouseCode: '001',
});

beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  mockScreenFocused = true;
  await AsyncStorage.clear();
  jest.mocked(database.initDatabase).mockReset().mockResolvedValue(undefined);
  jest.mocked(database.waitForDatabaseConnectionReady).mockReset().mockResolvedValue(undefined);
  jest.mocked(scanQueue.restoreForReview).mockReset().mockResolvedValue([]);
  jest.mocked(scanQueue.acknowledgeRecovered).mockReset().mockResolvedValue(undefined);
  jest.mocked(scanQueue.markReviewFailed).mockReset().mockResolvedValue(undefined);
  jest.mocked(scanQueue.discardReviewed).mockReset().mockResolvedValue(undefined);
  jest.mocked(loadUnpackPrintTasks).mockReset().mockResolvedValue([]);
  jest.mocked(submitUnpackPrintTask).mockReset().mockImplementation(async pairId => ({
    pair_id: pairId, order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'submitted',
    attempt_count: 1, created_at: '', updated_at: '',
  }));
  jest.mocked(database.getAllWarehouses).mockResolvedValue([warehouse, shanghaiWarehouse]);
  jest.mocked(database.getDefaultWarehouse).mockResolvedValue(warehouse);
  jest.mocked(database.getMaterialsByOrder).mockReset().mockResolvedValue([]);
  jest.mocked(database.findOutboundOrderWarehouseConflict).mockReset().mockResolvedValue(null);
  jest.mocked(database.getSalesReturnsByOrder).mockReset().mockResolvedValue([]);
  jest.mocked(database.getSalesReturnById).mockReset().mockResolvedValue(null);
  jest.mocked(database.deleteSalesReturn).mockReset().mockResolvedValue(undefined);
  jest.mocked(database.saveSalesReturnWithOrder).mockReset().mockImplementation(async ({ material }) => ({
    ...historical(), ...material, id: material.id!, operation_type: 'sales_return',
    source_kind: 'trace_unknown', source_material_ids: [], notes: '销售退货；历史来源未知',
    returned_at: material.scanned_at,
  }));
  jest.mocked(database.getOrder).mockResolvedValue(null);
  jest.mocked(database.getActiveRules).mockResolvedValue([]);
  jest.mocked(buildRuleConflictDiagnostic).mockReset();
  jest.mocked(formatRuleConflictDiagnostic).mockReset().mockReturnValue('规则冲突诊断');
  jest.mocked(database.detectRule).mockResolvedValue({ id: 'rule', name: 'Rule', separator: '/' } as database.QRCodeRule);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '100' }, customFields: {} });
  jest.mocked(database.getInventoryCodeByModel).mockResolvedValue('A');
  jest.mocked(database.getInventorySupplierById).mockReset();
  jest.mocked(database.getInventoryBindingByCode).mockReset();
  jest.mocked(database.getInventoryBindingMatchByModel).mockReset().mockResolvedValue({ inventoryCode: 'A', matchKind: 'exact' });
  jest.mocked(database.requireActiveInternalLabel).mockReset();
  jest.mocked(database.getInternalLabelSpecifications).mockReset().mockResolvedValue(new Map());
  jest.mocked(database.getMaterialById).mockReset().mockResolvedValue(null);
  jest.mocked(database.checkMaterialExists).mockResolvedValue({ material: null, isUnpacked: false, canRescan: false });
  jest.mocked(database.addMaterialWithOrder).mockReset().mockImplementation(async () => `item-${jest.mocked(database.addMaterialWithOrder).mock.calls.length}`);
  jest.mocked(database.saveUnpackOperation).mockReset();
  jest.mocked(fetchSaleDispatchVoucher).mockReset().mockResolvedValue(voucher());
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
});

afterEach(async () => {
  AppState.currentState = initialAppState;
  await act(async () => { root.unmount(); });
  jest.useRealTimers();
});

it.each(['物料绑定读取失败', '物料绑定冲突'])('keeps %s out of order history and looks up the binding again on rescan', async message => {
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', version: 'V1', quantity: '100',
  }, customFields: {} });
  const { InventoryBindingConflictError } = jest.requireActual<typeof database>('@/utils/database');
  jest.mocked(database.getInventoryBindingMatchByModel)
    .mockRejectedValueOnce(message === '物料绑定冲突'
      ? new InventoryBindingConflictError('V1') : new Error('物料绑定读取失败，请重试'))
    .mockResolvedValueOnce({ inventoryCode: 'A', matchKind: 'exact' });
  await scan(no);
  await scan('Model A/V1/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining(message), 'error');
  await scan('Model A/V1/100');
  expect(database.getInventoryBindingMatchByModel).toHaveBeenCalledTimes(2);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ inventory_code: 'A', version: 'V1' }), expect.anything(), expect.anything());
});

describe('unsupported order formats and legacy local history', () => {
  it('rejects a custom format without clearing the current verified ERP order', async () => {
    await act(async () => { root.unmount(); });
    await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify({
      ...DEFAULT_OUTBOUND_ORDER_RULE, sample: 'CUSTOM-2000-01-01-01', prefix: 'CUSTOM',
    }));
    await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    await tick();
    await scan(no);
    const savedDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
    await scan('CUSTOM-2026-09-06-01');

    expect(useToast().showToast).toHaveBeenCalledWith('出库单未匹配到ERP账套，请检查单号规则', 'error');
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(summaryValue('order')).toBe(no);
    expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(savedDraft);
    await scan('Model A/100');
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
      expect.objectContaining({ order_no: no, warehouse_id: warehouse.id }), expect.anything(), expect.anything(),
    );
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  });

  it('does not create an unverified custom-format order with no active work', async () => {
    await act(async () => { root.unmount(); });
    await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify({
      ...DEFAULT_OUTBOUND_ORDER_RULE, sample: 'CUSTOM-2000-01-01-01', prefix: 'CUSTOM',
    }));
    await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    await tick();
    await scan('CUSTOM-2026-09-06-01');
    expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
    expect(database.upsertOrder).not.toHaveBeenCalled();
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBeNull();
    expect(useToast().showToast).toHaveBeenCalledWith('出库单未匹配到ERP账套，请检查单号规则', 'error');
  });

  it('does not transfer already queued materials from a rejected custom order to the verified ERP order', async () => {
    await act(async () => { root.unmount(); });
    await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify({
      ...DEFAULT_OUTBOUND_ORDER_RULE, sample: 'CUSTOM-2000-01-01-01', prefix: 'CUSTOM',
    }));
    await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    await tick();
    let finishLoad!: (loaded: ReturnType<typeof voucher>) => void;
    jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() => new Promise(resolve => { finishLoad = resolve; }));
    await scan(no);
    await scan('CUSTOM-2026-09-06-01');
    await scan('Model A/200');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    await act(async () => { finishLoad(voucher()); });
    await tick();
    await tick();

    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
      '待处理扫码已暂停', expect.stringContaining('还有 1 条扫码尚未保存'), expect.any(Array), 'warning',
    );
    expect(useCustomAlert().showAlert).toHaveBeenCalledWith('待处理扫码已暂停',
      expect.stringContaining('CUSTOM-2026-09-06-01 无法匹配 ERP'), expect.any(Array), 'warning');
    await pressAlertButton('待处理扫码已暂停', '先核对');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(summaryValue('order')).toBe(no);
  });

  it('restores existing non-ERP local history from its recorded warehouse without routing it to an ERP account', async () => {
    await act(async () => { root.unmount(); });
    const legacyOrderNo = 'LOCAL-2025-01';
    await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT, JSON.stringify({
      orderNo: legacyOrderNo, customerName: '历史客户', warehouseId: warehouse.id,
      warehouseName: warehouse.name, updatedAt: new Date().toISOString(),
    }));
    jest.mocked(database.getMaterialsByOrder).mockImplementation(async (orderNo, warehouseId) =>
      orderNo === legacyOrderNo && (!warehouseId || warehouseId === shanghaiWarehouse.id)
        ? [{
            ...historical(), order_no: legacyOrderNo, warehouse_id: shanghaiWarehouse.id,
            warehouse_name: shanghaiWarehouse.name, traceNo: 'LOCAL-TRACE-1',
          }]
        : []);
    await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    await tick();

    expect(database.getMaterialsByOrder).toHaveBeenCalledWith(legacyOrderNo, warehouse.id);
    expect(database.getMaterialsByOrder).toHaveBeenCalledWith(legacyOrderNo);
    expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
    expect(summaryValue('order')).toBe(legacyOrderNo);
    expect(root.root.findByType(FlatList).props.data[0].totalQuantity).toBe(100);
    expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE))!).id).toBe(shanghaiWarehouse.id);
    expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT))!).warehouseId).toBe(shanghaiWarehouse.id);

    const renderCard = () => {
      const list = root.root.findByType(FlatList);
      return list.props.renderItem({ item: list.props.data[0] });
    };
    const collapsedGroup = renderCard().props;
    await act(async () => { collapsedGroup.onToggle(collapsedGroup.groupKey); });
    const expandedGroup = renderCard().props;
    expect(expandedGroup.isExpanded).toBe(true);
    let detail!: TestRenderer.ReactTestRenderer;
    await act(async () => { detail = TestRenderer.create(expandedGroup.renderDetail(expandedGroup.records[0])); });
    try {
      expect(detail.root.findAll(node => typeof node.props.onLongPress === 'function')).not.toHaveLength(0);
      const traceText = detail.root.findAllByType(Text).map(node => node.props.children).flat().join('');
      expect(traceText).toContain('追溯码: LOCAL-TRACE-1');
    } finally {
      await act(async () => { detail.unmount(); });
    }
  });
});

describe('outbound internal package labels', () => {
  it('shows the complete registered specification on expansion while saving the original item data', async () => {
    const specification = '川土微,CA-IS2062VW,集成隔离电源,CAN隔离器,独立逻辑电源,封装:SOIC16-WB';
    const pkg = { ...internalPackage(), inventoryCode: 'a', specification, accountKey: voucher().accountKey };
    jest.mocked(database.requireActiveInternalLabel).mockResolvedValueOnce(pkg);
    await scan(no);
    await scan(buildInternalLabel(pkg));

    expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
      expect.objectContaining({ model: pkg.inventoryName, inventory_code: pkg.inventoryCode }), expect.anything(), expect.anything(),
    );
    const renderCard = () => {
      const list = root.root.findByType(FlatList);
      return list.props.renderItem({ item: list.props.data[0] });
    };
    let card!: TestRenderer.ReactTestRenderer;
    await act(async () => { card = TestRenderer.create(renderCard()); });
    try {
      const title = () => card.root.findAllByType(Text).find(node => node.props.children === specification);
      expect(title()?.props).toMatchObject({ numberOfLines: 2, ellipsizeMode: 'tail' });
      await act(async () => { card.root.findAll(node => Boolean(node.props.onPress))[0].props.onPress(); });
      await act(async () => { card.update(renderCard()); });
      expect(title()).toBeDefined();
      expect(title()?.props.numberOfLines).toBeUndefined();
    } finally {
      await act(async () => { card.unmount(); });
    }
  });

  it('matches the ERP code without a binding and distinguishes equal-quantity packages by their registered ID', async () => {
    const first = internalPackage();
    const second = internalPackage('P6Z9H8J4K3R3');
    const firstCode = buildInternalLabel(first);
    const secondCode = buildInternalLabel(second);
    jest.mocked(database.requireActiveInternalLabel).mockImplementation(async code => code === firstCode ? first : second);
    await scan(no);
    await scan(firstCode);
    await scan(secondCode);
    jest.mocked(database.checkMaterialExists).mockResolvedValueOnce({
      material: { ...historical(), package_key: internalLabelPackageKey(first.packageId) },
      isUnpacked: false, canRescan: false,
    });
    await scan(firstCode);

    expect(database.detectRule).not.toHaveBeenCalled();
    expect(database.getInventoryBindingMatchByModel).not.toHaveBeenCalled();
    expect(database.checkMaterialExists).toHaveBeenCalledWith(
      no, first.inventoryName, '', undefined, undefined, '100', undefined, internalLabelPackageKey(first.packageId),
    );
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([material]) => material.package_key))
      .toEqual([first, second].map(pkg => internalLabelPackageKey(pkg.packageId)));
    expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(200);
  });

  it('stops a replaced code or a cross-account specification mismatch before saving', async () => {
    const pkg = internalPackage();
    jest.mocked(database.requireActiveInternalLabel)
      .mockRejectedValueOnce(new Error('该内部标签版本已失效'))
      .mockResolvedValueOnce({ ...pkg, specification: '不同规格' });
    await scan(no);
    await scan(buildInternalLabel(pkg));
    expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('该内部标签版本已失效'), 'error');
    expect(feedbackError).toHaveBeenLastCalledWith('scanFailed');
    await scan(buildInternalLabel(pkg));
    expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('跨账套无法核对内部标签 A 的规格'), 'error');
    expect(feedbackError).toHaveBeenLastCalledWith('wrongAccount');
    jest.mocked(database.requireActiveInternalLabel).mockResolvedValueOnce({ ...pkg, specification: '' });
    await scan(buildInternalLabel(pkg));
    expect(feedbackError).toHaveBeenLastCalledWith('scanFailed');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  });

  it('preserves the registered mixed-case code and exact quantities when passing an internal split to the transaction', async () => {
    const pkg = { ...internalPackage(), inventoryCode: 'Pro.TEST-Mx.00', quantity: 477 };
    const code = buildInternalLabel(pkg);
    jest.mocked(database.requireActiveInternalLabel).mockResolvedValueOnce(pkg);
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(200, no, pkg.inventoryCode));
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'internal-split', shippedRecord: { new_quantity: '200' }, remainingRecord: { new_quantity: '277' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    await scan(no);
    await scan(code);
    expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
    await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });

    expect(database.saveUnpackOperation).toHaveBeenCalledWith(expect.objectContaining({
      material: expect.objectContaining({
        package_key: internalLabelPackageKey(pkg.packageId), raw_content: code, inventory_code: pkg.inventoryCode,
      }),
      createMaterial: expect.objectContaining({ material: expect.objectContaining({ inventory_code: pkg.inventoryCode }) }),
      shippedQuantity: 200, remainingQuantity: 277,
    }));
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(feedbackUnpackComplete).toHaveBeenCalledWith('complete', expect.any(Promise), expect.any(Function));
    expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  });

  it('recovers the vendor label after a confirmed internal scanner frame before any vendor rules are cached', async () => {
    const pkg = internalPackage();
    const code = buildInternalLabel(pkg);
    const vendorRule: database.QRCodeRule = {
      id: 'vendor', name: 'Vendor', description: '', separator: '/',
      fieldOrder: ['model', 'quantity'], isActive: true, created_at: '', updated_at: '',
    };
    jest.mocked(database.getActiveRules).mockResolvedValue([vendorRule]);
    jest.mocked(database.requireActiveInternalLabel).mockResolvedValueOnce(pkg);
    await scan(no);
    await scan(code);
    expect(database.getActiveRules).not.toHaveBeenCalled();
    await scan(`${code}Model A/100`);

    expect(database.requireActiveInternalLabel).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenCalledWith('Model A/100', [vendorRule]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });
});

describe('outbound rule supplier validation', () => {
  const rule = { id: 'rule-supplier', name: '极海标签', separator: '/', supplierId: 'supplier-apm', supplierName: '极海科技' } as database.QRCodeRule;
  const supplier = { id: 'supplier-apm', name: '极海科技', binding_count: 1, created_at: '' };
  const binding = { id: 'binding-a', scan_model: 'Model A', inventory_code: 'A', version: '', supplier: '极海科技', description: '', created_at: '' };

  it('saves a scanned outbound material after the rule supplier matches the material binding', async () => {
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    jest.mocked(database.getInventorySupplierById).mockResolvedValue(supplier);
    jest.mocked(database.getInventoryBindingByCode).mockResolvedValue(binding);
    await scan(no);
    await scan('Model A/100');
    expect(database.getInventorySupplierById).toHaveBeenCalledWith(supplier.id);
    expect(database.getInventoryBindingByCode).toHaveBeenCalledWith('A');
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).toHaveBeenCalledWith(expect.objectContaining({ model: 'Model A', inventory_code: 'A', quantity: 100 }), expect.anything(), expect.anything());
    expect(database.saveSalesReturnWithOrder).not.toHaveBeenCalled();
    expect(database.saveUnpackOperation).not.toHaveBeenCalled();
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['normal outbound', 3000, 100],
    ['sales return', -3000, 100],
    ['unpack outbound', 100, 240],
  ] as const)('blocks a supplier mismatch before any %s business record or print task is created', async (_name, required, quantity) => {
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(required));
    jest.mocked(database.detectRule).mockResolvedValue(rule);
    jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: String(quantity), traceNo: 'SUPPLIER-CHECK' }, customFields: {} });
    jest.mocked(database.getInventorySupplierById).mockResolvedValue(supplier);
    jest.mocked(database.getInventoryBindingByCode).mockResolvedValue({ ...binding, supplier: '珠海博雅科技' });
    await scan(no);
    await scan(`Model A/${quantity}/SUPPLIER-CHECK`);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(database.saveSalesReturnWithOrder).not.toHaveBeenCalled();
    expect(database.saveUnpackOperation).not.toHaveBeenCalled();
    expect(submitUnpackPrintTask).not.toHaveBeenCalled();
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(feedbackSalesReturnSaved).not.toHaveBeenCalled();
    expect(feedbackUnpackRequired).not.toHaveBeenCalled();
    expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
    const alert = jest.mocked(useCustomAlert().showAlert).mock.calls.find(call => call[0] === '规则与物料供应商不一致');
    expect(alert?.[1]).toContain('解析规则「极海标签」所属供应商：极海科技');
    expect(alert?.[1]).toContain('物料绑定中的供应商：珠海博雅科技');
    expect(alert?.[1]).toContain('系统不会自动换用其他规则');
    expect(alert?.[2]?.some(button => button.text === '解析诊断')).toBe(true);
  });

  it('does not interpret a legacy supplier note as an enforced supplier association', async () => {
    jest.mocked(database.detectRule).mockResolvedValue({ ...rule, supplierId: undefined, supplierName: '历史供应商备注' });
    await scan(no);
    await scan('Model A/100');
    expect(database.getInventorySupplierById).not.toHaveBeenCalled();
    expect(database.getInventoryBindingByCode).not.toHaveBeenCalled();
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });
});

it('loads a negative order as returns and releases each saved partial receipt before the whole order completes', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-10000));
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model: 'Model A', quantity: '8000', traceNo: 'RETURN-1', batch: 'B' }, customFields: {},
  });
  await scan(no);
  expect(feedbackSalesReturnOrderReady).toHaveBeenCalledWith('loaded');
  expect(root.root.findByType(UiPageHeader).props.title).toBe('销售退货验收');
  expect(root.root.findByType(WarehouseScanInput).props.actionLabel).toBe('提交退货扫码内容');
  expect(database.getSalesReturnsByOrder).toHaveBeenCalledWith(no, warehouse.id);
  expect(database.upsertOrder).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({ requiredQuantity: 10000, scannedQuantity: 0 });

  await scan('Model A/RETURN-1');

  expect(database.saveSalesReturnWithOrder).toHaveBeenCalledTimes(1);
  expect(database.saveSalesReturnWithOrder).toHaveBeenCalledWith(expect.objectContaining({
    requiredQuantity: 10000,
    material: expect.objectContaining({ quantity: 8000,
      traceNo: 'RETURN-1', customer_name: 'Demo customer', inventory_code: 'A', warehouse_id: warehouse.id }),
  }));
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(database.checkMaterialExists).not.toHaveBeenCalled();
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(feedbackSalesReturnSaved).toHaveBeenCalledWith(false);
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 10000, scannedQuantity: 8000, remainingQuantity: 2000, status: 'partial',
  });
  const progress = root.root.findByType(FlatList).findAllByType(Text).map(node => node.props.children).flat().join('');
  expect(progress).toContain(`应退 ${(10000).toLocaleString()} / 已收 ${(8000).toLocaleString()}`);
  expect(progress).toContain(`待收 ${(2000).toLocaleString()} · 进行中`);
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('本次已放行'), 'success');
});

it.each([[-1, 'current'], [-100, 'complete']] as const)(
  'restores independently saved return history and debounces only repeat reads of the same %s return status', async (quantity, status) => {
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-100));
    const returned: database.SalesReturnRecord = {
      ...historical(Math.abs(quantity)), operation_type: 'sales_return',
      source_kind: 'trace_matched', source_material_ids: ['source-1'],
      notes: '销售退货', returned_at: new Date().toISOString(),
    };
    jest.mocked(database.getSalesReturnsByOrder).mockResolvedValue([returned]);
    await scan(no);
    jest.mocked(feedbackSalesReturnOrderReady).mockClear();
    await scan(no);
    expect(feedbackSalesReturnOrderReady).not.toHaveBeenCalled();
    await tick(2100);
    await scan(no);
    expect(feedbackSalesReturnOrderReady).toHaveBeenCalledTimes(1);
    expect(feedbackSalesReturnOrderReady).toHaveBeenCalledWith(status);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(Math.abs(quantity));
    expectMaterialSummary(`1 明细 / ${Math.abs(quantity)}/100 PCS`);
    expect(database.getMaterialsByOrder).not.toHaveBeenCalled();
  }
);

it('rejects excessive return quantity without opening an outbound unpack modal', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-50));
  await scan(no);
  await scan('Model A/RETURN-1');
  expect(database.saveSalesReturnWithOrder).not.toHaveBeenCalled();
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(feedbackUnpackRequired).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith('returnOverQuantity');
});

it('restores persisted return quantities when the legacy work draft has no ERP snapshot and the warehouse stays the same', async () => {
  await act(async () => { root.unmount(); });
  await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT, JSON.stringify({
    orderNo: no, customerName: 'Demo customer', warehouseId: warehouse.id,
    warehouseName: warehouse.name, updatedAt: new Date().toISOString(),
  }));
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(-10000));
  jest.mocked(database.getSalesReturnsByOrder).mockResolvedValue([{
    ...historical(8000), operation_type: 'sales_return', source_kind: 'trace_matched',
    source_material_ids: ['source-1'], notes: '销售退货', returned_at: new Date().toISOString(),
  }]);
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  expect(root.root.findByType(UiPageHeader).props.title).toBe('销售退货验收');
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 10000, scannedQuantity: 8000, remainingQuantity: 2000,
  });
  expect(database.getSalesReturnsByOrder).toHaveBeenCalledWith(no, warehouse.id);
  expect(database.upsertOrder).not.toHaveBeenCalled();
});

it('keeps a rejected return customer check out of saved progress and does not announce release', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-1000));
  jest.mocked(database.saveSalesReturnWithOrder).mockRejectedValueOnce(new Error('追溯码属于客户A，不属于Demo customer'));
  await scan(no);
  await scan('Model A/RETURN-1');
  expect(feedbackSalesReturnSaved).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('客户A'), 'error');
});

it.each([
  ['duplicate return', new SalesReturnScanRejectionError('追溯码 RETURN-1 已在本退货单登记，本次未录入'), 1],
  ['quantity overflow', new SalesReturnScanRejectionError('退货数量超出应退数量，应退 1000、已收 950、本次 100'), 1],
  ['storage failure', new Error('保存退货记录失败'), 0],
] as const)('shows scan rejection feedback only for an expected sales return interception (%s)', async (_name, error, calls) => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-1000));
  jest.mocked(database.saveSalesReturnWithOrder).mockRejectedValueOnce(error);
  await scan(no);
  await scan('Model A/RETURN-1');

  expect(database.saveSalesReturnWithOrder).toHaveBeenCalledTimes(1);
  expect(mockShowScanRejection).toHaveBeenCalledTimes(calls);
  expect(useToast().showToast).toHaveBeenCalledWith(`处理失败：${error.message}`, 'error');
  expect(feedbackError).toHaveBeenCalledWith('saveFailed');
  expect(feedbackSalesReturnSaved).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
});

it('switches from a completed return into an ordinary outbound order using ordinary validation and speech', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(-100));
  await scan(no);
  await scan('Model A/RETURN-1');
  expect(feedbackSalesReturnSaved).toHaveBeenCalledWith(true);
  const nextNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(200, nextNo));
  await scan(nextNo);
  await scan('Model A/OUTBOUND-1');
  expect(root.root.findByType(UiPageHeader).props.title).toBe('出库扫描');
  expect(database.saveSalesReturnWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.checkMaterialExists).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('switched');
});

it('rejects mixed positive and negative ERP quantities before saving or replacing the active order', async () => {
  await scan(no);
  const nextNo = 'IO-2026-09-06-002';
  const mixed = voucher(-100, nextNo);
  mixed.lines.push({ ...mixed.lines[0], inventoryCode: 'B', quantity: 50 });
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(mixed);
  await scan(nextNo);
  expect(database.saveSalesReturnWithOrder).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('正负混合'), 'error');
});

it('announces the initial order separately from material scan success', async () => {
  await scan(no);

  expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('announces a different order as switched even when the previous order has no scanned materials', async () => {
  await scan(no);
  const nextNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(500, nextNo));
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(nextNo);

  expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('switched');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 500, scannedQuantity: 0,
  });
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it.each([
  [100, 'current'],
  [3000, 'complete'],
] as const)('checks every repeated order but only speaks the changed %s-unit state as %s once', async (quantity, announcement) => {
  await scan(no);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(quantity)]);
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(database.getMaterialsByOrder).mockClear();

  await scan(no);
  await scan(no);

  expect(database.getMaterialsByOrder).toHaveBeenCalledTimes(2);
  expect(database.getMaterialsByOrder).toHaveBeenCalledWith(no, warehouse.id);
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([[announcement]]);
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 3000,
    scannedQuantity: quantity,
    scannedItems: [expect.objectContaining({ id: 'saved-1' })],
  });
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
});

it('waits for current order history to finish restoring before announcing completion', async () => {
  await scan(no);
  let finishHistory!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(
    () => new Promise(resolve => { finishHistory = resolve; })
  );
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(no);

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await act(async () => { finishHistory([historical(3000)]); });
  await tick();

  expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('complete');
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(3000);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('does not announce an order as ready or complete when repeated-order history fails to load', async () => {
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  await scan(no);
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(database.getMaterialsByOrder).mockRejectedValueOnce(new Error('database is busy'));

  await scan(no);

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith(expect.any(String));
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('does not announce completion from old quantities when repeated-order ERP verification fails', async () => {
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  await scan(no);
  await tick(OUTBOUND_VERIFICATION_TTL_MS);
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(fetchSaleDispatchVoucher).mockRejectedValueOnce(new Error('ERP单据已取消'));

  await scan(no);

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith(expect.any(String));
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('shows cached verification without speech and waits for refreshed ERP quantities before reporting readiness', async () => {
  await scan(no);
  const nextNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, nextNo));
  await scan(nextNo);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  let finishVerification!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise(resolve => { finishVerification = resolve; })
  );
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(no);

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expectErpStatus('核验中');
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(3000);
  await act(async () => { finishVerification(voucher(4000)); });
  await tick();

  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([
    ['switched'],
  ]);
  expectErpStatus('已核验');
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 4000, scannedQuantity: 3000, status: 'partial',
  });
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('keeps a following order scan queued until cached ERP verification finishes', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await scan(secondNo);
  let finishVerification!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise(resolve => { finishVerification = resolve; })
  );
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  await scan(no);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  const thirdNo = 'IO-2026-09-06-003';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(700, thirdNo));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  await scan(thirdNo);

  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);

  await act(async () => { finishVerification(voucher()); });
  await tick();

  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([
    ['switched'], ['switched'],
  ]);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(4);
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(700);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it.each([false, true])('gives completion precedence when switching between completed orders (cached destination: %s)', async cached => {
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(database.getMaterialsByOrder).mockImplementation(async orderNo => [{ ...historical(3000), order_no: orderNo }]);
  if (cached) {
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(3000, secondNo));
    await scan(secondNo);
  }
  await scan(no);
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(useToast().showToast).mockClear();
  let finishLoad!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise(resolve => { finishLoad = resolve; })
  );

  await scan(secondNo);

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(useToast().showToast).not.toHaveBeenCalled();
  await act(async () => { finishLoad(voucher(3000, secondNo)); });
  await tick();
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['switchedComplete']]);
  expect(jest.mocked(useToast().showToast).mock.calls).toEqual([['该订单已完成，无需重扫', 'success']]);
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({ scannedQuantity: 3000, status: 'complete' });
  expect(useToast().showToast).not.toHaveBeenCalledWith(expect.stringContaining('切换仓库'), expect.anything());
  expect(useCustomAlert().showConfirm).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('ignores an old visit ERP response without releasing a new visit scan lock', async () => {
  let finishOldLoad!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise(resolve => { finishOldLoad = resolve; })
  );
  await scan(no);
  await act(async () => { mockScreenFocused = false; root.update(<PDAScanScreen />); });
  await act(async () => { mockScreenFocused = true; root.update(<PDAScanScreen />); });
  await tick();
  const secondNo = 'IO-2026-09-06-002';
  let finishCurrentLoad!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise(resolve => { finishCurrentLoad = resolve; })
  );
  await scan(secondNo);

  await act(async () => { finishOldLoad(voucher()); });
  await tick();

  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(root.root.findAllByType(UiToolbarButton)).toHaveLength(0);
  await act(async () => { finishCurrentLoad(voucher(500, secondNo)); });
  await tick();
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({ requiredQuantity: 500, scannedQuantity: 100 });
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ order_no: secondNo }), expect.anything(), expect.anything()
  );
});

it.each(['native', 'button'])('pauses queued material scans after ERP loading fails and recovers by %s', async method => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  let rejectLoad!: (error: Error) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(
    () => new Promise((_, reject) => { rejectLoad = reject; })
  );
  await scan(secondNo);
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();

  await act(async () => { rejectLoad(new Error('ERP unavailable')); });
  await tick(1000);

  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '待处理扫码已暂停', expect.stringContaining('还有 1 条扫码尚未保存'), expect.any(Array), 'warning'
  );
  expectSilentDeferredButton('待处理扫码已暂停', '先核对');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalled();
  const scanner = () => root.root.findByType(WarehouseScanInput).props;
  await pressAlertButton('待处理扫码已暂停', '先核对');
  expect(scanner()).toMatchObject({
    placeholder: '待处理 1 条，点右侧核对', actionIcon: 'list', actionLabel: '核对待处理扫码',
  });
  const alerts = jest.mocked(useCustomAlert().showAlert);
  const alertCount = alerts.mock.calls.length;
  await act(async () => { scanner().onActionPress(); });
  expect(alerts).toHaveBeenCalledTimes(alertCount + 1);
  expect(alerts).toHaveBeenLastCalledWith(
    '待处理扫码已暂停', expect.stringContaining('还有 1 条扫码尚未保存'), expect.any(Array), 'warning'
  );
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  // A premature resume must not consume the package while the wrong order is open.
  await pressAlertButton('待处理扫码已暂停', '继续处理');
  await pressAlertButton('待处理扫码已暂停', '继续处理');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(3000, secondNo));
  if (method === 'button') {
    await act(async () => { scanner().onChangeText(secondNo); });
    expect(scanner().actionIcon).toBeUndefined();
    expect(scanner().actionLabel).toBe('提交出库扫码内容');
    await act(async () => { scanner().onActionPress(); });
    await tick();
  } else {
    await scan(secondNo);
  }
  await pressAlertButton('待处理扫码已暂停', '继续处理');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ order_no: secondNo, raw_content: 'Model A/100' }), expect.anything(), expect.anything()
  );
});

it.each(['legacy-only', 'deleted-warehouse'])('ignores a %s order sample at every scan stage', async variant => {
  await act(async () => { root.unmount(); });
  const customRule = { ...DEFAULT_OUTBOUND_ORDER_RULE, sample: 'CUSTOM-2000-01-01-01', prefix: 'CUSTOM' };
  await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify(customRule));
  await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES, JSON.stringify(
    variant === 'legacy-only' ? { [warehouse.id]: DEFAULT_OUTBOUND_ORDER_RULE } : { removed: customRule }
  ));
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  let finish!: (loaded: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await scan(no);
  await scan('CUSTOM-2026-09-06-01');
  await scan('Model A/100');
  await act(async () => { finish(voucher()); });
  await tick();
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ order_no: no, raw_content: 'Model A/100' }), expect.anything(), expect.anything()
  );
  expect(feedbackError).not.toHaveBeenCalled();
});

it('classifies cold-start scans with restored rules and lets the operator release only the unsupported package', async () => {
  await act(async () => { root.unmount(); });
  await AsyncStorage.setItem(STORAGE_KEYS.OUTBOUND_ORDER_RULE, JSON.stringify({
    ...DEFAULT_OUTBOUND_ORDER_RULE, sample: 'CUSTOM-2000-01-01-01', prefix: 'CUSTOM',
  }));
  let release!: (rows: database.Warehouse[]) => void;
  jest.mocked(database.getAllWarehouses).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockImplementation(async (_account, order) => voucher(3000, order));
  for (const code of [no, 'CUSTOM-2026-09-06-01', 'Model A/BAD/1', secondNo, 'Model A/GOOD/1']) await scan(code);
  await act(async () => { release([warehouse, shanghaiWarehouse]); });
  await tick(1000);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  await pressAlertButton('待处理扫码已暂停', '移除首包并重扫');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ order_no: secondNo, raw_content: 'Model A/GOOD/1' }), expect.anything(), expect.anything()
  );
});

it('does not assign the next package to an order rejected by a full queue', async () => {
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '1' }, customFields: {} });
  let release!: (id: string) => void;
  jest.mocked(database.addMaterialWithOrder).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  await scan('Model A/FIRST/1');
  for (let i = 0; i < 100; i++) await scan(`Model A/${i}/1`);
  await scan('IO-2026-09-06-002');
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('本次未接收'), 'error');
  expect(feedbackError).toHaveBeenLastCalledWith('notReceived');
  await act(async () => { release('saved-first'); });
  await tick();
  await pressAlertButton('待处理扫码已暂停', '继续处理');
  await tick(1000);
  await scan('Model A/AMBIGUOUS/1');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(101);
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('请先重扫订单'), 'error');
  expect(feedbackError).toHaveBeenLastCalledWith('rescanOrderFirst');
  await scan(no);
  await scan('Model A/LAST/1');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(102);
  expect(database.addMaterialWithOrder).toHaveBeenLastCalledWith(
    expect.objectContaining({ order_no: no, raw_content: 'Model A/LAST/1' }), expect.anything(), expect.anything()
  );
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
});

it('keeps material accepted after a queued order attached to that order when the previous load completes', async () => {
  let finishFirst!: (value: ReturnType<typeof voucher>) => void;
  let finishSecond!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher)
    .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { finishSecond = resolve; }));
  const secondNo = 'IO-2026-09-06-002';
  await scan(no);
  await scan(secondNo);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);

  // Resolve A without advancing B's queued processing timer, then accept B's material.
  await act(async () => { finishFirst(voucher()); });
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  await act(async () => { finishSecond(voucher(100, secondNo)); });
  await tick();

  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(
    expect.objectContaining({ order_no: secondNo, quantity: 100 }), expect.anything(), expect.anything()
  );
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(100);
  expect(feedbackError).not.toHaveBeenCalled();
});

it.each([
  ['IO-2026-09-06-01', '苏州仓库'],
  [no, 'B仓'],
])('opens %s in the actual archived ERP warehouse and announces %s', async (orderNo, warehouseName) => {
  await act(async () => { root.unmount(); });
  const actualWarehouse = { ...warehouse, id: 'W-A', name: warehouseName, is_default: false };
  jest.mocked(database.getAllWarehouses).mockResolvedValue([warehouse, shanghaiWarehouse, actualWarehouse]);
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...voucher(3000, orderNo), warehouseName: ` ${warehouseName} ` });
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();

  await scan(orderNo);

  expect(database.getMaterialsByOrder).toHaveBeenCalledWith(orderNo, actualWarehouse.id);
  expect(database.upsertOrder).toHaveBeenCalledWith(orderNo, 'Demo customer', {
    id: actualWarehouse.id, name: actualWarehouse.name,
  });
  expect(database.findOutboundOrderWarehouseConflict).toHaveBeenCalledWith(
    orderNo, actualWarehouse.id, getErpAccountByOutboundOrderNo(orderNo)?.key,
  );
  await scan(orderNo);
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded', warehouseName]]);
  await tick(2100);
  await scan(orderNo);
  expect(feedbackOutboundOrderReady).toHaveBeenLastCalledWith('current', warehouseName);
});

it.each([
  ['IO-2026-09-06-01', warehouse.name],
  [no, shanghaiWarehouse.name],
])('uses the standard order speech for %s in either preset warehouse (%s)', async (orderNo, warehouseName) => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...voucher(3000, orderNo), warehouseName });

  await scan(orderNo);

  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded']]);
});

it.each([
  ['尚未登记', '仓库「尚未登记」未在仓库档案登记'],
  ['', `ERP 未返回单据 ${no} 的仓库`],
])('blocks an unresolvable actual warehouse without falling back (%s)', async (warehouseName, reason) => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...voucher(), warehouseName });

  await scan(no);

  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining(reason), 'error');
  expect(database.upsertOrder).not.toHaveBeenCalled();
  expect(database.getMaterialsByOrder).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
});

it('restores only the first warehouse order and its saved items after a round trip through another warehouse', async () => {
  const secondNo = 'IO-2026-09-06-01';
  const saved: database.MaterialRecord[] = [];
  jest.mocked(fetchSaleDispatchVoucher).mockImplementation(async (_account, orderNo) => voucher(500, orderNo));
  jest.mocked(database.addMaterialWithOrder).mockImplementation(async material => {
    const record = { ...historical(), ...material, id: 'ROUND-' + saved.length };
    saved.push(record);
    return record.id;
  });
  jest.mocked(database.getMaterialsByOrder).mockImplementation(async (orderNo, warehouseId) =>
    saved.filter(record => record.order_no === orderNo && record.warehouse_id === warehouseId));
  await scan(no);
  await scan('Model A/100');
  await scan(secondNo);
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
  await scan('Model A/100');
  await scan(no);
  expect(summaryValue('order')).toBe(no);
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(100);
  expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE))!).id).toBe(warehouse.id);
  expect(saved.map(record => [record.order_no, record.warehouse_id])).toEqual([[no, warehouse.id], [secondNo, shanghaiWarehouse.id]]);
});

it('keeps existing scans in the old warehouse when refreshing an ERP order that was moved', async () => {
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(100)]);
  await scan(no);
  jest.mocked(database.upsertOrder).mockClear();
  jest.mocked(database.getMaterialsByOrder).mockClear();
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...voucher(), warehouseName: shanghaiWarehouse.name });
  jest.mocked(database.findOutboundOrderWarehouseConflict).mockResolvedValue({
    warehouse_id: warehouse.id, warehouse_name: warehouse.name,
  });

  await tick(OUTBOUND_VERIFICATION_TTL_MS + 1);
  await scan(no);

  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining(
    `在「${warehouse.name}」已有扫码记录，ERP 当前仓库为「${shanghaiWarehouse.name}」`,
  ), 'error');
  expect(database.upsertOrder).not.toHaveBeenCalled();
  expect(database.getMaterialsByOrder).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(100);
});

it('keeps the selected warehouse ID when ERP names also match another local warehouse', async () => {
  await act(async () => { root.unmount(); });
  const sameNameWarehouse = { ...warehouse, id: 'W-DUPLICATE', is_default: false };
  jest.mocked(database.getAllWarehouses).mockResolvedValue([sameNameWarehouse, warehouse, shanghaiWarehouse]);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(100)]);
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();

  await scan(no);

  expect(database.getMaterialsByOrder).toHaveBeenCalledWith(no, warehouse.id);
  expect(database.getMaterialsByOrder).not.toHaveBeenCalledWith(no, sameNameWarehouse.id);
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(100);
  expect(database.upsertOrder).toHaveBeenCalledWith(no, expect.any(String), expect.objectContaining({ id: warehouse.id }));
  expect(useToast().showToast).not.toHaveBeenCalledWith(expect.stringContaining('切换仓库'), expect.anything());
});

it('offers an initialization retry without starting the legacy batch writer', async () => {
  await act(async () => { root.unmount(); });
  jest.mocked(database.initDatabase).mockRejectedValueOnce(new Error('database busy'));
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  expect(root.root.findByType(WarehouseScanInput).props.editable).toBe(false);
  expectSilentDeferredButton('出库数据加载失败', '稍后');

  await pressAlertButton('出库数据加载失败', '重新加载');

  expect(root.root.findByType(WarehouseScanInput).props.editable).toBe(true);
  expect(scanQueue.setBatchWriteFunction).not.toHaveBeenCalled();
  expect(scanQueue.startTimer).not.toHaveBeenCalled();
  await scan(no);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
});

it('shows a malformed legacy inbox error without blocking normal initialization or scans', async () => {
  await act(async () => { root.unmount(); });
  jest.mocked(scanQueue.restoreForReview).mockRejectedValue(new Error('历史扫码数据损坏'));
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();

  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '历史扫码缓存异常', expect.stringContaining('历史扫码'), expect.any(Array), 'warning'
  );
  expectSilentDeferredButton('历史扫码缓存异常', '稍后');
  expect(root.root.findByType(WarehouseScanInput).props.editable).toBe(true);
  await scan(no);
  await scan('Model A/100');

  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  expect(scanQueue.startTimer).not.toHaveBeenCalled();
});

it('keeps completed and unfinished materials in the original full list without a status panel or extra toolbar', async () => {
  const twoItems = voucher(3000);
  twoItems.lines.push({ ...twoItems.lines[0], inventoryCode: 'B', specification: 'Model B', quantity: 200 });
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(twoItems);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  await scan(no);

  expect(root.root.findByType(FlatList).props.data.map((item: { inventoryCode: string }) => item.inventoryCode)).toEqual(['A', 'B']);
  const pageText = root.root.findAllByType(Text).map(node => node.props.children).flat().join('');
  expect(pageText).not.toMatch(/最近一笔|物料完成/);
  expect(root.root.findAllByType(UiToolbarButton)).toHaveLength(0);
  await scan('Model A/100');
  expect(feedbackOverQuantity).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();

  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model B', quantity: '200' }, customFields: {} });
  jest.mocked(database.getInventoryBindingMatchByModel).mockResolvedValue({ inventoryCode: 'B', matchKind: 'generic' });
  await scan('Model B/200');

  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderComplete).toHaveBeenCalledTimes(1);
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('使用通用绑定'), 'success');
  expect(root.root.findByType(FlatList).props.data).toHaveLength(2);
  expect(root.root.findByType(FlatList).props.data.every((item: { status: string }) => item.status === 'complete')).toBe(true);
  expect(root.root.findAllByType(UiToolbarButton)).toHaveLength(0);
});

it('keeps legacy persisted scans in review until an operator explicitly chooses recovery', async () => {
  const legacy: QueueItem = {
    id: 'legacy-1', scanData: 'Model A/100', timestamp: Date.now(), status: QueueItemStatus.FAILED,
    parsed: { orderNo: no, model: 'Model A', batch: 'B', quantity: '100', warehouseId: warehouse.id, warehouseName: warehouse.name },
  };
  await act(async () => { root.unmount(); });
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([legacy]);
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick(1000);

  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '发现历史待核对扫码', expect.stringContaining('1 条旧版本扫码'), expect.any(Array), 'warning'
  );
  expectSilentDeferredButton('发现历史待核对扫码', '稍后');
  expect(scanQueue.startTimer).not.toHaveBeenCalled();
  expect(scanQueue.setBatchWriteFunction).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await pressAlertButton('发现历史待核对扫码', '稍后');
  await act(async () => { root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();
  expect(root.root.findByType(AppModalCard).props.title).toBe('历史扫码待核对');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('keeps a historical scan in review if its order cannot be reopened after standby', async () => {
  const legacy: QueueItem = {
    id: 'legacy-standby', scanData: 'Model A/100', timestamp: Date.now(), status: QueueItemStatus.FAILED,
    parsed: { orderNo: no, model: 'Model A', batch: 'B', quantity: '100', warehouseId: warehouse.id, warehouseName: warehouse.name },
  };
  await act(async () => { root.unmount(); });
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([legacy]);
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  await scan(no);
  await pressAlertButton('发现历史待核对扫码', '查看待核对');
  jest.mocked(database.waitForDatabaseConnectionReady).mockClear().mockRejectedValueOnce(new Error('database is closed'));
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  await tick();

  expect(database.waitForDatabaseConnectionReady).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(scanQueue.acknowledgeRecovered).not.toHaveBeenCalled();
  expect(scanQueue.discardReviewed).not.toHaveBeenCalled();
  expect(jest.mocked(useCustomAlert().showAlert).mock.calls.map(([title]) => title)).not.toContain('待处理扫码已暂停');

  expect(root.root.findByType(AppModalCard).props.title).toBe('历史扫码待核对');
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  await tick();
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(scanQueue.acknowledgeRecovered).toHaveBeenCalledTimes(1);
});

it.each([true, false])('revalidates raw legacy scans with current binding rules before manual recovery (bound: %s)', async bound => {
  const legacy: QueueItem = {
    id: 'legacy-review-1', scanData: 'Model A/100', timestamp: Date.now(), status: QueueItemStatus.FAILED,
    parsed: { orderNo: no, model: 'STALE MODEL', batch: 'OLD', quantity: '999', warehouseId: warehouse.id, warehouseName: warehouse.name },
  };
  await act(async () => { root.unmount(); });
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([legacy]);
  jest.mocked(database.getInventoryBindingMatchByModel).mockResolvedValue({
    inventoryCode: bound ? 'A' : null, matchKind: bound ? 'exact' : 'none',
  });
  jest.mocked(database.addMaterialWithOrder).mockResolvedValueOnce('outbound-scan-legacy-review-1');
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  await pressAlertButton('发现历史待核对扫码', '查看待核对');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();

  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  await tick();

  expect(fetchSaleDispatchVoucher).toHaveBeenCalledWith(expect.anything(), no, expect.anything());
  expect(database.detectRule).toHaveBeenCalledWith('Model A/100', expect.any(Array));
  expect(database.getInventoryBindingMatchByModel).toHaveBeenCalledWith('Model A', undefined);
  if (bound) {
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).toHaveBeenCalledWith(expect.objectContaining({
      id: 'outbound-scan-legacy-review-1', order_no: no, model: 'Model A', quantity: 100,
    }), expect.anything(), expect.anything());
    expect(scanQueue.acknowledgeRecovered).toHaveBeenCalledWith('legacy-review-1', 'outbound-scan-legacy-review-1');
  } else {
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(scanQueue.acknowledgeRecovered).not.toHaveBeenCalled();
    expect(feedbackNotBound).toHaveBeenCalledTimes(1);
    expect(scanQueue.discardReviewed).not.toHaveBeenCalled();
  }
});

it.each([false, true])('reloads committed quantities after legacy acknowledgement fails (unpack: %s)', async unpack => {
  const originalQuantity = unpack ? 2500 : 100;
  const legacy: QueueItem = {
    id: 'legacy-commit-1', scanData: `Model A/${originalQuantity}`, timestamp: Date.now(), status: QueueItemStatus.FAILED,
    parsed: { orderNo: no, model: 'Model A', batch: 'B', quantity: String(originalQuantity), warehouseId: warehouse.id, warehouseName: warehouse.name },
  };
  let persisted: database.MaterialRecord[] = [];
  await act(async () => { root.unmount(); });
  jest.mocked(scanQueue.restoreForReview).mockResolvedValue([legacy]);
  jest.mocked(scanQueue.acknowledgeRecovered).mockRejectedValueOnce(new Error('review acknowledgement unavailable'));
  jest.mocked(database.getMaterialsByOrder).mockImplementation(async () => persisted);
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(100));
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', quantity: String(originalQuantity),
  }, customFields: {} });
  if (unpack) {
    jest.mocked(database.saveUnpackOperation).mockImplementationOnce(async options => {
      persisted = [{ ...historical(100), id: options.material.id, isUnpacked: true }];
      return {
        pairId: 'pair-legacy-commit', shippedRecord: { new_quantity: '100' }, remainingRecord: { new_quantity: '2400' },
      } as Awaited<ReturnType<typeof database.saveUnpackOperation>>;
    });
  } else {
    jest.mocked(database.addMaterialWithOrder).mockImplementationOnce(async material => {
      persisted = [{ ...historical(100), id: material.id! }];
      return material.id!;
    });
  }
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await tick();
  await pressAlertButton('发现历史待核对扫码', '查看待核对');
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  await tick();
  if (unpack) {
    await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
    await tick();
  }

  expect(scanQueue.acknowledgeRecovered).toHaveBeenCalledTimes(1);
  expect(database.getMaterialsByOrder).toHaveBeenCalledTimes(2);
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({ scannedQuantity: 100, status: 'complete' });
  if (unpack) {
    expect(feedbackUnpackComplete).toHaveBeenCalledWith('review', expect.any(Promise), expect.any(Function));
    expect(feedbackWarning).not.toHaveBeenCalled();
  } else {
    expect(feedbackWarning).toHaveBeenCalledWith('savedNeedsReview');
  }
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '100' }, customFields: {} });

  await scan('Model A/100');

  expect(feedbackOverQuantity).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(unpack ? 0 : 1);
  expect(database.saveUnpackOperation).toHaveBeenCalledTimes(unpack ? 1 : 0);
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(100);
});

it.each(['failed', 'pending'] as const)('offers manual handling for a %s print task and retries its existing pair ID without creating another unpack', async status => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-existing', model: 'MODEL-X', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status, attempt_count: 1,
    last_error: 'helper unavailable', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  await scan(no);
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '拆包标签待处理', expect.stringContaining('1 笔未提交或需核对的标签任务'), expect.any(Array), 'warning'
  );
  expectSilentDeferredButton('拆包标签待处理', '稍后');
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  await pressAlertButton('拆包标签待处理', '稍后');
  jest.mocked(useCustomAlert().showAlert).mockClear();
  await act(async () => { root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '拆包标签待处理', expect.stringContaining('1 笔未提交或需核对的标签任务'), expect.any(Array), 'warning'
  );
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  const card = root.root.findByType(AppModalCard);
  expect(card.props.subtitle).toContain('核对标签是否实际出纸');
  expect(card.findAllByType(Text).map(row => row.props.children)).toContain(
    `${status === 'failed' ? '失败待处理' : '待提交'} · 尝试 1 次`
  );
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([{ ...task, status: 'submitted' }]);

  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  await tick();

  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  const message = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![1];
  expect(message).toContain('MODEL-X');
  expect(message).toContain('请先核对标签是否已出纸');
  expect(message).toContain('重新提交原任务');
  const confirmation = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!
    .find(button => button.text === '核对并提交');
  expect(confirmation).toBeDefined();
  await act(async () => { confirmation!.onPress?.(); });
  await tick();

  expect(submitUnpackPrintTask).toHaveBeenCalledTimes(1);
  expect(submitUnpackPrintTask).toHaveBeenCalledWith('pair-existing', undefined, { retryConfirmed: true });
  expect(feedbackPrintResult).toHaveBeenCalledTimes(1);
  expect(feedbackPrintResult).toHaveBeenCalledWith('submitted');
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(root.root.findAllByType(UiToolbarButton)).toHaveLength(0);
  expect(root.root.findAllByType(AppModalCard)).toHaveLength(0);
});

it.each(['2026/10/13 08:09', undefined, 'invalid-date'])('renders task update time %p safely below the remainder trace', async updatedAt => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-date', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'failed', attempt_count: 1,
    remainder_traceNo: 'REMAINDER-1', created_at: '', updated_at: updatedAt as string,
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  await scan(no);
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  const texts = root.root.findByType(AppModalCard).findAllByType(Text).map(node => node.props.children).flat().join('');
  expect(texts).toContain('剩余追溯码：REMAINDER-1');
  expect(texts).not.toContain('Invalid Date');
  if (updatedAt === '2026/10/13 08:09') expect(texts).toContain('2026-10-13 08:09');
  else expect(texts).toContain('-');
});

it('keeps a manually skipped task result visible instead of treating it as submitted', async () => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-skipped', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'pending', attempt_count: 0,
    created_at: '', updated_at: '',
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  await scan(no);
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  const skipped = { ...task, status: 'skipped' as const };
  jest.mocked(submitUnpackPrintTask).mockResolvedValueOnce(skipped);
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([skipped]);
  await pressAlertButton('重试标签任务', '核对并提交');
  expect(root.root.findAllByType(AppModalCard)).toHaveLength(1);
  expect(root.root.findByType(AppModalCard).findAllByType(Text).map(row => row.props.children))
    .toContain('按策略跳过 · 尝试 0 次');
  expect(root.root.findAllByType(UiToolbarButton)).toHaveLength(0);
  expect(useToast().showToast).toHaveBeenCalledWith('该供应商标签按策略跳过打印', 'warning');
  expect(feedbackPrintResult).not.toHaveBeenCalled();
  expect(feedbackWarning).not.toHaveBeenCalledWith('unpackPrintPending');
});

it('does not close a new order task list when an old manual retry refresh finishes late', async () => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-old', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'failed', attempt_count: 1,
    created_at: '', updated_at: '',
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  await scan(no);
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  let finishRefresh!: (rows: database.UnpackPrintTask[]) => void;
  jest.mocked(loadUnpackPrintTasks).mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
  const confirmation = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!
    .find(button => button.text === '核对并提交')!;
  await act(async () => { confirmation.onPress?.(); });
  await act(async () => { root.root.findByType(AppModalCard).props.onClose(); });
  const nextNo = 'IO-2026-09-06-002';
  const nextTask = { ...task, pair_id: 'pair-new', order_no: nextNo };
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, nextNo));
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([nextTask]);
  await scan(nextNo);
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  await act(async () => { finishRefresh([{ ...task, status: 'submitted' }]); });
  await tick();
  expect(feedbackPrintResult).not.toHaveBeenCalled();
  expect(feedbackWarning).not.toHaveBeenCalledWith('unpackPrintPending');
  expect(root.root.findAllByType(AppModalCard)).toHaveLength(1);
  expect(root.root.findByType(UiToolbarButton).props.label).toBe('核对后重试');
});

it('keeps an opened task list visible when an automatic unpack submission succeeds', async () => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-automatic', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'pending', attempt_count: 0,
    created_at: '', updated_at: '',
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  await scan(no);
  await pressAlertButton('拆包标签待处理', '稍后');
  let completeAutomatic!: (value: database.UnpackPrintTask) => void;
  jest.mocked(submitUnpackPrintTask).mockImplementationOnce(() => new Promise(resolve => { completeAutomatic = resolve; }));
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '4000', traceNo: 'TRACE-AUTO' }, customFields: {} });
  jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
    pairId: task.pair_id, shippedRecord: { new_quantity: '3000' }, remainingRecord: { new_quantity: '1000' },
  } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
  await scan('Model A/4000/TRACE-AUTO');
  await act(async () => { root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  await tick();
  expect(submitUnpackPrintTask).toHaveBeenCalledWith('pair-automatic', undefined, { retryConfirmed: false });
  await act(async () => { root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  const taskTexts = () => root.root.findByType(AppModalCard).findAllByType(Text).map(row => row.props.children);
  expect(taskTexts()).toContain('正在提交 · 尝试 0 次');
  expect(root.root.findByType(UiToolbarButton).props.disabled).toBe(true);
  const submitted = { ...task, status: 'submitted' as const };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([submitted]);
  await act(async () => { completeAutomatic(submitted); });
  await tick();
  expect(taskTexts()).toContain('已提交同步助手 · 尝试 0 次');
  expect(root.root.findAllByType(AppModalCard)).toHaveLength(1);
  expect(useToast().showToast).toHaveBeenCalledWith('标签任务已提交同步助手', 'success');
  expect(feedbackPrintResult).not.toHaveBeenCalled();
  expect(feedbackWarning).not.toHaveBeenCalledWith('unpackPrintPending');
});

it.each(['failed', 'pending', 'exception'] as const)(
  'warns once about a saved split with an unresolved automatic label task (%s)', async outcome => {
    await scan(no);
    jest.mocked(database.parseWithRule).mockReturnValue({
      standardFields: { model: 'Model A', quantity: '4000', traceNo: 'TRACE-AUTO' }, customFields: {},
    });
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'pair-waiting', shippedRecord: { new_quantity: '3000' }, remainingRecord: { new_quantity: '1000' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    if (outcome === 'exception') jest.mocked(submitUnpackPrintTask).mockRejectedValueOnce(new Error('unknown'));
    else jest.mocked(submitUnpackPrintTask).mockResolvedValueOnce({
      pair_id: 'pair-waiting', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
      shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: outcome, attempt_count: 1,
      created_at: '', updated_at: '',
    });
    await scan('Model A/4000/TRACE-AUTO');
    await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
    await tick();
    expect(database.saveUnpackOperation).toHaveBeenCalledTimes(1);
    expect(submitUnpackPrintTask).toHaveBeenCalledTimes(1);
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    expect(feedbackWarning).not.toHaveBeenCalled();
    expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
    await expect(jest.mocked(feedbackUnpackComplete).mock.calls[0][1]).resolves.toBe('pending');
    expect(feedbackError).not.toHaveBeenCalled();
  },
);

it('reports a resolved failed print task as a warning instead of claiming it was submitted', async () => {
  const task: database.UnpackPrintTask = {
    pair_id: 'pair-failed', order_no: no, warehouse_id: warehouse.id, warehouse_name: warehouse.name,
    shipment_record_id: 'shipped', remainder_record_id: 'remainder', status: 'failed', attempt_count: 2,
    last_error: '助手拒绝打印任务', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([task]);
  jest.mocked(submitUnpackPrintTask).mockResolvedValueOnce(task);
  await scan(no);
  jest.mocked(useToast().showToast).mockClear();
  await pressAlertButton('拆包标签待处理', '查看标签任务');
  await act(async () => { root.root.findByType(UiToolbarButton).props.onPress(); });
  const confirmation = jest.mocked(useCustomAlert().showAlert).mock.calls.at(-1)![2]!
    .find(button => button.text === '核对并提交');
  jest.mocked(loadUnpackPrintTasks).mockResolvedValue([{ ...task, updated_at: new Date(Date.now() + 1000).toISOString() }]);
  await act(async () => { confirmation!.onPress?.(); });
  await tick();

  expect(submitUnpackPrintTask).toHaveBeenCalledWith('pair-failed', undefined, { retryConfirmed: true });
  expect(feedbackWarning).toHaveBeenCalledTimes(1);
  expect(feedbackWarning).toHaveBeenCalledWith('unpackPrintPending');
  expect(feedbackPrintResult).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('助手拒绝打印任务'), 'warning');
  expect(useToast().showToast).not.toHaveBeenCalledWith(expect.any(String), 'success');
  expect(root.root.findByType(UiToolbarButton).props.label).toBe('核对后重试');
  jest.mocked(useCustomAlert().showAlert).mockClear();
  await act(async () => { root.root.findByType(AppModalCard).props.onClose(); });
  await tick();
  expect(useCustomAlert().showAlert).not.toHaveBeenCalledWith('拆包标签待处理', expect.anything(), expect.anything(), expect.anything());
});

it('blocks scans after history read failure, then reloads history when the same order is rescanned', async () => {
  jest.mocked(database.getMaterialsByOrder).mockRejectedValueOnce(new Error('history read failed'));
  await scan(no);
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  await scan(no);
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it('shows a read-only diagnostic for a true rule conflict without saving outbound data', async () => {
  await scan(no);
  const ConflictError = database.QRCodeRuleConflictError as unknown as new (message?: string) => Error;
  jest.mocked(database.detectRule).mockRejectedValueOnce(new ConflictError('规则冲突'));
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
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '解析规则冲突',
    expect.stringContaining('规则冲突诊断\n待处理 1 条已暂停'),
    expect.any(Array),
    'warning'
  );
  expect(feedbackWarning).toHaveBeenCalled();
});

it('retains the first conflicting package through repeated retries and saves all three in order', async () => {
  await scan(no);
  const codes = ['Model A/FIRST/100', 'Model A/NEXT/100', 'Model A/LAST/100'];
  const ConflictError = database.QRCodeRuleConflictError as unknown as new () => Error;
  let rejectFirst!: (error: Error) => void;
  jest.mocked(database.detectRule).mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
    .mockRejectedValueOnce(new ConflictError());
  jest.mocked(buildRuleConflictDiagnostic).mockRejectedValue(new Error('诊断不可用'));
  for (const code of codes) await scan(code);
  await act(async () => { rejectFirst(new ConflictError()); });
  await tick();

  const alert = useCustomAlert();
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(jest.mocked(alert.showAlert).mock.calls.filter(([title]) => title === '解析规则冲突'))
      .toHaveLength(attempt + 1);
    expect(alert.showAlert).toHaveBeenCalledWith('解析规则冲突', expect.stringContaining('待处理 3 条已暂停'), expect.any(Array), 'warning');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    // Mirror the shared alert's visible/hidden transitions before tapping Continue.
    Object.assign(alert, { visible: true });
    await act(async () => { root.update(<PDAScanScreen />); });
    Reflect.deleteProperty(alert, 'visible');
    await act(async () => { root.update(<PDAScanScreen />); });
    await pressAlertButton('待处理扫码已暂停', '继续处理');
  }
  expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([item]) => item.raw_content)).toEqual(codes);
  expect(feedbackSuccess).toHaveBeenCalledTimes(3);
});

it('revokes verification on refresh failure and requires successful recovery', async () => {
  await scan(no);
  expectErpStatus('已核验');
  jest.mocked(fetchSaleDispatchVoucher).mockRejectedValueOnce(new Error('ERP单据已取消'));
  await act(async () => { await root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();
  expectErpStatus('核验失败');
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('已暂停扫码'), 'warning');
  await scan(no);
  expectErpStatus('已核验');
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
});

it('refreshes the failed first ERP order even when no order is active yet', async () => {
  const failedOrderNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockRejectedValue(new Error('ERP暂时不可用'));
  await scan(failedOrderNo);
  expect(summaryValue('order')).toBe('待扫描');
  expectErpStatus('核验失败');

  jest.mocked(fetchSaleDispatchVoucher).mockReset().mockImplementation(async (_account, orderNo) => voucher(3000, orderNo));
  await act(async () => { root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();

  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.some(([, orderNo]) => orderNo === failedOrderNo)).toBe(true);
  expect(summaryValue('order')).toBe(failedOrderNo);
  expectErpStatus('已核验');
});

it('refreshes the failed new order instead of the previous active order', async () => {
  await scan(no);
  const failedOrderNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockRejectedValue(new Error('ERP暂时不可用'));
  await scan(failedOrderNo);
  expect(summaryValue('order')).toBe(no);

  jest.mocked(fetchSaleDispatchVoucher).mockReset().mockImplementation(async (_account, orderNo) => voucher(3000, orderNo));
  await act(async () => { root.root.findByType(UiPageHeader).props.onRightPress(); });
  await tick();

  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.some(([, orderNo]) => orderNo === failedOrderNo)).toBe(true);
  expect(summaryValue('order')).toBe(failedOrderNo);
  expectErpStatus('已核验');
});

it('accepts separate identical no-trace scans, caches page configuration, and avoids per-scan draft writes', async () => {
  await scan(no);
  expectMaterialSummary('1 条明细 / 已扫 0 包');
  const writesBefore = jest.mocked(AsyncStorage.multiSet).mock.calls.filter(([entries]) =>
    entries.some(([key]) => key === STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).length;
  await scan('Model A/100');
  await scan('Model A/100');
  expectMaterialSummary('1 条明细 / 已扫 2 包');
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({ requiredQuantity: 3000, scannedQuantity: 200 });
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(database.getActiveRules).toHaveBeenCalledTimes(1);
  expect(database.getInventoryBindingMatchByModel).toHaveBeenCalledTimes(1);
  expect(jest.mocked(AsyncStorage.multiSet).mock.calls.filter(([entries]) =>
    entries.some(([key]) => key === STORAGE_KEYS.OUTBOUND_WORK_DRAFT))).toHaveLength(writesBefore);
});

it('waits for database recovery across two long standby periods and saves buffered scans once in order', async () => {
  await scan(no);
  const expectedCodes: string[] = [];
  for (const cycle of [1, 2]) {
    jest.setSystemTime(Date.now() + 8 * 60 * 60 * 1000);
    let ready!: () => void;
    jest.mocked(database.waitForDatabaseConnectionReady).mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
    const writesBefore = expectedCodes.length;
    const readsBefore = jest.mocked(database.checkMaterialExists).mock.calls.length;
    const erpReadsBefore = jest.mocked(fetchSaleDispatchVoucher).mock.calls.length;
    for (const pack of ['FIRST', 'NEXT']) {
      const code = `Model A/${cycle}-${pack}/100`;
      expectedCodes.push(code);
      await scan(code);
    }
    expect(database.checkMaterialExists).toHaveBeenCalledTimes(readsBefore);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(writesBefore);
    await act(async () => { ready(); });
    await tick();
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(erpReadsBefore + 1);
    const writes = jest.mocked(database.addMaterialWithOrder).mock.calls.map(([row]) => row);
    expect(writes.map(row => row.raw_content)).toEqual(expectedCodes);
    expect(new Set(writes.map(row => row.id)).size).toBe(expectedCodes.length);
  }
});

it('keeps a scan that failed the database readiness check for explicit retry before any write', async () => {
  await scan(no);
  jest.mocked(database.waitForDatabaseConnectionReady).mockRejectedValueOnce(new Error('database is closed'));
  await scan('Model A/100');
  expect(database.checkMaterialExists).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('本次扫码尚未写入'), 'warning');
  expect(useCustomAlert().showAlert).toHaveBeenCalledWith(
    '待处理扫码已暂停', expect.stringContaining('确认无误后点「继续处理」'), expect.any(Array), 'warning'
  );
  await pressAlertButton('待处理扫码已暂停', '继续处理');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expectMaterialSummary('1 条明细 / 已扫 1 包');
});

it('drops a late database-ready signal after leaving the outbound screen', async () => {
  await scan(no);
  let ready!: () => void;
  jest.mocked(database.waitForDatabaseConnectionReady).mockImplementationOnce(() => new Promise(resolve => { ready = resolve; }));
  await scan('Model A/100');
  await act(async () => { mockScreenFocused = false; root.update(<PDAScanScreen />); });
  await act(async () => { ready(); });
  expect(database.checkMaterialExists).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

it.each(['submitted', 'failed', 'pending'] as const)(
  'reports a one-pack split once with the automatic %s receipt and never adds a second completion', async status => {
    AppState.currentState = 'active';
    const actual = jest.requireActual<typeof import('@/utils/feedback')>('@/utils/feedback');
    jest.mocked(feedbackUnpackRequired).mockImplementationOnce(actual.feedbackUnpackRequired);
    jest.mocked(feedbackUnpackComplete).mockImplementationOnce(actual.feedbackUnpackComplete);
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(100));
    await scan(no);
    jest.mocked(database.parseWithRule).mockReturnValue({
      standardFields: { model: 'Model A', quantity: '150', traceNo: 'ONE-PACK' }, customFields: {},
    });
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'only-pack', shippedRecord: { new_quantity: '100' }, remainingRecord: { new_quantity: '50' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    jest.mocked(submitUnpackPrintTask).mockResolvedValueOnce({ status } as database.UnpackPrintTask);
    await scan('Model A/150/ONE-PACK');
    expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
    expect(feedbackUnpackComplete).not.toHaveBeenCalled();
    await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
    await tick();
    expect(database.saveUnpackOperation).toHaveBeenCalledTimes(1);
    expect(submitUnpackPrintTask).toHaveBeenCalledTimes(1);
    expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
    const [state, receipt] = jest.mocked(feedbackUnpackComplete).mock.calls[0];
    expect(state).toBe('complete');
    await expect(receipt).resolves.toBe(status === 'submitted' ? 'ok' : 'pending');
    expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(feedbackWarning).not.toHaveBeenCalled();
    expect(feedbackPrintResult).not.toHaveBeenCalled();
    await tick(1000);
    const speech = require('expo-speech') as typeof import('expo-speech');
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '需要拆包', status === 'submitted' ? '拆包完成，本单已扫齐' : '本单已扫齐，标签待处理',
    ]);
  }
);

it.each([[100, 'complete'], [99, 'partial']] as const)(
  'only announces a five-code split as complete with four full codes (last history %i)', async (quantity, state) => {
    const order = voucher(100);
    const others = ['B', 'C', 'D', 'E'];
    order.lines.push(...others.map(code => ({ ...order.lines[0], inventoryCode: code, specification: 'Model ' + code })));
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(order);
    jest.mocked(database.getMaterialsByOrder).mockResolvedValue(others.map(code => ({
      ...historical(code === 'E' ? quantity : 100), id: 'saved-' + code, model: 'Model ' + code, inventory_code: code,
    })));
    await scan(no);
    let resolvePrint!: (task: database.UnpackPrintTask) => void;
    jest.mocked(submitUnpackPrintTask).mockReturnValueOnce(new Promise(resolve => { resolvePrint = resolve; }));
    jest.mocked(database.parseWithRule).mockReturnValue({
      standardFields: { model: 'Model A', quantity: '150', traceNo: 'FIFTH' }, customFields: {},
    });
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'fifth-pack', shippedRecord: { new_quantity: '100' }, remainingRecord: { new_quantity: '50' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    await scan('Model A/150/FIFTH');
    await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
    await tick();
    expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
    const [result, receipt] = jest.mocked(feedbackUnpackComplete).mock.calls[0];
    expect(result).toBe(state);
    expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
    const next = 'IO-2026-09-06-002';
    jest.mocked(database.getMaterialsByOrder).mockResolvedValue([]);
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, next));
    await scan(next);
    expect(feedbackOutboundOrderReady).toHaveBeenLastCalledWith('switched');
    await act(async () => { resolvePrint({ status: 'failed' } as database.UnpackPrintTask); });
    await expect(receipt).resolves.toBe('stale');
    expect(feedbackWarning).not.toHaveBeenCalledWith('unpackPrintPending');
    expect(submitUnpackPrintTask).toHaveBeenCalledTimes(1);
  }
);

it('silences immediate order rescans after a final commit but permits a later status check', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(100));
  await scan(no);
  await scan('Model A/100');
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(100)]);
  await scan(no);
  await scan(no);
  expect(feedbackOutboundOrderComplete).toHaveBeenCalledTimes(1);
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded']]);
  await tick(2100);
  await scan(no);
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded'], ['complete']]);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
});

it('announces once when the last ERP material is committed', async () => {
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model: 'Model A', quantity: '3000' },
    customFields: {},
  });

  await scan('Model A/3000');

  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderComplete).toHaveBeenCalledTimes(1);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith('本单已扫齐，可扫下一单', 'success');
});

it('reuses the same order verification for 15 minutes without extending it after each package', async () => {
  let verifiedAt = 0;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(async () => {
    verifiedAt = Date.now();
    return voucher();
  });
  await scan(no);
  expectErpStatus('已核验');
  await scan('Model A/100');
  await tick(5 * 60 * 1000);
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);

  await tick(verifiedAt + OUTBOUND_VERIFICATION_TTL_MS - 1000 - Date.now());
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(3);

  await tick(verifiedAt + OUTBOUND_VERIFICATION_TTL_MS - Date.now());
  expectErpStatus('待核验');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  expectErpStatus('已核验');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(4);
});

it('refreshes expired verification before recording the next package and routes by order account', async () => {
  await scan(no);
  await scan('Model A/100');
  await tick(OUTBOUND_VERIFICATION_TTL_MS);
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100));
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  const shanghaiNo = 'IO-2026-09-06-01';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(500, shanghaiNo));
  await scan(shanghaiNo);
  await scan('Model A/100');
  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.at(-1)?.[0].key).toBe('shanghai-chipmunk');
  expect(jest.mocked(database.addMaterialWithOrder).mock.calls.at(-1)?.[0].warehouse_id).toBe('W2');
});

it.each(['immediate reduction', 'immediate removal', 'expired reduction'])('revalidates an unpack before saving: %s', async change => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(1500));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/100');
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  if (change === 'expired reduction') await tick(OUTBOUND_VERIFICATION_TTL_MS);
  const revised = voucher(1200);
  if (change === 'immediate removal') revised.lines[0].inventoryCode = 'B';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(revised);
  await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('ERP需求或已扫数量已变化'), 'error');
  expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
  expect(feedbackUnpackComplete).not.toHaveBeenCalled();
});

it('can cancel unpack verification before the split starts and ignores its late ERP response', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(1500));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/2500');
  let verified!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockReturnValueOnce(new Promise(resolve => { verified = resolve; }));
  let confirmation!: Promise<void>;
  await act(async () => { confirmation = root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  await act(async () => { root.root.findByType(AppModalCard).props.footer.props.onSecondaryPress(); });
  await act(async () => { verified(voucher(1500)); await confirmation; });
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
});

it('keeps a new scan locked when the previous unpack cancel timer fires', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(1500));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/2500');
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '100' }, customFields: {} });
  let ready!: () => void;
  jest.mocked(database.waitForDatabaseConnectionReady).mockClear().mockReturnValueOnce(new Promise(resolve => { ready = resolve; }));
  await act(async () => { root.root.findByType(AppModalCard).props.footer.props.onSecondaryPress(); });
  await scan('Model A/100');
  await scan('Model B/100');
  expect(database.waitForDatabaseConnectionReady).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  await act(async () => { ready(); });
  await tick();
  expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([material]) => material.raw_content))
    .toEqual(['Model A/100', 'Model B/100']);
});

it('can close a committed split during the list refresh and submits its original print job once', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(1500));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/2500');
  jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
    pairId: 'slow-list', shippedRecord: { new_quantity: '1500' }, remainingRecord: { new_quantity: '1000' },
  } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
  let refresh!: (records: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockReturnValueOnce(new Promise(resolve => { refresh = resolve; }));
  let confirmation!: Promise<void>;
  await act(async () => { confirmation = root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  expect(root.root.findByType(AppModalCard).props.footer.props.secondaryLabel).toBe('关闭');
  await act(async () => { root.root.findByType(AppModalCard).props.footer.props.onSecondaryPress(); });
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '100' }, customFields: {} });
  await scan('Model A/100');
  expectMaterialSummary('1 条明细 / 已扫 1 包');
  await act(async () => { refresh([]); await confirmation; });
  expectMaterialSummary('1 条明细 / 已扫 1 包');
  expect(database.saveUnpackOperation).toHaveBeenCalledTimes(1);
  expect(submitUnpackPrintTask).toHaveBeenCalledTimes(1);
  expect(submitUnpackPrintTask).toHaveBeenCalledWith('slow-list', undefined, { retryConfirmed: false });
});

it('commits a merged-line unpack only once when confirmation is tapped twice', async () => {
  const merged = voucher(1000);
  merged.lines.push({ ...merged.lines[0], quantity: 500 });
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(merged);
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/100');
  expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
  expect(feedbackUnpackComplete).not.toHaveBeenCalled();
  let completeWrite!: (value: Awaited<ReturnType<typeof database.saveUnpackOperation>>) => void;
  jest.mocked(database.saveUnpackOperation).mockImplementationOnce(() => new Promise(resolve => { completeWrite = resolve; }));
  let confirmation!: Promise<void>;
  await act(async () => {
    const confirm = root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress;
    confirmation = confirm();
    await confirm();
  });
  expect(feedbackUnpackComplete).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(AppModalCard).props.onClose(); });
  expect(useToast().showToast).toHaveBeenCalledWith('正在保存扫码，请处理完成后返回', 'warning');
  expect(root.root.findByType(AppModalCard).props.footer.props.primaryDisabled).toBe(true);
  await act(async () => {
    completeWrite({
      pairId: 'pair', shippedRecord: { new_quantity: '1500' }, remainingRecord: { new_quantity: '1000' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    await confirmation;
  });
  expect(database.saveUnpackOperation).toHaveBeenCalledTimes(1);
  expect(database.saveUnpackOperation).toHaveBeenCalledWith(expect.objectContaining({
    shippedQuantity: 1500, remainingQuantity: 1000,
  }));
  expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
  expect(feedbackUnpackComplete).toHaveBeenCalledWith('complete', expect.any(Promise), expect.any(Function));
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(feedbackSuccess).not.toHaveBeenCalled();
});

it.each([false, true])('announces unpack completion only for committed data (list refresh fails instead of save: %s)', async saved => {
  const partialOrder = voucher(200);
  partialOrder.lines.push({
    ...partialOrder.lines[0],
    inventoryCode: 'B',
    inventoryName: 'Model B',
    specification: 'Model B',
    quantity: 100,
  });
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(partialOrder);
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: { model: 'Model A', quantity: '2500' }, customFields: {} });
  await scan('Model A/2500');
  if (saved) {
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'pair', shippedRecord: { new_quantity: '200' }, remainingRecord: { new_quantity: '2300' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    jest.mocked(database.getMaterialsByOrder).mockRejectedValueOnce(new Error('list refresh failed'));
  } else {
    jest.mocked(database.saveUnpackOperation).mockRejectedValueOnce(new Error('database write failed'));
  }
  await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  expect(feedbackUnpackComplete).toHaveBeenCalledTimes(saved ? 1 : 0);
  if (saved) expect(feedbackUnpackComplete).toHaveBeenCalledWith('partial', expect.any(Promise), expect.any(Function));
  expect(feedbackOutboundOrderComplete).toHaveBeenCalledTimes(0);
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith(
    expect.stringContaining(saved ? '拆包完成：' : '拆包失败'), saved ? 'success' : 'error'
  );
});

it('waits for confirmation to allocate a trace and reuses the operation ID on write retry', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(200));
  await scan(no);
  const sourceTraceNo = 'ORIGINAL-5';
  const code = `Model A/2500/${sourceTraceNo}`;
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model: 'Model A', quantity: '2500', traceNo: sourceTraceNo }, customFields: {},
  });
  const dialog = () => root.root.findByType(AppModalCard);
  const showsTracePlaceholder = () => root.root.findAllByType(Text).some(
    node => node.props.children === '确认后自动生成'
  );

  await scan(code);
  expect(showsTracePlaceholder()).toBe(true);
  await act(async () => { dialog().props.onClose(); });
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  await scan(code);
  expect(showsTracePlaceholder()).toBe(true);
  expect(feedbackUnpackRequired).toHaveBeenCalledTimes(2);
  expect(database.getNextUnpackIndex).not.toHaveBeenCalled();
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  expect(feedbackUnpackComplete).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();

  const save = jest.mocked(database.saveUnpackOperation);
  save.mockRejectedValueOnce(new Error('database write failed'));
  await act(async () => { await dialog().props.footer.props.onPrimaryPress(); });
  expect(showsTracePlaceholder()).toBe(true);
  expect(save).toHaveBeenCalledTimes(1);
  expect(submitUnpackPrintTask).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
  expectMaterialSummary('1 条明细 / 已扫 0 包');

  const committedTraceNo = 'ORIGINAL-12';
  save.mockResolvedValueOnce({
    pairId: 'committed-pair',
    shippedRecord: { new_quantity: '200', new_traceNo: committedTraceNo },
    remainingRecord: { new_quantity: '2300', new_traceNo: 'ORIGINAL-13' },
  } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
  await act(async () => { await dialog().props.footer.props.onPrimaryPress(); });
  expect(save).toHaveBeenCalledTimes(2);
  const [first, retry] = save.mock.calls.map(([options]) => options);
  expect(first.operationId).toBe(`outbound-unpack:${first.material.id}`);
  expect(retry.operationId).toBe(first.operationId);
  expect(retry.material.traceNo).toBe(sourceTraceNo);
  expect(first).not.toHaveProperty('newTraceNo');
  expect(retry).not.toHaveProperty('newTraceNo');
  expect(database.getNextUnpackIndex).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    scannedQuantity: 200, scannedItems: [expect.objectContaining({ traceNo: committedTraceNo })],
  });
  expectMaterialSummary('1 条明细 / 已扫 1 包');
  expect(submitUnpackPrintTask).toHaveBeenCalledWith('committed-pair', undefined, { retryConfirmed: false });
});

it('keeps the complete model, specification and carton visible within the unpack form scroll area', async () => {
  const model = 'APM32F402TBU7-'.repeat(8) + 'MODEL-END';
  const specification = 'QFN36 encapsulated sample '.repeat(12) + 'SPEC-END';
  const carton = 'BOX-801204300036-'.repeat(8) + 'CARTON-END';
  const order = voucher(200);
  order.lines[0].specification = specification;
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(order);
  jest.mocked(database.detectRule).mockResolvedValue({
    id: 'rule', name: 'Rule', separator: '/', packagingFields: ['sourceNo'],
  } as database.QRCodeRule);
  jest.mocked(database.parseWithRule).mockReturnValue({
    standardFields: { model, quantity: '2500', sourceNo: carton }, customFields: {},
  });

  await scan(no);
  await scan(`${model}/2500/${carton}`);

  const dialog = root.root.findByType(AppModalCard);
  expect(dialog.props.title).toBe('拆包出库');
  const body = dialog.findAllByType(View).find(view => view.props.testID === 'app-modal-card-body')!;
  const scroll = body.findByType(ScrollView);
  const displayedValues = scroll.findAllByType(Text);
  for (const value of [model, specification, `原箱号 ${carton}，确认后为两份标签分别编号`]) {
    expect(displayedValues.find(text => text.props.children === value)?.props).toMatchObject({ selectable: true });
    expect(displayedValues.find(text => text.props.children === value)?.props.numberOfLines).toBeUndefined();
  }
  expect(dialog.findAllByType(View).find(view => view.props.testID === 'app-modal-card-footer')?.findAllByType(Text)
    .some(text => text.props.children === '确认拆包')).toBe(true);
  expect(database.saveUnpackOperation).not.toHaveBeenCalled();
});

describe('outbound trace matches with an unknown historical warehouse', () => {
  const warning = '历史出库记录缺少仓库，请核对';
  const traceNo = 'LEGACY-TRACE';

  function mockLegacyMatch(quantity: number, canRescan: boolean) {
    jest.mocked(database.parseWithRule).mockReturnValue({
      standardFields: { model: 'Model A', quantity: String(quantity), traceNo }, customFields: {},
    });
    jest.mocked(database.checkMaterialExists).mockResolvedValueOnce({
      material: { ...historical(quantity), order_no: 'PREVIOUS', warehouse_id: undefined, traceNo },
      isUnpacked: false, canRescan, warning,
    });
  }

  it('shows the historical warehouse warning and does not save a blocked scan', async () => {
    await scan(no);
    mockLegacyMatch(20, false);
    await scan(`Model A/20/${traceNo}`);

    expect(useToast().showToast).toHaveBeenLastCalledWith(warning, 'warning');
    expect(feedbackDuplicate).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  });

  it('keeps the warehouse warning with the successful scan and plays the success feedback', async () => {
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(200));
    await scan(no);
    const toast = jest.mocked(useToast().showToast);
    toast.mockClear();
    mockLegacyMatch(20, true);
    await scan(`Model A/20/${traceNo}`);

    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls).toEqual([[`已扫：Model A，剩余 180\n${warning}`, 'success']]);
    expect(feedbackSuccess).toHaveBeenCalledTimes(1);
  });

  it('carries the warehouse warning through split confirmation and successful recording', async () => {
    const partialOrder = voucher(200);
    partialOrder.lines.push({
      ...partialOrder.lines[0], inventoryCode: 'B', inventoryName: 'Model B', specification: 'Model B', quantity: 100,
    });
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(partialOrder);
    await scan(no);
    mockLegacyMatch(2500, true);
    await scan(`Model A/2500/${traceNo}`);

    const modal = root.root.findByType(AppModalCard);
    expect(modal.props.subtitle).toContain(warning);
    expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
    jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
      pairId: 'pair', shippedRecord: { new_quantity: '200' }, remainingRecord: { new_quantity: '2300' },
    } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
    await act(async () => { await modal.props.footer.props.onPrimaryPress(); });

    expect(database.saveUnpackOperation).toHaveBeenCalledTimes(1);
    expect(useToast().showToast).toHaveBeenCalledWith(`拆包完成：出库 200，剩余 2300\n${warning}`, 'success');
    expect(useToast().showToast).toHaveBeenLastCalledWith(`标签任务已提交同步助手\n${warning}`, 'success');
    expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
  });
});

it('counts an available 20-unit remainder first and splits only 180 from a fresh package for a 200-unit order', async () => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(200));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', quantity: '20', traceNo: 'REMAINDER-2',
  }, customFields: {} });
  jest.mocked(database.checkMaterialExists).mockResolvedValueOnce({
    material: { ...historical(), order_no: 'PREVIOUS', isUnpacked: true, remaining_quantity: '20' },
    isUnpacked: true, canRescan: true,
  });
  await scan('Model A/20/REMAINDER-2');
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(expect.objectContaining({
    quantity: 20, traceNo: 'REMAINDER-2',
  }), expect.anything(), expect.anything());
  expect(feedbackUnpackRequired).not.toHaveBeenCalled();
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', quantity: '2500', traceNo: 'FRESH',
  }, customFields: {} });
  await scan('Model A/2500/FRESH');
  expect(feedbackUnpackRequired).toHaveBeenCalledTimes(1);
  jest.mocked(database.saveUnpackOperation).mockResolvedValueOnce({
    pairId: 'pair', shippedRecord: { new_quantity: '180' }, remainingRecord: { new_quantity: '2320' },
  } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
  await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  expect(database.saveUnpackOperation).toHaveBeenCalledWith(expect.objectContaining({
    shippedQuantity: 180, remainingQuantity: 2320,
  }));
  expect(feedbackUnpackComplete).toHaveBeenCalledTimes(1);
  expect(feedbackUnpackComplete).toHaveBeenCalledWith('complete', expect.any(Promise), expect.any(Function));
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
});

it.each(['2617', ''])('shows production date %j instead of repeating the model in expanded ERP details', async productionDate => {
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([
    { ...historical(), productionDate, version: 'V2', traceNo: 'TRACE-1' },
  ]);
  await scan(no);
  const renderCard = () => {
    const list = root.root.findByType(FlatList);
    return list.props.renderItem({ item: list.props.data[0] });
  };
  let card!: TestRenderer.ReactTestRenderer;
  await act(async () => { card = TestRenderer.create(renderCard()); });
  try {
    await act(async () => { card.root.findAll(node => Boolean(node.props.onPress))[0].props.onPress(); });
    await act(async () => { card.update(renderCard()); });
    const detail = card.root.findAll(node => Boolean(node.props.onLongPress))[0];
    const text = detail.findAllByType(Text).map(node => node.props.children).flat().join('');
    expect(text).toContain(`生产日期: ${productionDate || '-'}`);
    expect(text).not.toContain('Model A');
    for (const expected of ['版本: V2', '数量 100', '批次: B', '追溯码: TRACE-1']) expect(text).toContain(expected);
    expect(card.root.findAllByType(Text).some(node => node.props.children === 'Model A')).toBe(true);
  } finally {
    await act(async () => { card.unmount(); });
  }
});

it('keeps committed-before-success feedback and processes queued scans serially', async () => {
  await scan(no);
  let completeWrite!: (value: string) => void;
  jest.mocked(database.addMaterialWithOrder).mockImplementationOnce(() => new Promise(resolve => { completeWrite = resolve; }));
  await scan('Model A/100');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  await scan('960');
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  await act(async () => { completeWrite('first'); });
  await tick(5);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  expect(feedbackSuccess).toHaveBeenCalledTimes(2);
});

it('announces a failed material save without claiming success or advancing order quantities', async () => {
  await scan(no);
  jest.mocked(database.addMaterialWithOrder).mockRejectedValueOnce(new Error('database is busy'));

  await scan('Model A/100');

  expect(feedbackError).toHaveBeenCalledWith('saveFailed');
  expect(feedbackSuccess).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
});

it.each([false, true])('allows re-splitting after deleting shipped material (history refresh fails: %s)', async refreshFails => {
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue(voucher(1500));
  await scan(no);
  jest.mocked(database.parseWithRule).mockReturnValue({ standardFields: {
    model: 'Model A', quantity: '2500', traceNo: 'ORIGINAL',
  }, customFields: {} });
  jest.mocked(database.saveUnpackOperation).mockResolvedValue({
    pairId: 'pair', shippedRecord: { new_quantity: '1500', new_traceNo: 'ORIGINAL-1' },
    remainingRecord: { new_quantity: '1000', new_traceNo: 'ORIGINAL-2' },
  } as Awaited<ReturnType<typeof database.saveUnpackOperation>>);
  await scan('Model A/2500/ORIGINAL');
  jest.mocked(database.getMaterialsByOrder).mockImplementation(async () => [{
    ...historical(1500),
    id: jest.mocked(database.saveUnpackOperation).mock.calls.at(-1)![0].material.id,
    isUnpacked: true,
  }]);
  await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  await tick();
  const list = root.root.findByType(FlatList);
  let card: TestRenderer.ReactTestRenderer;
  await act(async () => { card = TestRenderer.create(list.props.renderItem({ item: list.props.data[0] })); });
  await act(async () => { card!.root.findAll(node => Boolean(node.props.onPress))[0].props.onPress(); });
  await act(async () => { card!.update(root.root.findByType(FlatList).props.renderItem({ item: root.root.findByType(FlatList).props.data[0] })); });
  await act(async () => { card!.root.findAll(node => Boolean(node.props.onLongPress))[0].props.onLongPress(); });
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([]);
  if (refreshFails) jest.mocked(database.getMaterialsByOrder).mockRejectedValueOnce(new Error('database is busy'));
  await act(async () => { jest.mocked(useCustomAlert().showConfirm).mock.calls.at(-1)![2](); });
  await tick();
  expect(database.deleteMaterial).toHaveBeenCalledWith(jest.mocked(database.saveUnpackOperation).mock.calls[0][0].material.id);
  await scan('Model A/2500/ORIGINAL');
  expect(root.root.findByType(FlatList).props.data[0].scannedQuantity).toBe(0);
  await act(async () => { await root.root.findByType(AppModalCard).props.footer.props.onPrimaryPress(); });
  expect(database.saveUnpackOperation).toHaveBeenCalledTimes(2);
  await act(async () => { card!.unmount(); });
});

it.each(['123', 'MD85E33YA2', 'IC.00000305.01', 'ABC-123', '123\r\n'])(
  'silently ignores delimiter-free material code %j before and after selecting an order', async code => {
    await scan(code);
    expect(useToast().showToast).not.toHaveBeenCalled();
    expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
    await scan(no);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    await tick(OUTBOUND_VERIFICATION_TTL_MS);
    jest.clearAllMocks();
    await scan(code);
    expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(database.getInventoryCodeByModel).not.toHaveBeenCalled();
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(database.saveUnpackOperation).not.toHaveBeenCalled();
    expect(useToast().showToast).not.toHaveBeenCalled();
    expect(feedbackSuccess).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    expect(feedbackWarning).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
    await scan('Model A/100');
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  }
);

it('allows a configured space delimiter and still validates structured codes with no matching rule', async () => {
  const rule = { id: 'space-rule', name: 'Space', separator: ' ' } as database.QRCodeRule;
  jest.mocked(database.getActiveRules).mockResolvedValue([rule]);
  await scan(no);
  await scan('MD85E33YA2 100');
  expect(database.detectRule).toHaveBeenCalledWith('MD85E33YA2 100', [rule]);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  jest.mocked(database.detectRule).mockResolvedValueOnce(null);
  await scan('Unknown/100');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(useToast().showToast).toHaveBeenCalledWith('请核对标签，或到设置中检查规则', 'error', '未匹配解析规则');
});

it('starts the cached order live query while local restoration is still pending and applies it only afterward', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await scan(secondNo);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  let finishLocalRestore!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishLocalRestore = resolve; }));
  // Force the cache to win; live ERP still completes while local restoration waits.
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() =>
    new Promise(resolve => { setTimeout(() => resolve(voucher(4000)), 0); }));
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(no);

  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.at(-1)?.[2]).toEqual({ bypassCache: true });
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
  expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();

  await act(async () => { finishLocalRestore([historical(3000)]); });
  await tick();
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 4000, scannedQuantity: 3000, status: 'partial',
  });
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['switched']]);
});

it('handles an early cached live-query rejection without accepting the old cached quantities', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await scan(secondNo);
  const previousDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
  const previousOrderWrites = jest.mocked(database.upsertOrder).mock.calls.length;
  let finishLocalRestore!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishLocalRestore = resolve; }));
  // This case specifically exercises a cached result followed by failed verification.
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() =>
    new Promise((_, reject) => { setTimeout(() => reject(new Error('ERP temporarily unavailable')), 0); }));
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(no);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  await act(async () => { finishLocalRestore([historical(3000)]); });
  await tick();
  await scan('Model A/100');

  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith('orderUnverified');
  expect(database.upsertOrder).toHaveBeenCalledTimes(previousOrderWrites);
  expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(previousDraft);
});

it('does not apply a prefetched cached query when local restoration finishes after leaving the page', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await scan(secondNo);
  const previousDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
  const previousOrderWrites = jest.mocked(database.upsertOrder).mock.calls.length;
  let finishLocalRestore!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishLocalRestore = resolve; }));
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() =>
    new Promise(resolve => { setTimeout(() => resolve(voucher(4000)), 0); }));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  await scan(no);

  await act(async () => { mockScreenFocused = false; root.update(<PDAScanScreen />); });
  await act(async () => { finishLocalRestore([historical(3000)]); });
  await tick();
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
  expect(database.upsertOrder).toHaveBeenCalledTimes(previousOrderWrites);
  expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(previousDraft);
});

it('does not restart verification freshness when a prefetched response waits beyond the verification window for local restoration', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await scan(secondNo);
  const orderWritesBefore = jest.mocked(database.upsertOrder).mock.calls.length;
  const previousDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue([historical(3000)]);
  let finishLocalRestore!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishLocalRestore = resolve; }));
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() =>
    new Promise(resolve => { setTimeout(() => resolve(voucher(3000)), 0); }));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  await scan(no);
  await tick(OUTBOUND_VERIFICATION_TTL_MS);
  await act(async () => { finishLocalRestore([historical(3000)]); });
  await tick();

  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  // 预览不落盘；过期实时结果不能改写订单元数据或最后已确认的草稿。
  expect(database.upsertOrder).toHaveBeenCalledTimes(orderWritesBefore);
  expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(previousDraft);
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(feedbackError).toHaveBeenCalledWith('orderLoadFailed');
});

it.each(['IO-2026-11-12-01', 'IO-2026-11-12-001'])(
  'previews cached %s without redundant header reads or writes and persists the live result once', async orderNo => {
    const account = getErpAccountByOutboundOrderNo(orderNo)!;
    const nextNo = `IO-2026-11-12-${'2'.padStart(account.sequenceLength, '0')}`;
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(3000, orderNo));
    await scan(orderNo);
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, nextNo));
    await scan(nextNo);
    const confirmedDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
    let finishVerification!: (value: ReturnType<typeof voucher>) => void;
    jest.mocked(fetchSaleDispatchVoucher).mockClear().mockImplementationOnce(
      () => new Promise(resolve => { finishVerification = resolve; }),
    );
    jest.mocked(database.getOrder).mockClear();
    jest.mocked(database.upsertOrder).mockClear();
    jest.mocked(AsyncStorage.multiSet).mockClear();
    jest.mocked(feedbackOutboundOrderReady).mockClear();
    jest.mocked(feedbackOutboundOrderComplete).mockClear();
    const draftWrites = () => jest.mocked(AsyncStorage.multiSet).mock.calls.filter(([entries]) =>
      entries.some(([key]) => key === STORAGE_KEYS.OUTBOUND_WORK_DRAFT));

    await scan(orderNo);
    expect(summaryValue('order')).toBe(orderNo);
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(database.getOrder).not.toHaveBeenCalled();
    expect(database.upsertOrder).not.toHaveBeenCalled();
    expect(draftWrites()).toHaveLength(0);
    expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(confirmedDraft);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(feedbackOutboundOrderComplete).not.toHaveBeenCalled();

    const fresh = { ...voucher(4000, orderNo), customerName: 'Refreshed customer' };
    await act(async () => { finishVerification(fresh); });
    await tick();
    expect(database.getOrder).not.toHaveBeenCalled();
    expect(database.upsertOrder).toHaveBeenCalledTimes(1);
    expect(database.upsertOrder).toHaveBeenCalledWith(orderNo, fresh.customerName,
      expect.objectContaining({ name: account.expectedWarehouseName }));
    expect(draftWrites()).toHaveLength(1);
    expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT))!))
      .toMatchObject({ orderNo, customerName: fresh.customerName });
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  },
);

it('shares missing-code lookups by model and version within a 30-record restore, then reloads binding edits', async () => {
  const records = Array.from({ length: 30 }, (_, index) => ({
    ...historical(100), id: `restore-${index}`, inventory_code: '', version: index % 2 ? 'V1' : 'V2',
  }));
  jest.mocked(database.getMaterialsByOrder).mockResolvedValue(records);
  jest.mocked(database.getInventoryCodeByModel).mockClear().mockResolvedValue('A');
  await scan(no);
  expect(database.getInventoryCodeByModel).toHaveBeenCalledTimes(2);
  expect(database.getInventoryCodeByModel).toHaveBeenCalledWith('Model A', 'V1');
  expect(database.getInventoryCodeByModel).toHaveBeenCalledWith('Model A', 'V2');
  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    inventoryCode: 'A', scannedQuantity: 3000, status: 'complete',
  });

  jest.mocked(database.getInventoryCodeByModel).mockResolvedValue('B');
  await scan(no);
  expect(database.getInventoryCodeByModel).toHaveBeenCalledTimes(4);
  expect(root.root.findByType(FlatList).props.data.find((item: { inventoryCode: string }) => item.inventoryCode === 'A'))
    .toMatchObject({ scannedQuantity: 0 });
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
});

it.each([[3000, -4000, 500], [-3000, 4000, 1000]] as const)(
  'restores the correct history when cached direction %s changes to live direction %s in the same warehouse',
  async (cachedQuantity, liveQuantity, expectedScanned) => {
    const outboundHistory = [historical(1000)];
    const returnHistory: database.SalesReturnRecord[] = [{
      ...historical(500), id: 'saved-return', operation_type: 'sales_return',
      source_kind: 'trace_matched', source_material_ids: ['source-1'], returned_at: new Date().toISOString(),
    }];
    jest.mocked(database.getMaterialsByOrder).mockImplementation(async order => order === no ? outboundHistory : []);
    jest.mocked(database.getSalesReturnsByOrder).mockImplementation(async order => order === no ? returnHistory : []);
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(cachedQuantity));
    await scan(no);
    const secondNo = 'IO-2026-09-06-002';
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
    await scan(secondNo);
    let finishVerification!: (value: ReturnType<typeof voucher>) => void;
    jest.mocked(fetchSaleDispatchVoucher).mockClear().mockImplementationOnce(
      () => new Promise(resolve => { finishVerification = resolve; }),
    );
    jest.mocked(database.getMaterialsByOrder).mockClear();
    jest.mocked(database.getSalesReturnsByOrder).mockClear();
    jest.mocked(feedbackOutboundOrderReady).mockClear();
    jest.mocked(feedbackSalesReturnOrderReady).mockClear();
    await scan(no);
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(feedbackSalesReturnOrderReady).not.toHaveBeenCalled();
    await act(async () => { finishVerification(voucher(liveQuantity)); });
    await tick();

    expect(database.getMaterialsByOrder).toHaveBeenCalledTimes(1);
    expect(database.getSalesReturnsByOrder).toHaveBeenCalledTimes(1);
    expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
      requiredQuantity: Math.abs(liveQuantity), scannedQuantity: expectedScanned, status: 'partial',
    });
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
    expect(liveQuantity < 0 ? feedbackSalesReturnOrderReady : feedbackOutboundOrderReady)
      .toHaveBeenCalledWith('switched');
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(database.saveSalesReturnWithOrder).not.toHaveBeenCalled();
  },
);

it('uses the 80 ms order debounce when scanning the next order after the first order is loaded', async () => {
  await scan(no);
  jest.mocked(fetchSaleDispatchVoucher).mockClear();
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(100, secondNo));
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(secondNo); });
  await tick(79);
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await tick(1);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
});

it.each(['\n', '\r\n'])('immediately submits a complete order ending in %j only once with a following Enter', async ending => {
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(no + ending); });
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing(); });
  await tick();
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
});

it('waits for CRLF to finish and does not submit a separate CR input twice', async () => {
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(no + '\r'); });
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(no + '\r\n'); });
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing(); });
  await tick();
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
});

it('does not treat an incomplete order with LF as a complete scan', async () => {
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText('IO-2026-09-06-0\n'); });
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await tick(150);
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
});

it('keeps original material line endings during the quiet-period fallback after loading an order', async () => {
  await scan(no);
  jest.mocked(database.detectRule).mockClear();
  const raw = 'Model A/100\r\n';
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(raw); });
  await tick(499);
  expect(database.detectRule).not.toHaveBeenCalled();
  await tick(1);
  expect(database.detectRule).toHaveBeenCalledWith(raw, expect.any(Array));
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
});

describe('material scanner completion boundaries', () => {
  const rule: database.QRCodeRule = {
    id: 'three-fields', name: 'Three fields', description: '', separator: '/',
    fieldOrder: ['model', 'batch', 'quantity'], isActive: true, created_at: '', updated_at: '',
  };
  const full = 'Model A/LOT-1/100';
  beforeEach(async () => {
    jest.mocked(database.getActiveRules).mockResolvedValue([rule]);
    jest.mocked(database.detectRule).mockImplementation(async code =>
      database.inspectQRCodeRule(code, rule).matched ? rule : null
    );
    await scan(no);
    jest.mocked(database.detectRule).mockClear();
    jest.mocked(database.addMaterialWithOrder).mockClear();
    jest.mocked(feedbackSuccess).mockClear();
    jest.mocked(feedbackError).mockClear();
  });

  it('releases a finished scan immediately so the next package does not wait in the old 170ms idle gap', async () => {
    const input = () => root.root.findByType(WarehouseScanInput).props;
    await act(async () => {
      input().onChangeText(full);
      input().onSubmitEditing({ nativeEvent: { text: full } });
    });
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await tick(0);
    expect(input().processing).toBe(false);
    await tick(10);
    await act(async () => {
      input().onChangeText('Model A/LOT-2/100');
      input().onSubmitEditing({ nativeEvent: { text: 'Model A/LOT-2/100' } });
    });
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    expect(feedbackSuccess).toHaveBeenCalledTimes(2);
  });

  it('does not consume a Geehy label while the final box field is still arriving', async () => {
    const geehy = { ...rule, id: 'geehy', fieldOrder: [
      'model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo',
    ] };
    jest.mocked(database.getActiveRules).mockResolvedValue([geehy]);
    jest.mocked(database.detectRule).mockImplementation(async raw =>
      database.inspectQRCodeRule(raw, geehy).matched ? geehy : null);
    jest.mocked(database.parseWithRule).mockImplementation(jest.requireActual('@/utils/database').parseWithRule);
    jest.mocked(database.getInventoryBindingMatchByModel).mockImplementation(async model =>
      ({ inventoryCode: model === 'APM32F103RBT6' ? 'A' : null, matchKind: 'exact' }));
    const code = (suffix: number) => `APM32F103RBT6/NYORY/LQFP64/801204300041/960/2436/BT7124009010023-${suffix}/OPGD144429023`;
    const input = () => root.root.findByType(WarehouseScanInput).props;
    for (const suffix of [10, 11, 12]) {
      const raw = code(suffix);
      await act(async () => { input().onChangeText(raw.slice(0, -7)); });
      await tick(220);
      expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(suffix - 10);
      expect(input().value).toBe(raw.slice(0, -7));
      await act(async () => {
        input().onChangeText(raw);
        input().onSubmitEditing({ nativeEvent: { text: raw } });
      });
      await tick(0);
      expect(input().value).toBe('');
      expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(suffix - 9);
    }
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([code(10), code(11), code(12)]);
    expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([item]) => [item.model, item.sourceNo]))
      .toEqual(Array.from({ length: 3 }, () => ['APM32F103RBT6', 'OPGD144429023']));
    expect(feedbackNotBound).not.toHaveBeenCalled();
  });

  it('immediately consumes a Geehy Enter once its final change agrees, without reviving cumulative prefixes or late Enters', async () => {
    const geehy = { ...rule, id: 'geehy', fieldOrder: [
      'model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo',
    ] };
    jest.mocked(database.getActiveRules).mockResolvedValue([geehy]);
    jest.mocked(database.detectRule).mockImplementation(async raw =>
      database.inspectQRCodeRule(raw, geehy).matched ? geehy : null);
    jest.mocked(database.parseWithRule).mockImplementation(jest.requireActual('@/utils/database').parseWithRule);
    jest.mocked(database.getInventoryBindingMatchByModel).mockImplementation(async model =>
      ({ inventoryCode: model === 'APM32F103RBT6' ? 'A' : null, matchKind: 'exact' }));
    const code = (suffix: number) => `APM32F103RBT6/NYORY/LQFP64/801204300041/960/2436/BT7124009010023-${suffix}/OPGD144429023`;
    const input = () => root.root.findByType(WarehouseScanInput).props;
    let nativePrefix = '';
    for (const suffix of [10, 11, 12]) {
      const raw = code(suffix);
      await act(async () => {
        input().onChangeText(nativePrefix + raw.slice(0, -7));
        input().onSubmitEditing({ nativeEvent: { text: nativePrefix + raw } });
      });
      await tick(20);
      expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(suffix - 10);
      await act(async () => { input().onChangeText(nativePrefix + raw); });
      await tick(0);
      expect(input().value).toBe('');
      expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(suffix - 9);
      await act(async () => { input().onSubmitEditing({ nativeEvent: { text: nativePrefix + raw } }); });
      await tick(0);
      expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(suffix - 9);
      nativePrefix += raw;
    }
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([code(10), code(11), code(12)]);
    expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([item]) => [item.model, item.sourceNo, item.traceNo]))
      .toEqual([10, 11, 12].map(suffix => ['APM32F103RBT6', 'OPGD144429023', `BT7124009010023-${suffix}`]));
    expect(feedbackNotBound).not.toHaveBeenCalled();
  });

  it('accepts three complete Geehy packages 200ms apart with Enter without waiting for the fallback', async () => {
    const geehyRule = { ...rule, id: 'geehy', fieldOrder: [
      'model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo',
    ] };
    jest.mocked(database.getActiveRules).mockResolvedValue([geehyRule]);
    // 模拟实际规则拆字段，不能用固定型号 mock 掩盖串码。
    jest.mocked(database.detectRule).mockImplementation(async code =>
      database.inspectQRCodeRule(code, geehyRule).matched ? geehyRule : null);
    jest.mocked(database.parseWithRule).mockImplementation(jest.requireActual('@/utils/database').parseWithRule);
    jest.mocked(database.getInventoryBindingMatchByModel).mockImplementation(async model =>
      ({ inventoryCode: model === 'APM32F103RBT6' ? 'A' : null, matchKind: 'exact' }));
    const code = (suffix: string) => `APM32F103RBT6/NYORY/LQFP64/801204300041/960/2436/BT7124009010023-${suffix}/OPGD144429023`;
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(code('10')); });
    await tick(149);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: code('10') } }); });
    await tick(1);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
    await tick(50);
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(code('11')); });
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: code('11') } }); });
    await tick(150);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    await tick(50);
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(code('12')); });
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: code('12') } }); });
    await tick(150);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([code('10'), code('11'), code('12')]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(3);
    expect(jest.mocked(database.addMaterialWithOrder).mock.calls.map(([material]) =>
      [material.model, material.quantity, material.traceNo])).toEqual([
      ['APM32F103RBT6', 960, 'BT7124009010023-10'],
      ['APM32F103RBT6', 960, 'BT7124009010023-11'],
      ['APM32F103RBT6', 960, 'BT7124009010023-12'],
    ]);
    expect(feedbackNotBound).not.toHaveBeenCalled();
  });

  it.each([false, true])('queues a confirmed previous scan as soon as the next starts before 150ms (cumulative=%s)', async cumulative => {
    const next = 'Model A/LOT-2/100';
    const input = () => root.root.findByType(WarehouseScanInput).props;
    await act(async () => {
      input().onChangeText('Model A/LOT-1');
      input().onSubmitEditing({ nativeEvent: { text: full } });
    });
    await tick(20);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    await act(async () => { input().onChangeText(cumulative ? full + next : next); });
    await tick(0);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(database.detectRule).toHaveBeenCalledWith(full, [rule]);
    expect(input().value).toBe(next);
    await act(async () => { input().onSubmitEditing({ nativeEvent: { text: cumulative ? full + next : next } }); });
    expect(input().value).toBe('');
    await tick(200);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next]);
  });

  it('recovers the next frame when native clear after a normal Enter is late', async () => {
    const next = 'Model A/LOT-2/100';
    const input = () => root.root.findByType(WarehouseScanInput).props;
    await act(async () => {
      input().onChangeText(full);
      input().onSubmitEditing({ nativeEvent: { text: full } });
    });
    await tick(200);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await act(async () => {
      input().onChangeText(full + 'Model A/LOT-2');
      input().onChangeText(full + next);
      input().onSubmitEditing({ nativeEvent: { text: full + next } });
    });
    await tick(200);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });

  it('recovers the next frame when native clear after a quiet-period submission is late', async () => {
    const next = 'Model A/LOT-2/100';
    const input = () => root.root.findByType(WarehouseScanInput).props;
    await act(async () => { input().onChangeText(full); });
    await tick(500);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await act(async () => { input().onChangeText(full + next); });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });

  it('keeps each confirmed frame boundary while the first rules read is blocked', async () => {
    let finishRules!: (value: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    const next = 'Model A/LOT-2/100';
    const third = 'Model A/LOT-3/100';
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText(full);
      input().onSubmitEditing({ nativeEvent: { text: full } });
      input().onChangeText(full + next);
      input().onSubmitEditing({ nativeEvent: { text: full + next } });
      input().onChangeText(full + next + third);
      input().onSubmitEditing({ nativeEvent: { text: full + next + third } });
    });
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
    await act(async () => { finishRules([rule]); });
    await tick(250);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next, third]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(3);
  });

  it('does not cut a new valid QR whose last trace extends the previous trace', async () => {
    const traceRule = { ...rule, fieldOrder: ['model', 'batch', 'quantity', 'traceNo'] };
    jest.mocked(database.getActiveRules).mockResolvedValue([traceRule]);
    jest.mocked(database.detectRule).mockImplementation(async code =>
      database.inspectQRCodeRule(code, traceRule).matched ? traceRule : null);
    const first = 'Model A/LOT-1/100/TRACE-1';
    const next = 'Model A/LOT-1/100/TRACE-10';
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText(first);
      input().onSubmitEditing({ nativeEvent: { text: first } });
    });
    await tick(200);
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText(next);
      input().onSubmitEditing({ nativeEvent: { text: next } });
    });
    await tick(200);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([first, next]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('preserves a confirmed previous package when the next scan starts immediately (cumulative=%s)', async cumulative => {
    const next = 'Model A/LOT-2/100';
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText('Model A/LOT-1');
      input().onSubmitEditing({ nativeEvent: { text: full } });
      input().onChangeText(cumulative ? full + 'Model A/LOT-2' : 'Model A/LOT-2');
      if (cumulative) {
        input().onChangeText(full); // 前包的旧快照不能擦掉第二包。
        input().onSubmitEditing({ nativeEvent: { text: full } });
      }
      input().onChangeText(cumulative ? full + next : next);
      input().onSubmitEditing({ nativeEvent: { text: cumulative ? full + next : next } });
    });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
    expect(feedbackNotBound).not.toHaveBeenCalled();
  });

  it('retains the consumed native prefix when Enter promotes the second frame before another cumulative change', async () => {
    const next = 'Model A/LOT-2/100';
    const third = 'Model A/LOT-3/100';
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText('Model A/LOT-1');
      input().onSubmitEditing({ nativeEvent: { text: full } });
      input().onChangeText(full + 'Model A/LOT-2');
      input().onSubmitEditing({ nativeEvent: { text: full + next } });
      input().onChangeText(full + next);
      input().onChangeText(full + next + 'Model A/LOT-3');
      input().onChangeText(full + next + third);
      input().onSubmitEditing({ nativeEvent: { text: full + next + third } });
    });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, next, third]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(3);
  });

  it('accepts two identical no-trace packages at a confirmed cumulative boundary without time-based deduplication', async () => {
    await act(async () => {
      const input = () => root.root.findByType(WarehouseScanInput).props;
      input().onChangeText('Model A/LOT-1');
      input().onSubmitEditing({ nativeEvent: { text: full } });
      input().onChangeText(full + full);
      input().onChangeText(full); // 原生受控值跟上，只剩第二包。
      input().onSubmitEditing({ nativeEvent: { text: full } });
    });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([raw]) => raw)).toEqual([full, full]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });

  it('coalesces complete native Enter with its delayed final change and still accepts a new identical package', async () => {
    const input = () => root.root.findByType(WarehouseScanInput).props;
    await act(async () => {
      input().onChangeText('Model A/LOT-1');
      input().onSubmitEditing({ nativeEvent: { text: full } });
      input().onSubmitEditing({ nativeEvent: { text: full } });
    });
    await tick(100);
    expect(database.detectRule).not.toHaveBeenCalled();
    await act(async () => { input().onChangeText(full); });
    // The complete Enter frame now agrees with JS; no extra 150ms merge wait.
    expect(database.detectRule).toHaveBeenCalledWith(full, [rule]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await act(async () => { input().onSubmitEditing({ nativeEvent: { text: full } }); });
    await tick();
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await scan(full);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
    expect(feedbackError).not.toHaveBeenCalled();
  });

  it.each(['Model A', 'Model A/LOT-1'])('retains partial input %s across a 150 ms pause and parses only its continuation', async prefix => {
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(prefix); });
    await tick(151);
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe(prefix);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(full); });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([code]) => code)).toEqual([full]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  });

  it('reports a genuinely incomplete structured QR once after the bounded wait', async () => {
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText('Unknown/LOT'); });
    await tick(499);
    expect(database.detectRule).not.toHaveBeenCalled();
    await tick(1);
    expect(database.detectRule).toHaveBeenCalledTimes(1);
    expect(feedbackError).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
  });

  it('does not let an older unrelated Enter cancel the new package timer', async () => {
    await scan(full);
    const next = 'Model A/LOT-2/100';
    await act(async () => {
      root.root.findByType(WarehouseScanInput).props.onChangeText(next);
      root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: full } });
    });
    await tick(500);
    expect(jest.mocked(database.detectRule).mock.calls.map(([code]) => code)).toEqual([full, next]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(2);
  });

  it('waits for the first rule read and processes a complete QR once', async () => {
    let finishRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(full); });
    await tick(200);
    expect(database.detectRule).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe(full);
    await act(async () => { finishRules([rule]); });
    await tick(500);
    expect(database.detectRule).toHaveBeenCalledWith(full, [rule]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale async completion check after a new scan is explicitly submitted', async () => {
    let finishOldRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishOldRules = resolve; }));
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText('Old/LOT'); });
    await tick(150);
    await scan(full);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await act(async () => { finishOldRules([{ ...rule, id: 'old-rule' }]); });
    await tick(1000);
    expect(jest.mocked(database.detectRule).mock.calls.map(([code]) => code)).toEqual([full]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    await scan('Model A/LOT-2/100');
    expect(database.detectRule).toHaveBeenLastCalledWith('Model A/LOT-2/100', [rule]);
  });

  it('does not revive a promoted QR or an old rule check after leaving and reentering the screen', async () => {
    let finishOldRules!: (rules: database.QRCodeRule[]) => void;
    jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishOldRules = resolve; }));
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText('Old/LOT'); });
    await tick(150);
    await act(async () => {
      root.root.findByType(WarehouseScanInput).props.onChangeText('Model A/LOT-1');
      root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: full } });
    });
    await act(async () => { mockScreenFocused = false; root.update(<PDAScanScreen />); });
    await act(async () => { mockScreenFocused = true; root.update(<PDAScanScreen />); });
    await tick();
    expect(root.root.findByType(WarehouseScanInput).props.value).toBe('');
    await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: full } }); });
    await act(async () => { finishOldRules([{ ...rule, id: 'old-rule' }]); });
    await tick(1000);
    expect(database.detectRule).not.toHaveBeenCalled();
    await scan(full);
    expect(database.detectRule).toHaveBeenCalledWith(full, [rule]);
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  });
});

it('loads three different fresh orders once each without an unnecessary local customer lookup', async () => {
  jest.mocked(database.getOrder).mockClear();
  jest.mocked(database.getOrder).mockRejectedValue(new Error('No local fallback should be needed'));
  const orderNos = [no, 'IO-2026-09-06-002', 'IO-2026-09-06-003'];
  for (const [index, orderNo] of orderNos.entries()) {
    const fresh = voucher(100 * (index + 1), orderNo);
    fresh.customerName = `Customer ${index + 1}`;
    jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(fresh);
    await scan(orderNo);
    expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
      requiredQuantity: fresh.lines[0].quantity, scannedQuantity: 0,
    });
  }
  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.map(([, orderNo]) => orderNo)).toEqual(orderNos);
  expect(database.getOrder).not.toHaveBeenCalled();
  expect(jest.mocked(database.upsertOrder).mock.calls.map(([orderNo, customer]) => [orderNo, customer]))
    .toEqual(orderNos.map((orderNo, index) => [orderNo, `Customer ${index + 1}`]));
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded'], ['switched'], ['switched']]);
});

it('shows fresh order B before its local records finish loading but keeps queued order C and its material correctly scoped', async () => {
  const secondNo = 'IO-2026-09-06-002';
  const thirdNo = 'IO-2026-09-06-003';
  await scan(no);
  let finishSecondQuery!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() => new Promise(resolve => { finishSecondQuery = resolve; }));
  let finishSecondHistory!: (value: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishSecondHistory = resolve; }));
  const thirdVoucher = voucher(500, thirdNo);
  thirdVoucher.customerName = 'Customer C';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(thirdVoucher);

  await scan(secondNo);
  await scan(thirdNo);
  await scan('Model A/100');
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  const secondVoucher = voucher(200, secondNo);
  secondVoucher.customerName = 'Customer B';
  await act(async () => { finishSecondQuery(secondVoucher); });
  await tick();

  expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
    requiredQuantity: 200, scannedQuantity: 0,
  });
  expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded']]);

  await act(async () => { finishSecondHistory([]); });
  await tick();
  expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.map(([, orderNo]) => orderNo)).toEqual([no, secondNo, thirdNo]);
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  expect(database.addMaterialWithOrder).toHaveBeenCalledWith(expect.objectContaining({
    order_no: thirdNo, customer_name: 'Customer C',
  }), 'Customer C', expect.objectContaining({ id: warehouse.id }));
  expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(500);
});

it('still reads the local customer fallback when a fresh ERP order has no customer name', async () => {
  const fresh = voucher();
  fresh.customerName = '';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(fresh);
  jest.mocked(database.getOrder).mockResolvedValueOnce({
    id: 'local-order', order_no: no, customer_name: 'Saved customer', created_at: '',
    warehouse_id: warehouse.id, warehouse_name: warehouse.name,
  });
  await scan(no);
  expect(database.getOrder).toHaveBeenCalledWith(no, warehouse.id);
  expect(database.upsertOrder).toHaveBeenCalledWith(no, 'Saved customer', expect.objectContaining({ id: warehouse.id }));
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
});

it('persists a fresh order draft and number together in one storage batch', async () => {
  await scan(no);
  expect(AsyncStorage.multiSet).toHaveBeenCalledWith([
    [STORAGE_KEYS.OUTBOUND_WORK_DRAFT, expect.any(String)],
    [STORAGE_KEYS.OUTBOUND_ORDER_NO, no],
  ]);
  expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_ORDER_NO)).toBe(no);
  const saved = JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT))!);
  expect(saved).toMatchObject({ orderNo: no, customerName: 'Demo customer', warehouseId: warehouse.id });
  expect(saved.erpVoucher.lines[0].quantity).toBe(3000);
});

it('shows a verified fresh order before its local ERP cache read completes and never queries that order twice', async () => {
  const readStorage = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  if (!readStorage) throw new Error('Missing storage fixture');
  let finishCacheRead!: (value: null) => void;
  const cacheRead = new Promise<null>(resolve => { finishCacheRead = resolve; });
  jest.mocked(AsyncStorage.getItem).mockImplementation(key =>
    key === '@outbound_erp_voucher_cache' ? cacheRead : readStorage(key));
  try {
    await scan(no);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
    expect(summaryValue('order')).toBe(no);
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
    await act(async () => { finishCacheRead(null); });
    await tick();
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
  } finally {
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
  }
});

it('loads three different live orders across ERP warehouses while every cache read is blocked and ignores late stale cache results', async () => {
  const readStorage = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  if (!readStorage) throw new Error('Missing storage fixture');
  const finishCacheReads: Array<(value: string | null) => void> = [];
  jest.mocked(AsyncStorage.getItem).mockImplementation(key => key === '@outbound_erp_voucher_cache'
    ? new Promise(resolve => { finishCacheReads.push(resolve); })
    : readStorage(key));
  // No order request may wait for QR parsing rules, even when that read cannot finish.
  jest.mocked(database.getActiveRules).mockImplementation(() => new Promise(() => undefined));
  const orderNos = ['IO-2026-09-06-01', no, 'IO-2026-09-06-002'];
  const staleCache: Record<string, { cachedAt: number; voucher: ReturnType<typeof voucher> }> = {};
  try {
    for (const [index, orderNo] of orderNos.entries()) {
      const fresh = voucher(100 * (index + 1), orderNo);
      fresh.customerName = `Live customer ${index + 1}`;
      jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(fresh);
      await scan(orderNo);

      expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(index + 1);
      expect(summaryValue('order')).toBe(orderNo);
      expect(summaryValue('customer')).toBe(fresh.customerName);
      expect(summaryValue('account')).toBe(fresh.accountName);
      expect(database.getMaterialsByOrder).toHaveBeenLastCalledWith(
        orderNo, index === 0 ? shanghaiWarehouse.id : warehouse.id
      );
      expect(root.root.findByType(FlatList).props.data[0]).toMatchObject({
        requiredQuantity: fresh.lines[0].quantity, scannedQuantity: 0,
      });
      expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
      expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(index + 1);
      const stale = voucher(9999, orderNo);
      stale.customerName = 'Stale customer';
      staleCache[`${stale.accountKey}:${orderNo}`] = { cachedAt: Date.now(), voucher: stale };
    }
    expect(database.getActiveRules).not.toHaveBeenCalled();
    expect(database.getOrder).not.toHaveBeenCalled();
    expect(jest.mocked(fetchSaleDispatchVoucher).mock.calls.map(([, orderNo]) => orderNo)).toEqual(orderNos);
    expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['loaded'], ['switched'], ['switched']]);
    expect(finishCacheReads.length).toBeGreaterThanOrEqual(orderNos.length);

    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
    await act(async () => { finishCacheReads.forEach(finish => finish(JSON.stringify(staleCache))); });
    await tick();
    expect(summaryValue('order')).toBe(orderNos[2]);
    expect(summaryValue('customer')).toBe('Live customer 3');
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(300);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(3);
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  } finally {
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
    jest.mocked(database.getActiveRules).mockResolvedValue([]);
  }
});

it('loads the live ERP order when local cache reads reject without making a second request', async () => {
  const readStorage = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  if (!readStorage) throw new Error('Missing storage fixture');
  jest.mocked(AsyncStorage.getItem).mockImplementation(key => key === '@outbound_erp_voucher_cache'
    ? Promise.reject(new Error('Cache storage unavailable'))
    : readStorage(key));
  try {
    await scan(no);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
    expect(summaryValue('order')).toBe(no);
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
    expect(feedbackError).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
  } finally {
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
  }
});

it('reports live ERP failure before a blocked cache finishes and refuses materials even when stale cache arrives later', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-002';
  const readStorage = jest.mocked(AsyncStorage.getItem).getMockImplementation();
  if (!readStorage) throw new Error('Missing storage fixture');
  let finishCacheRead!: (value: string | null) => void;
  const cacheRead = new Promise<string | null>(resolve => { finishCacheRead = resolve; });
  jest.mocked(AsyncStorage.getItem).mockImplementation(key => key === '@outbound_erp_voucher_cache'
    ? cacheRead
    : readStorage(key));
  jest.mocked(fetchSaleDispatchVoucher).mockRejectedValueOnce(new Error('Live ERP unavailable'));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(feedbackError).mockClear();
  try {
    await scan(secondNo);
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(feedbackError).toHaveBeenCalledWith('orderLoadFailed');
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(false);
    expect(summaryValue('order')).toBe(no);
    await scan('Model A/100');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();

    const stale = voucher(9999, secondNo);
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
    await act(async () => { finishCacheRead(JSON.stringify({
      [`${stale.accountKey}:${secondNo}`]: { cachedAt: Date.now(), voucher: stale },
    })); });
    await tick();
    expect(summaryValue('order')).toBe(no);
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(3000);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    await scan('Model A/100');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(2);
  } finally {
    jest.mocked(AsyncStorage.getItem).mockImplementation(readStorage);
  }
});

it('uses the 80 ms order path for a complete native Enter while an older partial-input rule read is blocked', async () => {
  let finishRules!: (rules: database.QRCodeRule[]) => void;
  jest.mocked(database.getActiveRules).mockImplementationOnce(() => new Promise(resolve => { finishRules = resolve; }));
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText('IO-2026-09-06-0'); });
  await tick(150);
  expect(database.getActiveRules).toHaveBeenCalledTimes(1);
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(WarehouseScanInput).props.onSubmitEditing({ nativeEvent: { text: no } }); });
  await tick(79);
  expect(fetchSaleDispatchVoucher).not.toHaveBeenCalled();
  await tick(1);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(summaryValue('order')).toBe(no);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('loaded');
  await act(async () => { finishRules([]); });
  await tick();
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(1);
  expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
  expect(database.detectRule).not.toHaveBeenCalled();
});

it('publishes a different ERP warehouse and order together while the warehouse write is pending, but holds queued materials and readiness', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-01';
  const secondVoucher = voucher(500, secondNo);
  secondVoucher.customerName = 'Customer B';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(secondVoucher);
  const writeStorage = jest.mocked(AsyncStorage.setItem).getMockImplementation();
  if (!writeStorage) throw new Error('Missing storage fixture');
  let finishWarehouseWrite!: () => Promise<void>;
  jest.mocked(AsyncStorage.setItem).mockImplementation((key, value) => key === STORAGE_KEYS.GLOBAL_WAREHOUSE
    ? new Promise<void>(resolve => {
      finishWarehouseWrite = async () => { await writeStorage(key, value); resolve(); };
    })
    : writeStorage(key, value));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(useToast().showToast).mockClear();
  try {
    await scan(secondNo);

    expect(summaryValue('order')).toBe(secondNo);
    expect(summaryValue('customer')).toBe('Customer B');
    expect(summaryValue('account')).toBe(secondVoucher.accountName);
    expect(database.getMaterialsByOrder).toHaveBeenLastCalledWith(secondNo, shanghaiWarehouse.id);
    expect(root.root.findByType(FlatList).props.data[0].requiredQuantity).toBe(500);
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(useToast().showToast).not.toHaveBeenCalled();

    await scan('Model A/100');
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    await act(async () => { await finishWarehouseWrite(); });
    await tick();

    expect(feedbackOutboundOrderReady).toHaveBeenCalledTimes(1);
    expect(feedbackOutboundOrderReady).toHaveBeenCalledWith('switched');
    expect(useToast().showToast).toHaveBeenCalledWith('已切换订单', 'success');
    expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
    expect(database.addMaterialWithOrder).toHaveBeenCalledWith(expect.objectContaining({
      order_no: secondNo, warehouse_id: shanghaiWarehouse.id, customer_name: 'Customer B',
    }), 'Customer B', expect.objectContaining({ id: shanghaiWarehouse.id }));
    expect(JSON.parse((await AsyncStorage.getItem(STORAGE_KEYS.GLOBAL_WAREHOUSE))!).id).toBe(shanghaiWarehouse.id);
  } finally {
    jest.mocked(AsyncStorage.setItem).mockImplementation(writeStorage);
  }
});

it('waits for late material restoration after an early warehouse write failure, then revokes ERP readiness and blocks subsequent materials', async () => {
  await scan(no);
  const secondNo = 'IO-2026-09-06-01';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(500, secondNo));
  let finishHistory!: (rows: database.MaterialRecord[]) => void;
  jest.mocked(database.getMaterialsByOrder).mockImplementationOnce(() => new Promise(resolve => { finishHistory = resolve; }));
  const writeStorage = jest.mocked(AsyncStorage.setItem).getMockImplementation();
  if (!writeStorage) throw new Error('Missing storage fixture');
  jest.mocked(AsyncStorage.setItem).mockImplementation((key, value) => key === STORAGE_KEYS.GLOBAL_WAREHOUSE
    ? Promise.reject(new Error('warehouse storage unavailable'))
    : writeStorage(key, value));
  jest.mocked(feedbackOutboundOrderReady).mockClear();
  jest.mocked(feedbackError).mockClear();
  try {
    await scan(secondNo);
    expect(summaryValue('order')).toBe(secondNo);
    expect(database.getMaterialsByOrder).toHaveBeenLastCalledWith(secondNo, shanghaiWarehouse.id);
    expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(feedbackError).not.toHaveBeenCalled();

    await act(async () => { finishHistory([]); });
    await tick();
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(root.root.findByType(WarehouseScanInput).props.statusLabel).toBe('ERP单据需要验证');
    expect(useToast().showToast).toHaveBeenCalledWith(expect.stringContaining('订单仓库设置保存失败'), 'error');

    await scan('Model A/100');
    expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();
    expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
    expect(feedbackError).toHaveBeenCalledWith('orderUnverified');
  } finally {
    jest.mocked(AsyncStorage.setItem).mockImplementation(writeStorage);
  }
});

it('keeps cached order verification quiet and emits only the final successful switch result', async () => {
  const secondNo = 'IO-2026-09-06-002';
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValueOnce(voucher(200, secondNo));
  await scan(secondNo);
  await scan(no);
  let finishVerification!: (value: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockImplementationOnce(() => new Promise(resolve => { finishVerification = resolve; }));
  jest.mocked(useToast().showToast).mockClear();
  jest.mocked(feedbackOutboundOrderReady).mockClear();

  await scan(secondNo);
  expect(summaryValue('order')).toBe(secondNo);
  expect(root.root.findByType(WarehouseScanInput).props.processing).toBe(true);
  expect(useToast().showToast).not.toHaveBeenCalled();
  expect(feedbackOutboundOrderReady).not.toHaveBeenCalled();

  await act(async () => { finishVerification(voucher(300, secondNo)); });
  await tick();
  expect(jest.mocked(useToast().showToast).mock.calls).toEqual([['已切换订单', 'success']]);
  expect(jest.mocked(feedbackOutboundOrderReady).mock.calls).toEqual([['switched']]);
  expect(fetchSaleDispatchVoucher).toHaveBeenCalledTimes(3);
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
});

describe('outbound back navigation', () => {
  const getBackListener = () => {
    const calls = jest.mocked(BackHandler.addEventListener).mock.calls;
    return calls.filter(([event]) => event === 'hardwareBackPress').at(-1)![1];
  };
  let backSubscription: jest.SpiedFunction<typeof BackHandler.addEventListener>;

  beforeEach(async () => {
    await act(async () => { root.unmount(); });
    backSubscription = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: jest.fn() });
    await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    await tick();
  });
  afterEach(() => { backSubscription.mockRestore(); });

  it.each([['header', 2], ['hardware', 20]] as const)('closes the warehouse picker before %s back without losing the loaded order', async (source, stockroomCount) => {
    await act(async () => { root.unmount(); });
    const stockrooms = [warehouse, shanghaiWarehouse, ...Array.from({ length: stockroomCount - 2 }, (_, i) => ({
      ...warehouse, id: `EXTRA-${i + 1}`, name: `测试仓${i + 1}`, is_default: false,
    }))];
    jest.mocked(database.getAllWarehouses).mockResolvedValue(stockrooms);
    const react = require('react') as typeof import('react');
    const useState = react.useState;
    let reachedWarehouseConfiguration = false;
    let openPicker: ((open: boolean) => void) | undefined;
    // This picker only opens for a missing-warehouse scan, behind earlier ERP checks.
    // Seed that overlay state explicitly, then exercise the real page back event.
    const stateFixture = jest.spyOn(react, 'useState').mockImplementation(((initial: unknown) => {
      const state = useState(initial);
      if (!openPicker && reachedWarehouseConfiguration && initial === false) openPicker = state[1];
      if (initial === DEFAULT_OUTBOUND_ORDER_RULE) reachedWarehouseConfiguration = true;
      return state;
    }) as typeof react.useState);
    try {
      await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
    } finally { stateFixture.mockRestore(); }
    await tick();
    await scan(no);
    expect(openPicker).toBeDefined();
    await act(async () => { openPicker!(true); });
    const card = root.root.findByType(AppModalCard);
    expect(card.props).toMatchObject({ title: '选择仓库', size: 'list', scrollMode: 'body' });
    const pickerList = card.findByType(ScrollView);
    expect(pickerList.props.testID).toBe('outbound-warehouse-picker-list');
    expect(pickerList.findAllByType(Text).map(text => text.props.children)).toEqual(stockrooms.map(item => item.name));
    const footer = card.findAllByType(View).find(view => view.props.testID === 'app-modal-card-footer');
    expect(footer?.findAllByType(Text).some(text => text.props.children === '关闭')).toBe(true);
    expect(pickerList.findAllByType(Text).some(text => text.props.children === '关闭')).toBe(false);
    expect(card.props.stableListHeight).toEqual({ rows: stockroomCount, layout: 'compact' });
    expect(pickerList.props.onContentSizeChange).toBeUndefined();
    const height = () => StyleSheet.flatten(root.root.findByType(AppModalCard).findByType(motion.MotionSurface).props.style).height;
    const initialHeight = height();
    expect(initialHeight).toBeGreaterThan(0);
    await act(async () => { card.props.footer.props.onPrimaryPress(); });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(AppModalCard)).toHaveLength(0);
    await act(async () => { openPicker!(true); });
    expect(height()).toBe(initialHeight);
    const previousDraft = await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT);
    jest.mocked(useCustomAlert().showAlert).mockClear();
    await act(async () => {
      if (source === 'hardware') expect(getBackListener()()).toBe(true);
      else root.root.findByType(UiPageHeader).props.onBack();
    });
    await act(async () => { await jest.advanceTimersByTimeAsync(220); });
    expect(root.root.findAllByType(Text).some(text => text.props.children === '选择仓库')).toBe(false);
    expect(summaryValue('order')).toBe(no);
    expect(await AsyncStorage.getItem(STORAGE_KEYS.OUTBOUND_WORK_DRAFT)).toBe(previousDraft);
    expect(mockNativeDispatch).not.toHaveBeenCalled();
    expect(useCustomAlert().showAlert).not.toHaveBeenCalledWith('确认离开出库', expect.anything(), expect.anything(), expect.anything());
    await act(async () => { expect(getBackListener()()).toBe(true); });
    expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
  });

  it('still asks before leaving a loading ERP order and keeps it alive when staying', async () => {
    let finish!: (result: ReturnType<typeof voucher>) => void;
    jest.mocked(fetchSaleDispatchVoucher).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await scan(no);
    await act(async () => { expect(getBackListener()()).toBe(true); });
    expect(mockNativeDispatch).not.toHaveBeenCalled();
    await pressAlertButton('确认离开出库', '留在此页');
    await act(async () => { finish(voucher()); });
    await tick();
    expect(summaryValue('order')).toBe(no);
    expect(mockNativeDispatch).not.toHaveBeenCalled();
  });

  it('still blocks hardware back while a material is saving, then permits normal exit', async () => {
    await scan(no);
    let finish!: (id: string) => void;
    jest.mocked(database.addMaterialWithOrder).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await scan('Model A/100');
    await act(async () => { expect(getBackListener()()).toBe(true); });
    expect(mockNativeDispatch).not.toHaveBeenCalled();
    expect(useToast().showToast).toHaveBeenCalledWith('正在保存扫码，请处理完成后返回', 'warning');
    await act(async () => { finish('saved-back-test'); });
    await tick();
    await act(async () => { expect(getBackListener()()).toBe(true); });
    expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
  });
});


it('native exit while loading confirms once and replays the original action only after approval', async () => {
  let finish!: (result: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await scan(no);
  const guard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  const [enabled, onRemove] = guard.mock.calls.at(-1);
  expect(enabled).toBe(true);
  const action = { type: 'POP', payload: { count: 1 }, target: 'warehouse-stack' };
  await act(async () => { onRemove({ data: { action } }); });
  expect(mockNativeDispatch).not.toHaveBeenCalled();
  mockNativeDispatch.mockImplementationOnce(() => { expect(guard.mock.calls.at(-1)[0]).toBe(false); });
  await pressAlertButton('确认离开出库', '离开出库');
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
  expect(mockNativeDispatch).toHaveBeenCalledWith(action);
  await act(async () => { finish(voucher()); });
  await tick();
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
});

it('native exit is blocked while a material is being persisted', async () => {
  await scan(no);
  let finish!: (id: string) => void;
  jest.mocked(database.addMaterialWithOrder).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await scan('Model A/100');
  const guard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  expect(guard.mock.calls.at(-1)[0]).toBe(true);
  await act(async () => { guard.mock.calls.at(-1)[1]({ data: { action: { type: 'POP' } } }); });
  expect(mockNativeDispatch).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith('正在保存扫码，请处理完成后返回', 'warning');
  await act(async () => { finish('native-back-record'); });
  await tick();
  expect(guard.mock.calls.at(-1)[0]).toBe(false);
});


it('header confirmation releases the native guard before leaving a loading order', async () => {
  let finish!: (result: ReturnType<typeof voucher>) => void;
  jest.mocked(fetchSaleDispatchVoucher).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await scan(no);
  await act(async () => { root.root.findByType(UiPageHeader).props.onBack(); });
  const guard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  mockNativeDispatch.mockImplementationOnce(() => { expect(guard.mock.calls.at(-1)[0]).toBe(false); });
  await pressAlertButton('确认离开出库', '离开出库');
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
  expect(jest.mocked(useCustomAlert().showAlert).mock.calls.filter(([title]) => title === '确认离开出库')).toHaveLength(1);
  await act(async () => { finish(voucher()); });
  await tick();
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
});

it('can leave while waiting for SQLite readiness and discards the active scan and its queue', async () => {
  await scan(no);
  let ready!: () => void;
  jest.mocked(database.waitForDatabaseConnectionReady).mockReturnValueOnce(new Promise(resolve => { ready = resolve; }));
  await scan('Model A/100');
  await scan('Model B/100');
  await act(async () => { root.root.findByType(UiPageHeader).props.onBack(); });
  await pressAlertButton('确认离开出库', '离开出库');
  expect(mockNativeDispatch).toHaveBeenCalledWith({ type: 'GO_BACK' });
  await act(async () => { ready(); });
  await tick();
  expect(database.addMaterialWithOrder).not.toHaveBeenCalled();
  expect(mockRouter.back).not.toHaveBeenCalled();
});

it('recovers initialization if the parent keeps the page after declining the back action', async () => {
  await act(async () => { root.unmount(); });
  let firstInit!: () => void;
  jest.mocked(database.initDatabase).mockClear().mockReturnValueOnce(new Promise(resolve => { firstInit = resolve; }));
  await act(async () => { root = TestRenderer.create(<PDAScanScreen />); });
  await act(async () => { root.root.findByType(UiPageHeader).props.onBack(); });
  await pressAlertButton('确认离开出库', '离开出库');
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
  expect(database.initDatabase).toHaveBeenCalledTimes(2);
  await scan(no);
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  await act(async () => { firstInit(); });
  await tick();
  expect(summaryValue('order')).toBe(no);
});

it('checks the write boundary again when a leave dialog was opened during verification', async () => {
  await scan(no);
  let checked!: (result: Awaited<ReturnType<typeof database.checkMaterialExists>>) => void;
  let saved!: (id: string) => void;
  jest.mocked(database.checkMaterialExists).mockReturnValueOnce(new Promise(resolve => { checked = resolve; }));
  jest.mocked(database.addMaterialWithOrder).mockReturnValueOnce(new Promise(resolve => { saved = resolve; }));
  await scan('Model A/100');
  await act(async () => { root.root.findByType(UiPageHeader).props.onBack(); });
  await act(async () => { checked({ material: null, isUnpacked: false, canRescan: false }); });
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  await pressAlertButton('确认离开出库', '离开出库');
  expect(mockNativeDispatch).not.toHaveBeenCalled();
  expect(useToast().showToast).toHaveBeenCalledWith('正在保存扫码，请处理完成后返回', 'warning');
  await act(async () => { saved('saved-after-dialog'); });
  await tick();
  await act(async () => { root.root.findByType(UiPageHeader).props.onBack(); });
  expect(mockNativeDispatch).toHaveBeenCalledTimes(1);
});

it('protects the actual material write even when this scan refreshed an expired ERP order', async () => {
  await scan(no);
  await act(async () => { jest.setSystemTime(Date.now() + 60 * 60 * 1000); });
  let saved!: (id: string) => void;
  jest.mocked(database.addMaterialWithOrder).mockReturnValueOnce(new Promise(resolve => { saved = resolve; }));
  await scan('Model A/100');
  expect(database.addMaterialWithOrder).toHaveBeenCalledTimes(1);
  const guard = jest.requireMock('expo-router/react-navigation').usePreventRemove;
  await act(async () => { guard.mock.calls.at(-1)[1]({ data: { action: { type: 'POP' } } }); });
  expect(useToast().showToast).toHaveBeenCalledWith('正在保存扫码，请处理完成后返回', 'warning');
  expect(useCustomAlert().showAlert).not.toHaveBeenCalledWith('确认离开出库', expect.anything(), expect.anything(), expect.anything());
  await act(async () => { saved('after-refresh'); });
  await tick();
});

it('keeps a single scrolling list and reserves the bottom inset before and after loading an order', async () => {
  const screen = root.root.findByType('Screen' as never);
  expect(screen.props.disableAutoScroll).toBe(true);
  expect(screen.props.safeAreaEdges).not.toContain('bottom');
  expect(screen.props.style.paddingBottom).toBe(24);
  const list = () => screen.findByType(FlatList).props;
  expect(list().ListEmptyComponent.props.title).toBe('等待出库单');
  await scan(no);
  expect(list().ListEmptyComponent.props.title).toBe('ERP单据无明细');
  expect(list()).toMatchObject({ keyboardShouldPersistTaps: 'handled', initialNumToRender: 12, windowSize: 7 });
});

it('keeps the work list from rendering for unsubmitted scanner text edits', async () => {
  await scan(no);
  const alertHook = jest.mocked(useCustomAlert);
  const alert = useCustomAlert();
  const savedHook = alertHook.getMockImplementation()!;
  alertHook.mockImplementation(() => ({ ...alert }));
  const renderList = jest.spyOn(FlatList.prototype, 'render');
  try {
    for (const text of ['M', 'MO', 'MOD']) {
      await act(async () => { root.root.findByType(WarehouseScanInput).props.onChangeText(text); });
      expect(root.root.findByType(WarehouseScanInput).props.value).toBe(text);
    }
    expect(renderList).not.toHaveBeenCalled();
  } finally {
    renderList.mockRestore();
    alertHook.mockImplementation(savedHook);
  }
});

it('shows the combined outbound quantity and original ERP line count on a single card', async () => {
  const base = voucher(100);
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...base, lines: [base.lines[0], { ...base.lines[0] }] });
  await scan(no);
  const list = root.root.findByType(FlatList);
  expect(list.findAllByType(AppPressable)).toHaveLength(1);
  const text = list.findAllByType(Text).map(node => node.props.children).flat().join('');
  expect(text).toContain('ERP 2 行合并');
  expect(text).toContain('应出 200 / 已扫 0');
  expect(text).toContain('剩余 200 · 待扫');
});

it('renders only the expanded ERP row when its sibling rows stay collapsed', async () => {
  const base = voucher();
  const lines = ['A', 'B', 'C'].map(inventoryCode => ({
    ...base.lines[0], inventoryCode, specification: `Model ${inventoryCode}`,
  }));
  jest.mocked(fetchSaleDispatchVoucher).mockResolvedValue({ ...base, lines });
  const chevron = jest.spyOn(motion, 'MotionChevron');
  try {
    await scan(no);
    const rowButtons = root.root.findByType(FlatList).findAllByType(AppPressable);
    expect(rowButtons).toHaveLength(3);
    chevron.mockClear();
    await act(async () => { rowButtons[0].props.onPress(); });
    expect(chevron.mock.calls.map(([props]) => props.expanded)).toEqual([true]);
  } finally {
    chevron.mockRestore();
  }
});
