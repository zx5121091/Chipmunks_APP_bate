import { Dimensions, StyleSheet } from 'react-native';
import { withAlpha } from '@/utils/colors';
import { Spacing, BorderRadius, BorderWidth, Theme, Typography } from '@/constants/theme';
import { APP_MODAL_MAX_WIDTH } from '@/constants/modal';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET, rf } from '@/utils/responsive';

export const createStyles = (theme: Theme) => {
  const { width, height } = Dimensions.get('window');
  const isCompactScreen = width <= 390 || height <= 760;

  return StyleSheet.create({
  container: { flex: 1 },

  completionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
    marginBottom: isCompactScreen ? 6 : Spacing.xs,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs + 2,
    borderWidth: UI_REDESIGN_TOKENS.border.thin,
    borderColor: withAlpha(theme.success, 0.36),
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: withAlpha(theme.success, theme.isDark ? 0.18 : 0.1),
  },

  completionBannerText: {
    ...Typography.captionMedium,
    flexShrink: 1,
    color: theme.success,
    textAlign: 'center',
  },

  list: {
    flex: 1,
  },

  listContent: {
    paddingBottom: isCompactScreen ? Spacing.sm : Spacing.md,
  },

  listEmptyContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },

  // 聚合项容器
  itemContainer: {
    marginHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    marginTop: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: theme.backgroundDefault,
    borderWidth: BorderWidth.thin,
    borderColor: theme.borderLight,
    overflow: 'hidden',
  },

  // 聚合项主行（两行布局：型号 + 版本/数量）
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: isCompactScreen ? Spacing.sm : Spacing.md,
    paddingHorizontal: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    backgroundColor: theme.backgroundDefault,
  },

  itemLeft: {
    flex: 1,
    minWidth: 0,
  },

  itemModel: {
    ...Typography.smallMedium,
    fontWeight: '700',
    color: theme.textPrimary,
  },

  itemBatch: {
    ...Typography.caption,
    color: theme.textSecondary,
    marginTop: 1,
  },

  itemRight: {
    alignItems: 'flex-end',
  },

  itemQty: {
    ...Typography.title,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    color: theme.primary,
  },

  // 明细容器
  detailsContainer: {
    backgroundColor: theme.backgroundTertiary,
    marginLeft: isCompactScreen ? Spacing.lg : Spacing.xl,
    marginRight: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    marginTop: Spacing.xs,
    marginBottom: isCompactScreen ? Spacing.xs : Spacing.sm,
    borderRadius: BorderRadius.sm,
    paddingHorizontal: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    paddingVertical: isCompactScreen ? 6 : Spacing.xs,
  },

  detailItem: {
    paddingVertical: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    paddingHorizontal: isCompactScreen ? Spacing.sm : Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderLight,
  },

  detailText: {
    ...Typography.small,
    color: theme.textSecondary,
    lineHeight: Typography.small.lineHeight,
  },

  erpLineCard: {
    marginHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    marginTop: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: theme.backgroundDefault,
    borderWidth: BorderWidth.thin,
    borderColor: theme.borderLight,
    overflow: 'hidden',
  },

  erpLineMain: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: isCompactScreen ? Spacing.sm : Spacing.md,
    paddingHorizontal: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    gap: Spacing.xs,
  },

  erpLineContent: {
    flex: 1,
    minWidth: 0,
  },

  erpLineCode: {
    ...Typography.smallMedium,
    color: theme.textPrimary,
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
  },

  erpLineMergeHint: {
    ...Typography.caption,
    color: theme.textSecondary,
    marginTop: 2,
  },

  erpLineProgressTrack: {
    height: 5,
    flexDirection: 'row',
    backgroundColor: theme.backgroundTertiary,
    borderRadius: BorderRadius.full,
    overflow: 'hidden',
    marginTop: Spacing.xs,
  },

  erpLineProgressFill: {
    minWidth: 0,
  },

  erpLineMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    marginTop: Spacing.xs,
  },

  erpLineMetaText: {
    ...Typography.caption,
    color: theme.textMuted,
    minWidth: 0,
    flexShrink: 1,
  },

  erpLineDetails: {
    backgroundColor: theme.backgroundTertiary,
    paddingHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    paddingVertical: isCompactScreen ? 6 : Spacing.xs,
  },

  erpLineDetailItem: {
    paddingVertical: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    paddingHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderLight,
  },

  erpLineEmptyText: {
    ...Typography.caption,
    color: theme.textMuted,
    paddingVertical: Spacing.xs,
    textAlign: 'center',
  },

  modalOverlay: {
    flex: 1,
    backgroundColor: theme.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: isCompactScreen ? Spacing.md : Spacing.lg,
  },

  outboundUnpackModalContent: {
    width: '100%',
    maxWidth: APP_MODAL_MAX_WIDTH,
    maxHeight: '84%',
  },

  modalBody: {
    paddingBottom: 0,
  },

  modalScroll: { flex: 1, minHeight: 0 },

  modalActions: {
    marginTop: 0,
  },

  outboundUnpackBodyContent: {
    paddingBottom: Spacing.md,
  },

  unpackTextInput: {
    ...Typography.body,
    color: theme.textPrimary,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.md,
    minHeight: MIN_TOUCH_TARGET,
    backgroundColor: theme.backgroundTertiary,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    borderWidth: UI_REDESIGN_TOKENS.border.thin,
    borderColor: theme.border,
  },

  readOnlyInputContent: {
    justifyContent: 'center',
  },

  unpackReadOnlyText: {
    ...Typography.small,
    color: theme.textSecondary,
    lineHeight: Typography.small.lineHeight,
  },

  unpackTraceText: {
    ...Typography.smallMedium,
    color: theme.primary,
    lineHeight: Typography.smallMedium.lineHeight,
  },

  unpackQuantityGrid: {
    flexDirection: 'row',
    gap: Spacing.xs,
  },

  unpackQuantityCell: {
    flex: 1,
    minWidth: 0,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    borderWidth: BorderWidth.thin,
    borderColor: theme.borderLight,
    backgroundColor: theme.backgroundTertiary,
    alignItems: 'center',
    gap: 2,
  },

  unpackQuantityLabel: {
    ...Typography.caption,
    color: theme.textMuted,
  },

  unpackQuantityValue: {
    ...Typography.bodyMedium,
    color: theme.textPrimary,
    fontWeight: '700',
  },

  unpackQuantityValuePrimary: {
    ...Typography.bodyMedium,
    color: theme.primary,
    fontWeight: '800',
  },

  unpackNotesInput: {
    minHeight: 76,
    textAlignVertical: 'top',
  },

  empty: {
    alignItems: 'center',
    paddingVertical: Spacing.lg,
  },

  pickerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    minHeight: MIN_TOUCH_TARGET,
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    borderRadius: BorderRadius.sm,
  },

  pickerItemActive: {
    backgroundColor: withAlpha(theme.primary, 0.06),
  },

  pickerItemText: {
    flex: 1,
    minWidth: 0,
    fontSize: rf(14),
    color: theme.textPrimary,
  },
  });
};
