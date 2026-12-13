import TestRenderer, { act } from 'react-test-renderer';
import * as ReactNative from 'react-native';
import { AppPressable } from '@/components/AppPressable';
import HomeScreen from '@/screens/home';
import { getRecentDocumentSummaries, hasAnyMaterials, type RecentDocumentSummary } from '@/utils/database';
import { loadHomeWorkspaceSnapshot } from '@/utils/homeWorkspace';
import { withAlpha } from '@/utils/colors';

const mockRouter = { push: jest.fn() };
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => mockRouter }));
jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void | (() => void)) => require('react').useEffect(callback, [callback]),
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));
jest.mock('@/hooks/usePendingPurchaseReceivePrefetch', () => ({ usePendingPurchaseReceivePrefetch: jest.fn() }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/WarehouseGuide', () => ({ WarehouseGuide: 'Guide', shouldShowWarehouseGuide: () => false }));
jest.mock('@/components/CustomAlert', () => ({ useCustomAlert: () => ({ AlertComponent: null, showError: jest.fn() }) }));
jest.mock('@/utils/homeWorkspace', () => ({
  loadHomeWorkspaceSnapshot: jest.fn(async () => ({ activeWork: [], pendingReceipts: [], pendingReceiptUpdatedAt: '' })),
}));
jest.mock('@/utils/portableSettings', () => ({
  ...jest.requireActual('@/utils/portableSettings'),
  ...require('@/utils/testing/portableSettingsFixture').portableSettingsFixture,
}));
jest.mock('@/utils/database', () => ({
  addWarehouse: jest.fn(),
  initDatabase: jest.fn(async () => undefined),
  getAllWarehouses: jest.fn(async () => [{ id: 'W1', name: '仓库 A' }]),
  hasAnyMaterials: jest.fn(async () => true),
  getRecentDocumentSummaries: jest.fn(),
}));

const recentDocuments: RecentDocumentSummary[] = [
  { type: 'outbound', document_no: 'IO-2026-11-03-01', warehouse_id: 'W1', warehouse_name: '仓库 A', created_at: '2026-11-03T09:03:00' },
  { type: 'inbound', document_no: 'II-2026-11-03-01', warehouse_id: 'W2', warehouse_name: '仓库 B', created_at: '2026-11-03T09:02:00' },
  { type: 'inventory', document_no: 'PD-2026-11-03-01', warehouse_id: 'W3', warehouse_name: '仓库 C', created_at: '2026-11-03T09:01:00' },
];

const originalWindow = ReactNative.Dimensions.get('window');
const originalScreen = ReactNative.Dimensions.get('screen');
const d6 = { width: 480 / 1.375, height: 800 / 1.375, scale: 1.375, fontScale: 1 };
function setWindow(viewport: ReactNative.ScaledSize) {
  ReactNative.Dimensions.set({ window: viewport, screen: viewport });
}

describe('home recent document navigation', () => {
  let root: TestRenderer.ReactTestRenderer | undefined;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    jest.clearAllMocks();
    setWindow({ width: 480, height: 900, scale: 1, fontScale: 1 });
    jest.mocked(getRecentDocumentSummaries).mockResolvedValue(recentDocuments);
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    ReactNative.Dimensions.set({ window: originalWindow, screen: originalScreen });
    jest.restoreAllMocks();
  });

  it.each([
    { document: recentDocuments[0], label: '出库', route: '/orders', params: { orderNo: 'IO-2026-11-03-01', warehouseId: 'W1' } },
    { document: recentDocuments[1], label: '入库', route: '/inbound-records', params: { documentNo: 'II-2026-11-03-01', warehouseId: 'W2', accountKey: '' } },
    { document: recentDocuments[2], label: '盘点', route: '/inventory-records', params: { documentNo: 'PD-2026-11-03-01', warehouseId: 'W3' } },
  ])('opens the selected $label document with its own identity', async ({ document, label, route, params }) => {
    await act(async () => { root = TestRenderer.create(<HomeScreen />); });
    expect(getRecentDocumentSummaries).toHaveBeenCalledWith(3);
    const target = root!.root.findAllByType(AppPressable).find(node =>
      node.props.accessibilityLabel === `${label}单据 ${document.document_no}`);
    expect(target).toBeDefined();
    await act(async () => { target!.props.onPress(); });
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    expect(mockRouter.push).toHaveBeenCalledWith(route, params);
  });

  it.each([
    d6,
    { ...d6, fontScale: 1.3 },
    { width: 320, height: 480, scale: 2, fontScale: 1.3 },
  ])('keeps all three recent rows reachable at $width dp and font scale $fontScale', async viewport => {
    setWindow(viewport);
    await act(async () => { root = TestRenderer.create(<HomeScreen />); });
    const scroll = root!.root.findByType(ReactNative.ScrollView);
    const rows = scroll.findAllByType(AppPressable).filter(item =>
      /^(?:出库|入库|盘点)单据 /.test(item.props.accessibilityLabel));
    expect(rows.map(item => item.props.accessibilityLabel)).toEqual([
      '出库单据 IO-2026-11-03-01', '入库单据 II-2026-11-03-01', '盘点单据 PD-2026-11-03-01',
    ]);
    expect(getRecentDocumentSummaries).toHaveBeenCalledWith(3);
    await act(async () => { rows[2].props.onPress(); });
    expect(mockRouter.push).toHaveBeenCalledWith('/inventory-records', { documentNo: 'PD-2026-11-03-01', warehouseId: 'W3' });
  });

  it.each([
    { label: 'D6', viewport: d6, iconSize: 40, box: 48, minHeight: 106 },
    { label: 'D6 below the status bar', viewport: { ...d6, height: d6.height - 24 }, iconSize: 40, box: 48, minHeight: 106 },
    { label: 'D6 large text', viewport: { ...d6, fontScale: 1.3 }, iconSize: 36, box: 44, minHeight: 98 },
    { label: 'short screen', viewport: { ...d6, width: 320, height: 480 }, iconSize: 36, box: 44, minHeight: 98 },
  ])('centers operations and preserves badge clearance and routes on $label', async ({ viewport, iconSize, box, minHeight }) => {
    setWindow(viewport);
    jest.mocked(loadHomeWorkspaceSnapshot).mockResolvedValueOnce({
      activeWork: [],
      pendingReceipts: Array.from({ length: 123 }, (_, i) => ({
        accountKey: 'wuxi-duneng' as const, code: String(i), partnerName: '', voucherDate: '', warehouseName: '',
      })),
      pendingReceiptUpdatedAt: '',
    });
    await act(async () => { root = TestRenderer.create(<HomeScreen />); });
    const text = root!.root.findAllByType(ReactNative.Text).map(item => item.props.children);
    expect(text).not.toContain('仓库作业');
    expect(text).not.toContain('选择作业开始');
    expect(text).toContain('待办 123');
    expect(text).toContain('扫物料码或存货编码');
    const cards = root!.root.findAllByType(AppPressable);
    const flatten = ReactNative.StyleSheet.flatten;
    for (const [title, icon, route] of [
      ['扫码出库', 'outboundScan', '/outbound'], ['采购入库', 'inboundScan', '/purchase-receive'],
      ['库存盘点', 'inventoryCount', '/inventory'], ['库存查询', 'stockQuery', '/stock-query'],
    ]) {
      const card = cards.find(item => item.props.accessibilityLabel === title)!;
      expect(flatten(card.props.style)).toMatchObject({ minHeight, alignItems: 'center', justifyContent: 'center' });
      const glyph = card.findAll(item => item.props.name === icon)[0];
      expect(glyph.props).toMatchObject({ size: iconSize, strokeWidth: 1.5 });
      expect(card.findAll(item => item.props.name === 'arrow-up-right')).toHaveLength(0);
      const views = card.findAllByType(ReactNative.View).map(view => flatten(view.props.style));
      expect(views).toContainEqual(expect.objectContaining({
        width: box, height: box, backgroundColor: withAlpha(glyph.props.color, 0.16),
      }));
      if (title === '采购入库') {
        expect(views).toContainEqual(expect.objectContaining({
          position: 'absolute', left: '50%', marginLeft: box / 2 + 3,
        }));
        expect(card.findAllByType(ReactNative.Text).some(node => node.props.children === '123')).toBe(true);
      }
      await act(async () => { card.props.onPress(); });
      expect(mockRouter.push).toHaveBeenLastCalledWith(route, {});
    }
  });

  it('continues loading the home workspace when the material-state probe fails', async () => {
    jest.mocked(hasAnyMaterials).mockRejectedValueOnce(new Error('database is locked'));

    await act(async () => { root = TestRenderer.create(<HomeScreen />); });

    expect(getRecentDocumentSummaries).toHaveBeenCalledWith(3);
  });
});
