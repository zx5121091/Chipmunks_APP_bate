import { StyleSheet, type ScaledSize } from 'react-native';
import { BorderRadius, BorderWidth, Spacing, Theme, Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { withAlpha } from '@/utils/colors';
import { rf, scaleControlSize } from '@/utils/responsive';

export const createStyles = (theme: Theme, { scale, fontScale }: ScaledSize) => {
  const queryLabelText = Typography.caption;
  // “现存量合计” uses five full-width glyphs. Android rounds font sizes up to physical pixels.
  const queryLabelGlyphWidth = Math.ceil(queryLabelText.fontSize * fontScale * scale) / scale;
  const queryLabelWidth = Math.max(60, Math.ceil(5 * queryLabelGlyphWidth));

  return StyleSheet.create({
    container: { flex: 1 },
    queryCard: {
      minHeight: 68,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.sm,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      backgroundColor: theme.backgroundDefault,
      borderBottomWidth: BorderWidth.thin,
      borderBottomColor: theme.borderLight,
    },
    queryMain: {
      flex: 1,
      minWidth: 0,
      gap: 6,
    },
    queryFieldRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: Spacing.xs,
    },
    queryLabel: {
      width: queryLabelWidth,
      flexShrink: 0,
      ...queryLabelText,
      color: theme.textSecondary,
      fontWeight: '800',
    },
    queryValue: {
      flex: 1,
      minWidth: 0,
      ...Typography.smallMedium,
      color: theme.textPrimary,
      fontWeight: '800',
    },
    queryTime: {
      ...Typography.tiny,
      color: theme.textMuted,
    },
    queryBadge: {
      minHeight: 28,
      paddingHorizontal: 10,
      borderRadius: BorderRadius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(theme.primary, theme.isDark ? 0.2 : 0.12),
    },
    queryBadgeText: {
      ...Typography.captionMedium,
      color: theme.primary,
      fontWeight: '800',
    },
    list: {
      flex: 1,
    },
    listContent: {
      padding: Spacing.sm,
      gap: Spacing.sm,
    },
    listEmptyContent: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: Spacing.md,
    },
    stockCard: {
      minHeight: scaleControlSize(68),
      justifyContent: 'center',
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      backgroundColor: theme.backgroundDefault,
      borderWidth: UI_REDESIGN_TOKENS.border.thin,
      borderColor: theme.border,
    },
    stockCardHeader: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: Spacing.sm,
    },
    stockTitleBlock: {
      flex: 1,
      minWidth: 0,
    },
    stockWarehouseName: {
      ...Typography.smallMedium,
      color: theme.textPrimary,
      fontWeight: '800',
    },
    stockWarehouseCode: {
      ...Typography.tiny,
      color: theme.textMuted,
      marginTop: 4,
    },
    stockQuantityBlock: {
      alignItems: 'flex-end',
      flexShrink: 0,
    },
    stockQuantity: {
      fontSize: rf(20),
      lineHeight: rf(26),
      color: theme.primary,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    stockQuantityLabel: {
      ...Typography.tiny,
      color: theme.textMuted,
      marginTop: 2,
    },
    empty: {
      width: '100%',
    },
  });
};
