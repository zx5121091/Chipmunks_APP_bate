import { Dimensions, StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Theme, BorderWidth, Typography } from '@/constants/theme';
import { MIN_TOUCH_TARGET, rf } from '@/utils/responsive';
import { getUiPrimaryLight, getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

export const createStyles = (theme: Theme, viewport = Dimensions.get('window')) => {
  const { width, height } = viewport;
  const isCompactScreen = width <= 390 || height <= 760;

  return StyleSheet.create({
    container: {
      flex: 1,
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: Spacing.xs,
      paddingBottom: Spacing.sm,
    },
    header: {
      marginHorizontal: -5,
      paddingHorizontal: 0,
      marginBottom: Spacing.xs,
    },
    // 搜索框
    searchContainer: { marginBottom: isCompactScreen ? Spacing.xs : Spacing.sm },
    searchClear: {
      padding: Spacing.xs,
      minWidth: MIN_TOUCH_TARGET,
      minHeight: MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    // 仓库选择器 + 搜索类型选择器（横向排列）
    filterRow: {
      flexDirection: 'row',
      marginBottom: isCompactScreen ? Spacing.xs : Spacing.sm,
      gap: Spacing.xs,
    },
    filterCard: {
      ...getUiSurface(theme),
      paddingHorizontal: Spacing.sm,
      paddingTop: Spacing.sm,
      marginBottom: Spacing.sm,
    },
    // 三块都从零基准按比例分配，不能给日期/导出单独设置最小宽度：
    // Android Yoga 会先保留这些宽度，再把剩余空间分配给仓库，导致只剩省略号。
    warehouseBtn: {
      flexBasis: 0,
      flexGrow: 3.6,
      flexShrink: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: Spacing.xs + 1,
      paddingHorizontal: 6,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      backgroundColor: theme.backgroundDefault,
      borderWidth: BorderWidth.thin,
      borderColor: theme.primary,
      minHeight: MIN_TOUCH_TARGET,
    },
    warehouseBtnText: {
      flex: 1,
      minWidth: 0,
      ...Typography.captionMedium,
      color: theme.primary,
      fontSize: rf(13),
      textAlign: 'center',
    },
    exportHistoryButton: {
      flexBasis: 0,
      flexGrow: 2.3,
      flexShrink: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.xs,
      paddingHorizontal: 6,
      minHeight: MIN_TOUCH_TARGET,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
      backgroundColor: theme.backgroundDefault,
    },
    exportHistoryButtonDisabled: { opacity: 0.5 },
    exportHistoryText: { fontSize: rf(11), fontWeight: '600', color: theme.textSecondary },
    toolbarRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: Spacing.sm },
    timeSegments: { flexBasis: 0, flexGrow: 4.4, flexShrink: 1, minWidth: 0, flexDirection: 'row', borderRadius: UI_REDESIGN_TOKENS.radius.control, backgroundColor: theme.backgroundDefault },
    timeSegment: { flex: 1, minHeight: MIN_TOUCH_TARGET, minWidth: 0, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'center', borderRadius: UI_REDESIGN_TOKENS.radius.control },
    timeSegmentActive: { backgroundColor: theme.primary, ...getUiPrimaryLight(theme) },
    timeSegmentText: { fontSize: rf(11), color: theme.textSecondary },
    // 搜索类型按钮（统一风格）
    searchTypeBtn: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: Spacing.xs + 1,
      paddingHorizontal: isCompactScreen ? 4 : Spacing.xs,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      backgroundColor: theme.backgroundDefault,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
      minHeight: MIN_TOUCH_TARGET,
    },
    searchTypeBtnIcon: {
      marginRight: 2,
    },
    searchTypeBtnActive: {
      backgroundColor: theme.primary,
      ...getUiPrimaryLight(theme),
      borderColor: theme.primary,
    },
    searchTypeText: {
      ...Typography.captionMedium,
      color: theme.textSecondary,
      flexShrink: 1,
    },
    searchTypeTextActive: {
      color: theme.buttonPrimaryText,
      fontWeight: '600',
    },
    // 统计卡片
    // 订单列表
    recentOrders: {
      marginTop: isCompactScreen ? 4 : Spacing.xs,
      flex: 1,
    },
    ordersList: {
      flex: 1,
    },
    ordersListContent: {
      paddingBottom: isCompactScreen ? Spacing.sm : Spacing.md,
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-start',
      marginBottom: Spacing.xs,
    },
    sectionTitle: {
      ...Typography.smallMedium,
      color: theme.textPrimary,
    },
    sectionTip: {
      ...Typography.caption,
      color: theme.textMuted,
    },
    orderItem: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: UI_REDESIGN_TOKENS.radius.card,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
      padding: isCompactScreen ? Spacing.sm : Spacing.md,
      marginBottom: Spacing.sm,
    },
    orderHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: Spacing.xs,
    },
    orderNo: {
      ...Typography.smallMedium,
      color: theme.textPrimary,
      fontWeight: '800',
    },
    orderNoTarget: {
      flex: 1,
      marginRight: Spacing.xs,
    },
    orderDate: {
      ...Typography.caption,
      color: theme.textMuted,
    },
    orderContent: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    orderInfo: {
      flex: 1,
    },
    customerName: {
      ...Typography.captionMedium,
      color: theme.textSecondary,
    },
    noCustomer: {
      ...Typography.caption,
      color: theme.textMuted,
      fontStyle: 'italic',
    },
    orderItemExpanded: {
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
      marginBottom: 0,
    },
    androidHistoryCard: {
      overflow: 'visible',
      elevation: 0,
    },
    orderHeaderLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      flex: 1,
      gap: Spacing.xs,
    },
    // 物料行共用侧边框，首尾行补齐卡片边线和间距。
    materialsList: {
      backgroundColor: theme.backgroundDefault,
      borderLeftWidth: BorderWidth.thin,
      borderRightWidth: BorderWidth.thin,
      borderColor: theme.border,
      paddingHorizontal: isCompactScreen ? 6 : Spacing.xs,
    },
    materialsListStart: {
      paddingTop: isCompactScreen ? 6 : Spacing.xs,
    },
    materialsListEnd: {
      borderBottomLeftRadius: UI_REDESIGN_TOKENS.radius.card,
      borderBottomRightRadius: UI_REDESIGN_TOKENS.radius.card,
      borderBottomWidth: BorderWidth.thin,
      marginBottom: Spacing.xs,
      paddingBottom: isCompactScreen ? 6 : Spacing.xs,
    },
    noMaterials: {
      paddingVertical: Spacing.md,
      alignItems: 'center',
    },
    noMaterialsText: {
      ...Typography.caption,
      color: theme.textMuted,
    },
    materialItem: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.sm,
      padding: isCompactScreen ? Spacing.xs : Spacing.xs + 2,
      marginBottom: Spacing.xs,
    },
    materialMainInfo: {
      flex: 1,
    },
    materialScanRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    materialIdentity: { flex: 1, minWidth: 0, ...Typography.formHint, color: theme.textPrimary },
    materialScanQuantity: { flexShrink: 0, ...Typography.captionMedium, color: theme.textPrimary },
    materialGroup: {
      paddingHorizontal: Spacing.sm,
      backgroundColor: theme.backgroundDefault,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: theme.border,
    },
    materialGroupStart: {
      paddingTop: Spacing.sm,
      borderTopLeftRadius: UI_REDESIGN_TOKENS.radius.control,
      borderTopRightRadius: UI_REDESIGN_TOKENS.radius.control,
      borderTopWidth: 1,
    },
    materialGroupEnd: {
      paddingBottom: Spacing.sm,
      marginBottom: Spacing.sm,
      borderBottomLeftRadius: UI_REDESIGN_TOKENS.radius.control,
      borderBottomRightRadius: UI_REDESIGN_TOKENS.radius.control,
      borderBottomWidth: 1,
    },
    batchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: MIN_TOUCH_TARGET, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
    batchCell: { flex: 1, minWidth: 0, ...Typography.captionMedium, fontWeight: '700', color: theme.textPrimary },
    batchQuantity: {
      flex: 0.8, textAlign: 'right', ...Typography.bodyMedium, fontWeight: '700',
      fontVariant: ['tabular-nums'], color: theme.primary,
    },
    materialModel: {
      ...Typography.captionMedium,
      fontWeight: '700',
      color: theme.textPrimary,
      textAlign: 'left',
      marginBottom: 1,
    },
    materialFieldRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 2 },
    materialFieldLabel: { width: rf(56), ...Typography.formHint, fontWeight: '700', color: theme.textSecondary, textAlign: 'left' },
    materialFieldValue: { flex: 1, minWidth: 0, ...Typography.formHint, fontWeight: '700', color: theme.textSecondary, textAlign: 'left' },
    materialSummaryRow: { flexDirection: 'row', alignItems: 'baseline', marginBottom: 2 },
    materialDetails: {
      ...Typography.formHint,
      fontWeight: '700',
      color: theme.textSecondary,
      textAlign: 'left',
      marginBottom: 1,
    },
    materialDate: {
      fontSize: rf(10),
      color: theme.textMuted,
    },
    emptyContainer: {
      alignItems: 'center',
      paddingVertical: Spacing.xl,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.sm,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
    },
    emptyText: {
      fontSize: rf(13),
      fontWeight: '600',
      color: theme.textMuted,
      marginTop: Spacing.xs,
    },
    emptyTip: {
      fontSize: rf(11),
      color: theme.textMuted,
      marginTop: 1,
    },
    emptyActionBtn: {
      marginTop: Spacing.sm,
      minHeight: MIN_TOUCH_TARGET,
      paddingHorizontal: Spacing.lg,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      backgroundColor: theme.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyActionText: {
      ...Typography.captionMedium,
      color: theme.buttonPrimaryText,
      fontWeight: '600',
    },
  });
};
