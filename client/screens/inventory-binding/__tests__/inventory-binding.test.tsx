import TestRenderer, { act } from 'react-test-renderer';
import { FlatList, Text, TextInput, TouchableOpacity } from 'react-native';
import * as XLSX from 'xlsx';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import InventoryBindingScreen from '../index';
import { AppFormField } from '@/components/AppFormField';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalActions } from '@/components/AppModalActions';
import { AppPressable } from '@/components/AppPressable';
import { UiPagination } from '@/components/UiPagination';
import { UiToolbarButton } from '@/components/UiRedesign';
import { UiInput } from '@/components/UiInput';
import * as motion from '@/components/AppMotion';
import { SupplierManager } from '../SupplierManager';
import { useCustomAlert } from '@/components/CustomAlert';
import * as database from '@/utils/database';

jest.mock('expo-router', () => ({
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));
jest.mock('@/hooks/useSafeRouter', () => ({ useSafeRouter: () => ({ back: jest.fn() }) }));
jest.mock('@/hooks/useTheme', () => {
  const theme = require('@/constants/theme').Colors.light;
  return { useTheme: () => ({ theme, isDark: false }) };
});
jest.mock('../styles', () => ({ createStyles: () => ({}) }));
jest.mock('../SupplierManager', () => ({ SupplierManager: 'SupplierPanel' }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/AnimatedButton', () => ({ AnimatedButton: 'Button' }));
jest.mock('@/components/AppEmptyState', () => ({ AppEmptyState: 'Empty' }));
jest.mock('@/components/AppModalCard', () => ({
  AppModalCard: (props: { children?: import('react').ReactNode; footer?: import('react').ReactNode }) =>
    require('react').createElement('Card', props, props.children, props.footer),
}));
jest.mock('@/components/AppModalActions', () => ({ AppModalActions: 'Actions' }));
jest.mock('@/components/AppFormField', () => ({ AppFormField: 'Field' }));
jest.mock('@/components/UiRedesign', () => ({ UiToolbarButton: 'Tool' }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('@/utils/feedback', () => ({ feedbackDeleted: jest.fn(), feedbackClear: jest.fn() }));
jest.mock('@/components/CustomAlert', () => {
  const alert = { showConfirm: jest.fn(), showError: jest.fn(), showSuccess: jest.fn(), showWarning: jest.fn(), AlertComponent: null };
  return { useCustomAlert: () => alert };
});
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: jest.fn(), writeAsStringAsync: jest.fn(), cacheDirectory: 'cache/',
  EncodingType: { Base64: 'base64' },
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn() }));
jest.mock('@/utils/database', () => ({
  getAllInventoryBindings: jest.fn(), getInventoryBindingsPage: jest.fn(),
  addInventoryBinding: jest.fn(), updateInventoryBinding: jest.fn(),
  deleteInventoryBinding: jest.fn(), importInventoryBindings: jest.fn(),
}));

const binding: database.InventoryBinding = {
  id: 'binding-1', scan_model: 'Pai 122M31', inventory_code: 'IC.00000255.00',
  supplier: '示例供应商', version: 'A1', description: '示例描述', created_at: '2026-09-16 10:00:00',
};
const expectedBinding = {
  scan_model: binding.scan_model, inventory_code: binding.inventory_code,
  supplier: binding.supplier, version: binding.version, versions: ['A1'], description: binding.description,
};
const fieldOrder = ['扫描型号', '存货编码', '供应商', '版本号', '描述'];
let root: TestRenderer.ReactTestRenderer;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  jest.clearAllMocks();
  jest.mocked(database.getAllInventoryBindings).mockResolvedValue([binding]);
  jest.mocked(database.getInventoryBindingsPage).mockResolvedValue({ items: [binding], total: 1, page: 1, pageSize: 10 });
  jest.mocked(database.importInventoryBindings).mockResolvedValue({ inserted: 1, updated: 0, unchanged: 0, conflicts: [] });
  jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({ canceled: false, assets: [{ uri: 'test.xlsx', name: 'test.xlsx' }] });
  await act(async () => { root = TestRenderer.create(<InventoryBindingScreen />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); });

async function pressTool(label: string) {
  await act(async () => {
    root.root.findAllByType(UiToolbarButton).find(button => button.props.label === label)!.props.onPress();
  });
}
const visibleModals = () => root.root.findAllByType(AppModal).filter(modal => modal.props.visible);
async function openExcelTools() {
  await pressTool('数据工具');
}

it('isolates typing in the search field and expanding a single binding from the other nine cards', async () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    ...binding, id: String(i), scan_model: `MODEL-${i}`,
  }));
  jest.mocked(database.getInventoryBindingsPage).mockResolvedValueOnce({ items, total: 10, page: 1, pageSize: 10 });
  const chevron = jest.spyOn(motion, 'MotionChevron');
  const listRender = jest.spyOn(FlatList.prototype, 'render');
  try {
    await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryBindingScreen />); });
    expect(root.root.findAllByType(motion.MotionChevron)).toHaveLength(10);
    chevron.mockClear();
    listRender.mockClear();
    jest.mocked(database.getInventoryBindingsPage).mockClear();
    const search = () => root.root.findByType(UiInput);
    await act(async () => { search().props.onChangeText('M'); });
    expect(search().props.value).toBe('M');
    expect(database.getInventoryBindingsPage).not.toHaveBeenCalled();
    const rowsRenderedForTyping = chevron.mock.calls.length;
    const listsRenderedForTyping = listRender.mock.calls.length;
    chevron.mockClear();
    const first = root.root.findAllByType(TouchableOpacity).find(button =>
      button.findAllByType(Text).some(text => text.props.children === items[0].scan_model))!;
    await act(async () => { first.props.onPress(); });
    expect({
      listsRenderedForTyping,
      rowsRenderedForTyping,
      rowsRenderedForExpansion: chevron.mock.calls.map(([props]) => props.expanded),
    }).toEqual({ listsRenderedForTyping: 0, rowsRenderedForTyping: 0, rowsRenderedForExpansion: [true] });
  } finally {
    chevron.mockRestore();
    listRender.mockRestore();
  }
});

it('retains the draft across pending searches, displays the latest result and clears back to page one', async () => {
  const input = root.root.findByType(UiInput);
  const nativeInput = input.findByType(TextInput);
  const loadPage = jest.mocked(database.getInventoryBindingsPage);
  loadPage.mockClear();
  let finishFirstSearch!: (result: database.InventoryBindingPageResult) => void;
  loadPage.mockReturnValueOnce(new Promise(resolve => { finishFirstSearch = resolve; }));
  await act(async () => { input.props.onChangeText('  OLD  '); });
  await act(async () => { input.props.onSubmitEditing(); });
  expect(loadPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, keyword: 'OLD' });
  await act(async () => { input.props.onChangeText('  NEW  '); });
  expect(loadPage).toHaveBeenCalledTimes(1);
  const latest = { ...binding, scan_model: 'NEW' };
  loadPage.mockResolvedValueOnce({ items: [latest], total: 1, page: 1, pageSize: 10 });
  const submit = input.findAllByType(AppPressable).find(button =>
    button.findAllByType(Text).some(text => text.props.children === '搜索'))!;
  await act(async () => { submit.props.onPress(); });
  expect(loadPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, keyword: 'NEW' });
  await act(async () => { finishFirstSearch({ items: [binding], total: 1, page: 1, pageSize: 10 }); });
  expect(root.root.findByType(UiInput)).toBe(input);
  expect(input.props.value).toBe('  NEW  ');
  expect(root.root.findByType(FlatList).props.data).toEqual([latest]);
  expect(root.root.findAllByType(Text).some(text => text.props.children === latest.scan_model)).toBe(true);
  const clear = input.findAllByType(AppPressable).find(button =>
    button.props.accessibilityLabel === '清空物料搜索')!;
  await act(async () => { clear.props.onPress(); });
  expect(require('@/utils/feedback').feedbackClear).not.toHaveBeenCalled();
  expect(root.root.findByType(UiInput)).toBe(input);
  expect(input.props.value).toBe('');
  expect(input.findByType(TextInput)).toBe(nativeInput);
  expect(loadPage).toHaveBeenCalledTimes(3);
  expect(loadPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, keyword: '' });
  expect(root.root.findByType(FlatList).props.data).toEqual([binding]);
});

it('keeps the three original actions in a single dialog and returns to the binding page on cancel', async () => {
  expect(visibleModals()).toHaveLength(0);
  expect(root.root.findAllByType(UiToolbarButton).map(button => button.props.label))
    .toEqual(['新增', '维护供应商', '数据工具', '上一页', '下一页']);
  expect(root.root.findByType(UiPagination).findAllByType(UiToolbarButton).every(button => button.props.disabled)).toBe(true);
  await openExcelTools();
  expect(visibleModals()).toHaveLength(1);
  const card = visibleModals()[0].findByType(AppModalCard);
  expect(card.props.title).toBe('物料绑定数据工具');
  expect(card.findAllByType(UiToolbarButton).map(button => button.props.label)).toEqual(['下载导入模板', '从 Excel 导入', '导出全部绑定']);
  await act(async () => { card.props.onClose(); });
  expect(visibleModals()).toHaveLength(0);
  await openExcelTools();
  await act(async () => { visibleModals()[0].props.onRequestClose(); });
  expect(visibleModals()).toHaveLength(0);
  await openExcelTools();
  jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({ canceled: true, assets: null });
  await pressTool('从 Excel 导入');
  expect(database.importInventoryBindings).not.toHaveBeenCalled();
  expect(useCustomAlert().showSuccess).not.toHaveBeenCalled();
  expect(visibleModals()).toHaveLength(0);
});

it('opens only one system picker and reports file creation when the Android share sheet returns', async () => {
  let finishSharing!: () => void;
  jest.mocked(Sharing.shareAsync).mockReturnValueOnce(new Promise(resolve => { finishSharing = resolve; }));
  await openExcelTools();
  const actions = visibleModals()[0].findAllByType(UiToolbarButton);
  await act(async () => {
    actions[0].props.onPress();
    actions[2].props.onPress();
  });
  expect(visibleModals()).toHaveLength(0);
  expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
  expect(FileSystem.writeAsStringAsync).toHaveBeenCalledTimes(1);
  await act(async () => { finishSharing(); });
  expect(useCustomAlert().showSuccess).toHaveBeenCalledWith('导入模板文件已生成');
  await openExcelTools();
  await pressTool('导出全部绑定');
  expect(useCustomAlert().showSuccess).toHaveBeenCalledWith('已生成绑定文件，共 1 条');
});

it('reports unavailable sharing and allows another export after a failed read', async () => {
  await openExcelTools();
  jest.mocked(database.getAllInventoryBindings).mockRejectedValueOnce(new Error('读取失败'));
  await pressTool('导出全部绑定');
  expect(useCustomAlert().showError).toHaveBeenCalledWith('导出失败，请重试');
  jest.mocked(Sharing.isAvailableAsync).mockResolvedValueOnce(false);
  await openExcelTools();
  await pressTool('导出全部绑定');
  expect(useCustomAlert().showError).toHaveBeenCalledWith('当前设备不支持文件分享，未能导出绑定');
  expect(Sharing.shareAsync).not.toHaveBeenCalled();
});
async function importRows(rows: unknown[][]) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Bindings');
  jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue(XLSX.write(workbook, { type: 'base64', bookType: 'xlsx' }));
  await openExcelTools();
  await pressTool('从 Excel 导入');
}
function exportedRows(): unknown[][] {
  const data = jest.mocked(FileSystem.writeAsStringAsync).mock.calls.at(-1)![1];
  const workbook = XLSX.read(data, { type: 'base64' });
  return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
}

it('imports formatted identifiers and reports actual worksheet rows including gaps', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([]);
  XLSX.utils.sheet_add_aoa(sheet, [fieldOrder, ['M', 1, '', 1], [], ['NO-CODE'], ['', '002.00']], { origin: 'C4' });
  sheet['!ref'] = 'C4:G8';
  sheet.D5.z = '000.00';
  sheet.F5.z = '000';
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, '绑定');
  jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue(XLSX.write(book, { type: 'base64', bookType: 'xlsx' }));
  await openExcelTools();
  await pressTool('从 Excel 导入');
  expect(database.importInventoryBindings).toHaveBeenCalledWith([expect.objectContaining({
    excelRow: 5, scan_model: 'M', inventory_code: '001.00', versions: ['001'],
  })]);
  const message = jest.mocked(useCustomAlert().showWarning).mock.calls[0][0];
  expect(message).toContain('跳过 2 行');
  expect(message).toContain('第 7 行：缺少存货编码');
  expect(message).toContain('第 8 行：缺少型号');
});

it('reports every incomplete data row when none can be imported', async () => {
  await importRows([fieldOrder, ['ONLY-MODEL'], [], ['', '', '只有供应商']]);
  expect(database.importInventoryBindings).not.toHaveBeenCalled();
  expect(useCustomAlert().showWarning).toHaveBeenCalledWith(expect.stringContaining('第 4 行：缺少型号、存货编码'));
});

it('includes conflicts beyond the fifth one in the scrollable result', async () => {
  const conflicts = Array.from({ length: 7 }, (_, i) => `第 ${i + 2} 行：冲突`);
  jest.mocked(database.importInventoryBindings).mockResolvedValue({ inserted: 0, updated: 0, unchanged: 0, conflicts });
  await importRows([fieldOrder, ...conflicts.map((_, i) => ['M', 'C' + i])]);
  expect(useCustomAlert().showWarning).toHaveBeenCalledWith(expect.stringContaining(conflicts.join('\n')));
});

it('shows complete identifiers and supplier names when an operator expands a binding', async () => {
  const findText = (value: string) => root.root.findAllByType(Text).find(node => node.props.children === value);
  const toggleBinding = async () => {
    const header = root.root.findAllByType(TouchableOpacity).find(button =>
      button.findAllByType(Text).some(node => node.props.children === binding.scan_model));
    await act(async () => { header!.props.onPress(); });
  };
  expect(findText(binding.scan_model)?.props.numberOfLines).toBe(1);
  await toggleBinding();
  for (const value of [binding.scan_model, binding.inventory_code, binding.supplier!]) {
    const field = findText(value);
    expect(field).toBeDefined();
    expect(field!.props.numberOfLines).toBeUndefined();
  }
  await toggleBinding();
  expect(findText(binding.scan_model)?.props.numberOfLines).toBe(1);
  expect(findText(binding.inventory_code)).toBeUndefined();
});

it.each(['新增', '编辑'])('keeps %s form fields in the requested order with correct values', async (mode) => {
  if (mode === '新增') await pressTool('新增');
  else {
    for (const label of [binding.scan_model, '编辑']) {
      await act(async () => {
        root.root.findAllByType(TouchableOpacity).find(button =>
          button.findAllByType(Text).some(text => text.props.children === label))!.props.onPress();
      });
    }
  }
  const fields = root.root.findAllByType(AppFormField);
  expect(fields.map(field => field.props.label)).toEqual(fieldOrder);
  expect(fields.map(field => Boolean(field.props.required))).toEqual([true, true, false, false, false]);
  expect(fields.map(field => field.props.label === '供应商'
    ? field.findByType(TouchableOpacity).props.accessibilityValue.text.replace(/^未设置$/, '')
    : field.findByType(TextInput).props.value)).toEqual(mode === '新增'
    ? ['', '', '', '', '']
    : [binding.scan_model, binding.inventory_code, binding.supplier, binding.version, binding.description]);
});

async function fillBinding(model = 'NEW-MODEL', code = 'NEW-CODE') {
  for (const [label, value] of [['扫描型号', model], ['存货编码', code]]) {
    await act(async () => {
      root.root.findAllByType(AppFormField).find(field => field.props.label === label)!
        .findByType(TextInput).props.onChangeText(value);
    });
  }
}

async function openSupplierSelection() {
  await act(async () => {
    root.root.findAllByType(TouchableOpacity).find(item => item.props.accessibilityLabel === '选择物料供应商')!.props.onPress();
  });
}

it('opens supplier maintenance from the toolbar without a material form', async () => {
  expect(root.root.findAllByType(SupplierManager).filter(node => node.props.visible !== false)).toHaveLength(0);
  await pressTool('维护供应商');
  expect(root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!.props.mode).toBe('manage');
  expect(root.root.findAllByType(AppFormField)).toHaveLength(0);
  await act(async () => { root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!.props.onClose(); });
  expect(root.root.findAllByType(SupplierManager).filter(node => node.props.visible !== false)).toHaveLength(0);
});

it('keeps typed model and code when selecting or cancelling a supplier and saves the selected name', async () => {
  await pressTool('新增');
  await fillBinding();
  await openSupplierSelection();
  expect(root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!.props.mode).toBe('select');
  await act(async () => { root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!.props.onClose(); });
  expect(root.root.findAllByType(AppFormField)[0].findByType(TextInput).props.value).toBe('NEW-MODEL');
  await openSupplierSelection();
  await act(async () => { root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!.props.onSelect('新供应商'); });
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).toHaveBeenCalledWith({
    scan_model: 'NEW-MODEL', inventory_code: 'NEW-CODE', version: '', versions: [], supplier: '新供应商', description: '',
  });
});

it('allows saving without a supplier', async () => {
  await pressTool('新增');
  await fillBinding();
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).toHaveBeenCalledWith(expect.objectContaining({ supplier: '' }));
});

it.each([
  ['the same material', binding.id, '已补充分配的供应商'],
  ['a different material', 'another-binding-id', binding.supplier],
])('preserves editing fields and synchronizes only %s when assigning through maintenance', async (_case, assignedId, expectedSupplier) => {
  for (const label of [binding.scan_model, '编辑']) {
    await act(async () => {
      root.root.findAllByType(TouchableOpacity).find(button =>
        button.findAllByType(Text).some(text => text.props.children === label))!.props.onPress();
    });
  }
  await fillBinding('DRAFT-MODEL', 'DRAFT-CODE');
  await openSupplierSelection();
  const panel = () => root.root.findAllByType(SupplierManager).find(node => node.props.visible !== false)!;
  jest.mocked(database.getInventoryBindingsPage).mockClear();
  await act(async () => { panel().props.onAssigned(assignedId, '已补充分配的供应商'); });
  expect(database.getInventoryBindingsPage).toHaveBeenCalledWith({ page: 1, pageSize: 10, keyword: '' });
  expect(panel().props.visible).toBe(true);
  expect(panel().props.value).toBe(expectedSupplier);
  await act(async () => { panel().props.onClose(); });
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateInventoryBinding).toHaveBeenCalledWith(binding.id, {
    ...expectedBinding, scan_model: 'DRAFT-MODEL', inventory_code: 'DRAFT-CODE', supplier: expectedSupplier,
  });
});

it('shows the actual binding validation failure and keeps the form for correction', async () => {
  let fail!: (error: Error) => void;
  jest.mocked(database.addInventoryBinding).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  await pressTool('新增');
  await fillBinding();
  const card = visibleModals()[0].findByType(AppModalCard);
  const field = card.findAllByType(AppFormField)[0];
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(card.props.closeDisabled).toBe(true);
  expect(card.findAllByType(AppFormField)[0]).toBe(field);
  await act(async () => { fail(new Error('该型号及版本已关联销售退货，不能更改存货编码')); });
  expect(card.props.closeDisabled).toBe(false);
  expect(card.findAllByType(AppFormField)[0]).toBe(field);
  expect(useCustomAlert().showError).toHaveBeenCalledWith('该型号及版本已关联销售退货，不能更改存货编码');
  expect(root.root.findAllByType(AppFormField)).toHaveLength(5);
});

it('paginates only the submitted search and blocks repeated and out-of-range page requests', async () => {
  const loadPage = jest.mocked(database.getInventoryBindingsPage);
  const input = root.root.findByType(UiInput);
  const pager = () => root.root.findByType(UiPagination);
  const disabled = () => pager().findAllByType(UiToolbarButton).map(button => button.props.disabled);
  loadPage.mockResolvedValueOnce({ items: [binding], total: 15, page: 1, pageSize: 10 });
  await act(async () => { input.props.onChangeText(' Pai '); });
  await act(async () => { input.props.onSubmitEditing(); });
  expect(pager().props).toMatchObject({ page: 1, totalPages: 2, totalCount: 15 });
  expect(disabled()).toEqual([true, false]);
  await act(async () => { input.props.onChangeText('还未提交的新搜索'); });
  let finish!: (result: database.InventoryBindingPageResult) => void;
  loadPage.mockClear().mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await pressTool('上一页');
  await pressTool('下一页');
  expect(disabled()).toEqual([true, true]);
  await pressTool('下一页');
  expect(loadPage).toHaveBeenCalledTimes(1);
  expect(loadPage).toHaveBeenCalledWith({ page: 2, pageSize: 10, keyword: 'Pai' });
  await act(async () => { finish({ items: [binding], total: 15, page: 2, pageSize: 10 }); });
  expect(disabled()).toEqual([false, true]);
  await pressTool('下一页');
  expect(loadPage).toHaveBeenCalledTimes(1);
  await pressTool('上一页');
  expect(loadPage).toHaveBeenLastCalledWith({ page: 1, pageSize: 10, keyword: 'Pai' });
  expect(input.props.value).toBe('还未提交的新搜索');
});

it('exports columns and values in the new order and can import the result unchanged', async () => {
  await openExcelTools();
  await pressTool('导出全部绑定');
  const rows = exportedRows();
  expect(rows[0]).toEqual([...fieldOrder, '创建时间']);
  expect(rows[1].slice(0, 5)).toEqual([binding.scan_model, binding.inventory_code, binding.supplier, binding.version, binding.description]);
  await importRows(rows);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([{ ...expectedBinding, excelRow: 2 }]);
});

it('exports the reordered template without a hint row that could be imported as data', async () => {
  await openExcelTools();
  await pressTool('下载导入模板');
  const rows = exportedRows();
  expect(rows).toEqual([
    ['扫描型号（必填）', '存货编码（必填）', '供应商（可选）', '版本号（可选）', '描述（可选）'],
    ['示例型号ABC', 'INV001', '供应商A', 'A1\nA2', '这是示例描述'],
  ]);
  await importRows(rows);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([
    { excelRow: 2, scan_model: '示例型号ABC', inventory_code: 'INV001', supplier: '供应商A', version: 'A1', versions: ['A1', 'A2'], description: '这是示例描述' },
  ]);
});

it.each(['版本号', '版本号（可选）'])('imports the old column order with %s without mixing supplier and version', async (versionHeader) => {
  await importRows([
    ['型号', versionHeader, '存货编码', '供应商', '描述（可选）'],
    [binding.scan_model, binding.version, binding.inventory_code, binding.supplier, binding.description],
  ]);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([{ ...expectedBinding, excelRow: 2 }]);
});

it('accepts an empty version and reordered columns while preserving case', async () => {
  await importRows([
    ['供应商', '扫描型号', '版本号', '描述', '存货编码'],
    [binding.supplier, binding.scan_model, '', binding.description, binding.inventory_code],
  ]);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([{ ...expectedBinding, excelRow: 2, version: undefined, versions: [] }]);
});

it.each([
  ['扫描型号', '供应商'],
  ['扫描型号', '存货编码', '型号'],
  ['扫描型号', '存货编码', '供应商', '供应商（可选）'],
  ['扫描型号', '存货编码', '版本号2', '版本号2（可选）'],
  ['扫描型号', '存货编码', '版本号', '版本号1'],
])('rejects missing or ambiguous column headers: %j', async (...headers) => {
  await importRows([headers, ['Model', 'IC.01', 'Supplier', 'Supplier']]);
  expect(database.importInventoryBindings).not.toHaveBeenCalled();
  expect(useCustomAlert().showError).toHaveBeenCalled();
});

function versionFields() {
  return root.root.findAllByType(AppFormField).find(field => field.props.label === '版本号')!.findAllByType(TextInput);
}

async function pressVersionAction(label: string) {
  await act(async () => {
    root.root.findAllByType(TouchableOpacity).find(button => button.props.accessibilityLabel === label)!.props.onPress();
  });
}

async function changeVersion(index: number, value: string) {
  await act(async () => { versionFields()[index].props.onChangeText(value); });
}

async function openBindingForEdit() {
  for (const label of [binding.scan_model, '编辑']) {
    await act(async () => {
      root.root.findAllByType(TouchableOpacity).find(button =>
        button.findAllByType(Text).some(text => text.props.children === label))!.props.onPress();
    });
  }
}

it('adds multiple version inputs and saves trimmed, case-insensitive unique versions without splitting punctuation', async () => {
  await pressTool('新增');
  await fillBinding();
  await changeVersion(0, ' A1 ');
  for (const value of ['A2/R8', ' a1 ', 'B,3', '']) {
    await pressVersionAction('添加版本号');
    await changeVersion(versionFields().length - 1, value);
  }
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).toHaveBeenCalledWith(expect.objectContaining({
    version: 'A1', versions: ['A1', 'A2/R8', 'B,3'],
  }));
});

it('removes an added version without losing other rows or the typed material fields', async () => {
  await pressTool('新增');
  await fillBinding();
  await changeVersion(0, 'V1');
  await pressVersionAction('添加版本号');
  await changeVersion(1, 'V2');
  await pressVersionAction('添加版本号');
  await changeVersion(2, 'V3');
  await pressVersionAction('删除版本号2');
  expect(versionFields().map(input => input.props.value)).toEqual(['V1', 'V3']);
  await pressVersionAction('删除版本号2');
  expect(versionFields().map(input => input.props.value)).toEqual(['V1']);
  await changeVersion(0, '');
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).toHaveBeenCalledWith(expect.objectContaining({
    scan_model: 'NEW-MODEL', inventory_code: 'NEW-CODE', version: '', versions: [],
  }));
});

it('loads every saved version when editing and cancellation leaves the saved list unchanged', async () => {
  const multiple = { ...binding, versions: ['A1', 'B2', 'C3'] };
  jest.mocked(database.getInventoryBindingsPage).mockResolvedValue({ items: [multiple], total: 1, page: 1, pageSize: 10 });
  await act(async () => { root.unmount(); root = TestRenderer.create(<InventoryBindingScreen />); });
  await openBindingForEdit();
  expect(versionFields().map(input => input.props.value)).toEqual(['A1', 'B2', 'C3']);
  await pressVersionAction('删除版本号2');
  await act(async () => { root.root.findByType(AppModalActions).props.onSecondaryPress(); });
  expect(database.updateInventoryBinding).not.toHaveBeenCalled();
  await act(async () => {
    root.root.findAllByType(TouchableOpacity).find(button =>
      button.findAllByType(Text).some(text => text.props.children === '编辑'))!.props.onPress();
  });
  expect(versionFields().map(input => input.props.value)).toEqual(['A1', 'B2', 'C3']);
  await changeVersion(0, '');
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.updateInventoryBinding).toHaveBeenCalledWith(binding.id, expect.objectContaining({
    version: 'B2', versions: ['B2', 'C3'],
  }));
});

it('identifies an overlapping secondary version and keeps the form open instead of saving', async () => {
  jest.mocked(database.getAllInventoryBindings).mockResolvedValue([{ ...binding, versions: ['A1', 'B2'] }]);
  await pressTool('新增');
  await fillBinding(binding.scan_model);
  await changeVersion(0, 'C3');
  await pressVersionAction('添加版本号');
  await changeVersion(1, ' b2 ');
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).not.toHaveBeenCalled();
  expect(useCustomAlert().showWarning).toHaveBeenCalledWith(expect.stringContaining('版本号「B2」'));
  expect(versionFields()).toHaveLength(2);
});

it('allows an explicit version alongside a different-code generic binding for the same model', async () => {
  jest.mocked(database.getAllInventoryBindings).mockResolvedValue([{ ...binding, version: '', versions: [] }]);
  await pressTool('新增');
  await fillBinding(binding.scan_model);
  await changeVersion(0, 'A1');
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).toHaveBeenCalledWith(expect.objectContaining({ versions: ['A1'] }));
});

it('rejects a second generic binding when every added version row is blank', async () => {
  jest.mocked(database.getAllInventoryBindings).mockResolvedValue([{ ...binding, version: '', versions: [] }]);
  await pressTool('新增');
  await fillBinding(binding.scan_model);
  await pressVersionAction('添加版本号');
  await act(async () => { root.root.findByType(AppModalActions).props.onPrimaryPress(); });
  expect(database.addInventoryBinding).not.toHaveBeenCalled();
  expect(useCustomAlert().showWarning).toHaveBeenCalledWith(expect.stringContaining('通用绑定'));
});

it('exports every saved version in one cell and imports the generated workbook directly', async () => {
  jest.mocked(database.getAllInventoryBindings).mockResolvedValue([
    { ...binding, versions: ['A1', 'V2/R8', 'B,3'] },
    { ...binding, scan_model: 'OTHER', inventory_code: 'OTHER-CODE', version: '', versions: [] },
  ]);
  await openExcelTools();
  await pressTool('导出全部绑定');
  const rows = exportedRows();
  expect(rows[0]).toEqual([...fieldOrder, '创建时间']);
  expect(rows[1].slice(3, 5)).toEqual(['A1\nV2/R8\nB,3', binding.description]);
  expect(rows[2].slice(3, 5)).toEqual(['', binding.description]);
  const data = jest.mocked(FileSystem.writeAsStringAsync).mock.calls.at(-1)![1];
  const archive = XLSX.CFB.read(data, { type: 'base64' });
  const readXml = (path: string) => Buffer.from(XLSX.CFB.find(archive, path).content).toString('utf8');
  const sheetXml = readXml('/xl/worksheets/sheet1.xml');
  const stylesXml = readXml('/xl/styles.xml');
  const styleIndex = Number(sheetXml.match(/<c\b[^>]* r="D2"[^>]* s="(\d+)"/)?.[1]);
  const cellStyles = stylesXml.match(/<cellXfs\b[^>]*>(.*?)<\/cellXfs>/)?.[1]
    .match(/<xf\b[^>]*?(?:\/>|>.*?<\/xf>)/g);
  expect(cellStyles?.[styleIndex]).toContain('wrapText="1"');
  expect(Number(sheetXml.match(/<row\b[^>]* r="2"[^>]* ht="(\d+)"/)?.[1])).toBeGreaterThanOrEqual(45);

  jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue(data);
  await openExcelTools();
  await pressTool('从 Excel 导入');
  expect(database.importInventoryBindings).toHaveBeenCalledWith([
    { ...expectedBinding, excelRow: 2, versions: ['A1', 'V2/R8', 'B,3'] },
    { ...expectedBinding, excelRow: 3, scan_model: 'OTHER', inventory_code: 'OTHER-CODE', version: undefined, versions: [] },
  ]);
});

it('imports Excel line breaks and deduplicates versions without splitting their punctuation', async () => {
  await importRows([
    fieldOrder,
    [binding.scan_model, binding.inventory_code, binding.supplier, ' A1\r\nV2/R8\rB,3\n a1 \n', binding.description],
  ]);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([
    { ...expectedBinding, excelRow: 2, versions: ['A1', 'V2/R8', 'B,3'] },
  ]);
});

it('imports reordered numbered version columns as whole values and ignores blank or duplicate inputs', async () => {
  await importRows([
    ['扫描型号', '版本号3', '存货编码', '版本号2（可选）', '版本号', '供应商', '版本号4', '描述'],
    [binding.scan_model, 'B,3', binding.inventory_code, 'V2/R8', 'A1', binding.supplier, ' a1 ', binding.description],
  ]);
  expect(database.importInventoryBindings).toHaveBeenCalledWith([
    { ...expectedBinding, excelRow: 2, versions: ['A1', 'V2/R8', 'B,3'] },
  ]);
});
