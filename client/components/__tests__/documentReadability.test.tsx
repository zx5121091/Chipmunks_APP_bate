import { Dimensions, StyleSheet, Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { Colors, getStatusTextColors, Typography } from '@/constants/theme';
import { HistoryDocumentContent } from '@/components/history/HistoryDocumentContent';
import { createStyles as historyStyles } from '@/components/history/styles';
import { createStyles as orderStyles } from '@/screens/orders/styles';
import { createStyles as purchaseStyles } from '@/screens/purchase-receive/styles';
import { withAlpha } from '@/utils/colors';

const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const over = (base: number[], tint: string, alpha: number) =>
  rgb(tint).map((channel, i) => channel * alpha + base[i] * (1 - alpha));
function contrast(text: string, background: number[]) {
  const luminance = (channels: number[]) => channels
    .map(c => c / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((value, c, i) => value + [0.2126, 0.7152, 0.0722][i] * c, 0);
  const a = luminance(rgb(text)), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe.each(['light', 'dark'] as const)('%s document text', mode => {
  const theme = Colors[mode];
  const ink = getStatusTextColors(theme);
  const card = rgb(theme.backgroundDefault);

  it('keeps the original purchase badge tints and gives their labels independent contrast', () => {
    const styles = purchaseStyles(theme);
    const alpha = theme.isDark ? 0.2 : 0.12;
    expect(styles.pendingBadge.backgroundColor).toBe(withAlpha(theme.warning, alpha));
    expect(styles.completedBadge.backgroundColor).toBe(withAlpha(theme.success, alpha));
    expect(contrast(styles.pendingBadgeText.color, over(card, theme.warning, alpha))).toBeGreaterThanOrEqual(4.5);
    const complete = over(card, theme.success, theme.isDark ? 0.08 : 0.04);
    expect(contrast(styles.completedBadgeText.color, over(complete, theme.success, alpha))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['pending', '待同步', 'warning'],
    ['failed', '同步失败', 'error'],
    ['success', '已同步', 'success'],
  ] as const)('shows a legible %s state and preserves the date and account', async (state, label, tone) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    let root: TestRenderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        root = TestRenderer.create(<HistoryDocumentContent
          item={{ sync_status: state, model_count: 1, record_count: 1, total_quantity: 20 }}
          number="IN-123" date="2026/12/13 10:20" accountLabel="上海花栗鼠" icon="log-in" quantityLabel="PCS"
          isExpanded={false} detailLoading={false} syncing={false} resyncDocument={jest.fn()}
          theme={theme} styles={historyStyles(theme)}>{null}</HistoryDocumentContent>);
      });
      const texts = root!.root.findAllByType(Text);
      const style = (value: string) => {
        const node = texts.find(text => [text.props.children].flat().join('') === value);
        expect(node).toBeDefined();
        return StyleSheet.flatten(node!.props.style);
      };
      const status = style(label + ' ·');
      expect(status).toMatchObject({ ...Typography.caption, color: ink[tone] });
      expect(contrast(status.color, card)).toBeGreaterThanOrEqual(4.5);
      const action = style(state === 'pending' ? '同步到电脑' : '重新同步');
      expect(contrast(action.color, over(card, theme[tone], 0x14 / 255))).toBeGreaterThanOrEqual(4.5);
      expect(style('2026-12-13 ·')).toMatchObject(Typography.caption);
      expect(style('上海花栗鼠')).toMatchObject(Typography.caption);
    } finally {
      if (root) await act(async () => { root!.unmount(); });
    }
  });
});

it.each(['PCS', '实盘'] as const)('keeps each %s statistic in one wrapping text block with its label', async unit => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const theme = Colors.light;
  const styles = historyStyles(theme);
  let root: TestRenderer.ReactTestRenderer | undefined;
  try {
    await act(async () => {
      root = TestRenderer.create(<HistoryDocumentContent
        item={{ sync_status: 'pending', model_count: 0, record_count: 26, total_quantity: 12345678 }}
        number="SIM-1" date="2026/12/20" accountLabel="模拟账套" icon={unit === 'PCS' ? 'log-in' : 'check-square'}
        quantityLabel={unit} isExpanded={false} detailLoading={false} syncing={false} resyncDocument={jest.fn()}
        theme={theme} styles={styles}>{null}</HistoryDocumentContent>);
    });
    const blocks = root!.root.findAllByType(Text).filter(node => node.props.style === styles.statItem);
    expect(blocks).toHaveLength(3);
    expect(blocks.map(node => {
      expect(node.props.numberOfLines).toBeUndefined();
      const [value, newline, label] = node.props.children;
      expect(newline).toBe('\n');
      expect(value.props.style).toBe(styles.statValue);
      expect(label.props.style).toBe(styles.statLabel);
      return [value.props.children, label.props.children];
    })).toEqual([[0, '型号'], [26, '明细'], ['12,345,678', unit]]);
  } finally {
    if (root) await act(async () => { root!.unmount(); });
  }
});

it('keeps document numbers, models and dates consistent as the viewport changes', () => {
  const original = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
  try {
    for (const width of [320, 360, 768, 320]) {
      const viewport = { width, height: 640, scale: 1.375, fontScale: 1.3 };
      Dimensions.set({ window: viewport, screen: viewport });
      const orders = orderStyles(Colors.light), history = historyStyles(Colors.light), purchase = purchaseStyles(Colors.light);
      for (const title of [orders.orderNo, history.documentNo, purchase.voucherCode]) {
        expect(title).toMatchObject({ ...Typography.smallMedium, fontWeight: '800' });
      }
      for (const model of [orders.materialModel, history.detailGroupTitle, purchase.lineSpecification]) {
        expect(model).toMatchObject({ ...Typography.captionMedium, fontWeight: '700' });
      }
      expect(purchase.voucherMeta).toMatchObject(Typography.caption);
      expect(orders.orderDate).toMatchObject(Typography.caption);
    }
  } finally {
    Dimensions.set(original);
  }
});
