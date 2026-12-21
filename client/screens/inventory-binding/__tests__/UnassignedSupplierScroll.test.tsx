import TestRenderer, { act } from 'react-test-renderer';
import { Dimensions, FlatList, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppModalActions } from '@/components/AppModalActions';
import { UnassignedSupplierBindings } from '../UnassignedSupplierBindings';
import * as database from '@/utils/database';

jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light }) }));
jest.mock('@/components/AppMotion', () => ({ MotionSurface: 'ModalSurface' }));
jest.mock('@/components/AppModalHeader', () => ({ AppModalHeader: 'ModalHeader' }));
jest.mock('@/components/AppModalActions', () => ({ AppModalActions: 'Actions' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/UiRedesign', () => ({ UiToolbarButton: 'Tool' }));
jest.mock('@/components/AppPressable', () => ({ AppPressable: require('react-native').TouchableOpacity }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('@/utils/database', () => ({ getInventoryBindingsPage: jest.fn(), assignInventoryBindingSupplier: jest.fn() }));

const originalWindow = Dimensions.get('window');
const originalScreen = Dimensions.get('screen');
const materials: database.InventoryBinding[] = Array.from({ length: 7 }, (_, index) => ({
  id: `material-${index + 1}`, scan_model: `型号${index + 1}`, inventory_code: `IC.TEST.${index + 1}`,
  versions: ['V1', 'V2'], created_at: '2026-11-14',
}));
const suppliers: database.InventorySupplier[] = Array.from({ length: 18 }, (_, index) => ({
  id: `supplier-${index + 1}`, name: index === 17 ? '供应商全名'.repeat(10) : `供应商${index + 1}`, binding_count: 0, created_at: '2026-11-14',
}));
let root: TestRenderer.ReactTestRenderer | undefined;
const assigned = jest.fn();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  jest.mocked(database.getInventoryBindingsPage).mockResolvedValue({ items: materials, total: 7, page: 1, pageSize: 10 });
  jest.mocked(database.assignInventoryBindingSupplier).mockResolvedValue(undefined);
});
afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = undefined;
  Dimensions.set({ window: originalWindow, screen: originalScreen });
});

function assertListOwnsScrolling(list: TestRenderer.ReactTestInstance) {
  expect(list.props).toMatchObject({ scrollEnabled: true, nestedScrollEnabled: true, showsVerticalScrollIndicator: true,
    keyboardShouldPersistTaps: 'handled', keyboardDismissMode: 'on-drag' });
  expect(StyleSheet.flatten(list.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
  let ancestor = list.parent;
  while (ancestor) {
    expect(ancestor.type).not.toBe(ScrollView);
    ancestor = ancestor.parent;
  }
  expect(root!.root.findAllByProps({ testID: 'app-modal-card-scroll' })).toHaveLength(0);
  const frame = root!.root.findByProps({ testID: 'app-modal-card-body-frame' });
  expect(StyleSheet.flatten(frame.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
  expect(root!.root.findByType(AppModalCard).props.scrollMode).toBe('body');
}

it.each([
  { width: 320, height: 640, fontScale: 1 },
  { width: 360, height: 480, fontScale: 1.3 },
  { width: 768, height: 1024, fontScale: 1.3 },
])('preserves all seven materials and eighteen supplier choices in a bounded list at $width dp / font $fontScale', async viewport => {
  const size = { ...viewport, scale: 1 };
  Dimensions.set({ window: size, screen: size });
  await act(async () => {
    root = TestRenderer.create(<AppModalViewport style={{ flex: 1, padding: 20 }}>
      <UnassignedSupplierBindings closeRef={{ current: null }} suppliers={suppliers} suppliersLoading={false}
        suppliersFailed={false} onReloadSuppliers={async () => undefined} isActive={() => true}
        onBack={jest.fn()} onClose={jest.fn()} onAssigned={assigned} />
    </AppModalViewport>);
  });
  const materialList = root!.root.findByType(FlatList);
  assertListOwnsScrolling(materialList);
  expect(materialList.props.data).toHaveLength(7);
  expect(materialList.props.data[6]).toEqual(materials[6]);

  // Invoke the actual renderer for an offscreen row: verifies the final row stays
  // selectable once reached, without pretending TestRenderer performs a native drag.
  const lastMaterial = materialList.props.renderItem({ item: materials[6], index: 6, separators: {} });
  await act(async () => { lastMaterial.props.onPress(); });
  expect(root!.root.findByType(AppModalCard).props.title).toBe('分配供应商');
  const supplierList = root!.root.findByType(FlatList);
  assertListOwnsScrolling(supplierList);
  expect(supplierList.props.data).toHaveLength(18);
  const selection = root!.root.findByType(AppModalCard);
  const search = selection.findByProps({ accessibilityLabel: '搜索可分配的供应商' });
  expect(selection.props.subtitleLines).toBe(2);
  const lastSupplier = supplierList.props.renderItem({ item: suppliers[17], index: 17, separators: {} });
  await act(async () => { lastSupplier.props.onPress(); });
  expect(selection.props.subtitleLines).toBe(2);
  expect(selection.findByProps({ accessibilityLabel: '搜索可分配的供应商' })).toBe(search);
  await act(async () => {
    root!.root.findByProps({ accessibilityLabel: '搜索可分配的供应商' }).props.onChangeText('其他名称');
  });
  expect(supplierList.props.data).toHaveLength(0);
  expect(root!.root.findByType(AppModalCard).props.subtitle).toContain(suppliers[17].name);
  expect(supplierList.findAllByType(Text).some(row => [row.props.children].flat().includes(suppliers[17].name))).toBe(true);
  const footer = root!.root.findByType(AppModalActions);
  expect(footer.props.primaryDisabled).toBe(false);
  expect(footer.props.primaryLabel).toBe('保存分配');
  await act(async () => { footer.props.onPrimaryPress(); });
  expect(database.assignInventoryBindingSupplier).toHaveBeenCalledWith(materials[6].id, suppliers[17].id);
  expect(assigned).toHaveBeenCalledWith(materials[6].id, suppliers[17].name);
  expect(root!.root.findByType(AppModalCard).props.title).toBe('未绑定供应商的物料');
  const body = root!.root.findAllByType(View).find(node => node.props.testID === 'app-modal-card-body')!;
  expect(StyleSheet.flatten(body.props.style)).toMatchObject({ flex: 1, minHeight: 0 });
});

it.each([0, 1])('keeps the same bounded height when loading finishes with %i unassigned materials', async count => {
  Dimensions.set({ window: { width: 360, height: 640, scale: 1, fontScale: 1 }, screen: originalScreen });
  let finishLoad!: (result: Awaited<ReturnType<typeof database.getInventoryBindingsPage>>) => void;
  jest.mocked(database.getInventoryBindingsPage).mockImplementationOnce(() => new Promise(resolve => { finishLoad = resolve; }));
  await act(async () => {
    root = TestRenderer.create(<AppModalViewport style={{ flex: 1, padding: 20 }}>
      <UnassignedSupplierBindings closeRef={{ current: null }} suppliers={suppliers.slice(0, 1)} suppliersLoading={false}
        suppliersFailed={false} onReloadSuppliers={async () => undefined} isActive={() => true}
        onBack={jest.fn()} onClose={jest.fn()} onAssigned={assigned} />
    </AppModalViewport>);
  });
  const list = root!.root.findByType(FlatList);
  const surfaceStyle = () => StyleSheet.flatten(root!.root.findByType('ModalSurface' as React.ElementType).props.style);
  const height = surfaceStyle().height;
  expect(height).toBeGreaterThan(0);
  expect(height).toBeLessThan(surfaceStyle().maxHeight);
  expect(list.props.data).toHaveLength(0);

  await act(async () => {
    finishLoad({ items: materials.slice(0, count), total: count, page: 1, pageSize: 10 });
  });
  expect(root!.root.findByType(AppModalCard).props).toMatchObject({ size: 'list', stableListHeight: true });
  expect(list.props.data).toHaveLength(count);
  expect(list.props.onContentSizeChange).toBeUndefined();
  expect(surfaceStyle().height).toBe(height);
  assertListOwnsScrolling(list);
  if (count === 0) return;

  await act(async () => { list.props.renderItem({ item: materials[0], index: 0, separators: {} }).props.onPress(); });
  const picker = root!.root.findByType(FlatList);
  expect(picker.props.onContentSizeChange).toBeUndefined();
  expect(surfaceStyle().height).toBe(height);
  await act(async () => {
    root!.root.findAllByType(TextInput).find(input => input.props.accessibilityLabel === '搜索可分配的供应商')!
      .props.onChangeText('查不到的供应商');
  });
  expect(picker.props.data).toHaveLength(0);
  expect(surfaceStyle().height).toBe(height);
  assertListOwnsScrolling(picker);
});

it('keeps pagination available outside the list without moving the card while loading the next page', async () => {
  let finishPage!: (result: Awaited<ReturnType<typeof database.getInventoryBindingsPage>>) => void;
  jest.mocked(database.getInventoryBindingsPage)
    .mockResolvedValueOnce({ items: materials, total: 21, page: 1, pageSize: 10 })
    .mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve; }));
  await act(async () => {
    root = TestRenderer.create(<AppModalViewport style={{ flex: 1, padding: 20 }}>
      <UnassignedSupplierBindings closeRef={{ current: null }} suppliers={suppliers} suppliersLoading={false}
        suppliersFailed={false} onReloadSuppliers={async () => undefined} isActive={() => true}
        onBack={jest.fn()} onClose={jest.fn()} onAssigned={assigned} />
    </AppModalViewport>);
  });
  const height = () => StyleSheet.flatten(root!.root.findByType('ModalSurface' as React.ElementType).props.style).height;
  const next = () => root!.root.findByProps({ testID: 'unassigned-pagination' }).findByProps({ label: '下一页' });
  const initialHeight = height();
  expect(next().props.disabled).toBe(false);
  await act(async () => { next().props.onPress(); });
  expect(next().props.disabled).toBe(true);
  expect(height()).toBe(initialHeight);
  await act(async () => { finishPage({ items: materials.slice(0, 2), total: 21, page: 2, pageSize: 10 }); });
  expect(next().props.disabled).toBe(false);
  expect(root!.root.findByType(FlatList).props.data).toHaveLength(2);
  expect(height()).toBe(initialHeight);
});
