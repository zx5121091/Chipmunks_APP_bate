import TestRenderer, { act } from 'react-test-renderer';
import { TextInput } from 'react-native';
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

it('selects only eligible items on this page, asks before deletion and clears selection on page and account changes', async () => {
  await act(async () => { button('全选本页').props.onPress(); });
  await act(async () => { button('批量删除 (1)').props.onPress(); });
  expect(mockConfirm.mock.calls[0][1]).toContain('#F6P012');
  expect(voidInternalLabels).not.toHaveBeenCalled();
  await act(async () => { root.root.findByType(UiPagination).props.onPageChange(2); });
  await waitForPage();
  expect(button('批量删除 (0)').props.disabled).toBe(true);
  await act(async () => { button('全选本页').props.onPress(); });
  await act(async () => { root.root.findByType(WarehouseAccountRow).props.onChange(ERP_ACCOUNTS[1]); });
  await waitForPage();
  expect(getInternalLabelsPage).toHaveBeenLastCalledWith('wuxi-duneng', '', 1);
  expect(button('批量删除 (0)').props.disabled).toBe(true);
});

it('deletes only after explicit confirmation and reloads the registry', async () => {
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
