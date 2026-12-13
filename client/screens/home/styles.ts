import { StyleSheet, type ScaledSize } from 'react-native';
import {
  BorderRadius,
  BorderWidth,
  Theme,
  Typography,
} from '@/constants/theme';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

export const createStyles = (theme: Theme, { width: screenWidth, height: screenHeight, fontScale }: ScaledSize) => {
  const isCompact = screenWidth <= 390 || screenHeight <= 760;
  const isSmall = screenWidth <= 360 || screenHeight <= 680;
  const isLarge = screenWidth >= 430 || screenHeight >= 850;
  // 短窗口和小屏放大字号时，优先给最近三条单据留空间。
  const compactOperations = screenHeight < 550 || (isSmall && fontScale > 1);
  const operationIconSize = compactOperations ? 36 : 40;
  const operationIconBox = operationIconSize + 8;
  const smallCardHeight = compactOperations ? 98 : 106;

  const styles = StyleSheet.create({
    container: {
      flex: 1,
    },
    scroll: {
      flex: 1,
    },
    content: {
      flexGrow: 1,
      gap: isSmall ? 10 : 14,
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: isCompact ? 10 : 14,
      paddingBottom: isCompact ? 12 : 16,
    },
    headerStatus: {
      minHeight: 27,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 9,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
      backgroundColor: theme.backgroundDefault,
    },
    headerStatusDot: {
      width: 6,
      height: 6,
      borderRadius: BorderRadius.full,
      backgroundColor: theme.success,
    },
    headerStatusText: {
      ...Typography.captionMedium,
      color: theme.textSecondary,
      fontWeight: '700',
    },
    section: {
      gap: isSmall ? 7 : 9,
    },
    sectionHeading: {
      minHeight: 27,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    sectionTitle: {
      ...Typography.bodyMedium,
      color: theme.textPrimary,
      fontWeight: '800',
    },
    sectionAction: {
      minHeight: 28,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingLeft: 8,
    },
    sectionActionText: {
      ...Typography.captionMedium,
      color: theme.primary,
      fontWeight: '700',
    },
    operationGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: isSmall ? 8 : 10,
    },
    operationCard: {
      flexBasis: '46%',
      flexGrow: 1,
      minWidth: 0,
      minHeight: isSmall ? smallCardHeight : isLarge ? 120 : 110,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: isSmall ? 8 : 12,
      paddingVertical: isSmall ? 4 : 8,
      ...getUiSurface(theme),
    },
    operationIcon: {
      width: operationIconBox,
      height: operationIconBox,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: UI_REDESIGN_TOKENS.radius.card,
    },
    // 角标仅占图标右侧的留白，数量变化不会挤偏图文。
    badgeSlot: {
      position: 'absolute',
      top: 6,
      right: 6,
      left: '50%',
      marginLeft: operationIconBox / 2 + 3,
      alignItems: 'flex-end',
    },
    operationBadge: {
      maxWidth: '100%',
      minWidth: 22,
      minHeight: 22,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 4,
      borderRadius: BorderRadius.full,
    },
    operationBadgeText: {
      ...Typography.captionMedium,
      maxWidth: '100%',
      fontWeight: '800',
    },
    operationTitle: {
      ...Typography.bodyMedium,
      textAlign: 'center',
      color: theme.textPrimary,
      fontWeight: '800',
      marginTop: isSmall ? 3 : 5,
    },
    operationStatus: {
      ...Typography.caption,
      maxWidth: '100%',
      textAlign: 'center',
      color: theme.textSecondary,
      marginTop: 1,
    },
    recentList: {
      ...getUiSurface(theme),
    },
    recentRow: {
      minHeight: isSmall ? 50 : isLarge ? 60 : 55,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      paddingHorizontal: isSmall ? 10 : 12,
      paddingVertical: 7,
    },
    rowDivider: {
      borderTopWidth: BorderWidth.thin,
      borderTopColor: theme.borderLight,
    },
    recentMarker: {
      width: 4,
      height: isSmall ? 30 : 34,
      flexShrink: 0,
      borderRadius: BorderRadius.full,
    },
    recentBody: {
      flex: 1,
      minWidth: 0,
    },
    recentTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    recentNo: {
      ...Typography.formLabel,
      flexShrink: 1,
      color: theme.textPrimary,
      fontWeight: '800',
    },
    recentType: {
      ...Typography.formHint,
      paddingHorizontal: 4,
      borderRadius: BorderRadius.xs,
      overflow: 'hidden',
      flexShrink: 0,
      fontWeight: '800',
    },
    recentMeta: {
      ...Typography.caption,
      color: theme.textSecondary,
      marginTop: 2,
    },
    recentEmpty: {
      minHeight: isSmall ? 53 : 60,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 12,
    },
    recentEmptyText: {
      flex: 1,
      minWidth: 0,
    },
    recentEmptyTitle: {
      ...Typography.captionMedium,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    recentEmptySubtitle: {
      ...Typography.tiny,
      color: theme.textMuted,
      marginTop: 2,
    },
  });
  return { styles, operationIconSize };
};
