import { StyleSheet, type ScaledSize } from 'react-native';
import { withAlpha } from '@/utils/colors';
import { Spacing, BorderRadius, Theme } from '@/constants/theme';
import { APP_MODAL_MAX_WIDTH } from '@/constants/modal';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET, rf, scaleControlSize } from '@/utils/responsive';

export const createStyles = (theme: Theme, { fontScale }: ScaledSize) => {
  const actionSize = scaleControlSize(32);
  const nameWidth = Math.ceil(rf(14) * 4 * Math.max(1, fontScale)) + 4;
  return StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingBottom: Spacing["4xl"],
    },
    header: {
      marginHorizontal: -UI_REDESIGN_TOKENS.spacing.pageX,
      marginBottom: Spacing.sm,
    },
    // 仓库卡片
    warehouseCard: {
      ...getUiSurface(theme),
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.xs,
      marginBottom: Spacing.sm,
    },
    warehouseHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: Spacing.xs,
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    warehouseInfo: {
      flexGrow: 1,
      flexBasis: nameWidth,
      minWidth: 0,
    },
    defaultWarehouseInfo: {
      flexBasis: nameWidth + MIN_TOUCH_TARGET,
    },
    warehouseName: {
      flexShrink: 1,
      fontSize: rf(14),
      fontWeight: '600',
      color: theme.textPrimary,
      marginBottom: 2,
    },
    warehouseDesc: {
      fontSize: rf(12),
      color: theme.textMuted,
    },
    warehouseActions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      maxWidth: '100%',
      alignItems: 'center',
      marginLeft: 'auto',
    },
    actionButtonWrap: {
      width: MIN_TOUCH_TARGET,
    },
    actionButton: {
      minHeight: MIN_TOUCH_TARGET,
      justifyContent: 'center',
      alignItems: 'center',
    },
    // 圆形底只包住图标，外层继续留足 48 dp 可点击范围。
    actionIcon: {
      width: actionSize,
      height: actionSize,
      borderRadius: actionSize / 2,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    actionButtonDisabled: {
      opacity: 0.35,
    },
    defaultBadge: {
      backgroundColor: withAlpha(theme.primary, 0.08),
      paddingHorizontal: Spacing.sm,
      paddingVertical: 1,
      borderRadius: BorderRadius.sm,
      marginLeft: Spacing.xs,
    },
    defaultBadgeText: {
      fontSize: rf(10),
      color: theme.primary,
      fontWeight: '600',
    },
    // 添加按钮
    addButton: {
      paddingHorizontal: Spacing.xl,
      minWidth: 148,
    },
    addButtonWrap: {
      alignSelf: 'center',
      marginTop: Spacing.sm,
    },
    // Modal
    modalOverlay: {
      flex: 1,
      backgroundColor: theme.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      padding: Spacing.md,
    },
    modalContent: {
      width: '100%',
      maxWidth: APP_MODAL_MAX_WIDTH,
    },
    modalBody: {
      minHeight: 0,
      paddingBottom: Spacing.md,
    },
    modalActions: {
      marginTop: 0,
    },
    // 空状态
    emptyState: {
      alignItems: 'center',
      paddingVertical: Spacing["2xl"],
    },
    emptyIcon: {
      width: 64,
      height: 64,
      borderRadius: 32,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    emptyText: {
      fontSize: rf(14),
      color: theme.textMuted,
      marginTop: Spacing.sm,
    },
    emptyTitle: {
      fontSize: rf(16),
      fontWeight: '600',
      color: theme.textPrimary,
      marginTop: Spacing.md,
    },
    emptyDesc: {
      fontSize: rf(13),
      color: theme.textMuted,
      marginTop: Spacing.xs,
      textAlign: 'center',
    },
  });
};
