import { Dimensions, StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Theme, BorderWidth, Typography } from '@/constants/theme';
import { APP_MODAL_MAX_WIDTH } from '@/constants/modal';
import { rf } from '@/utils/responsive';
import { withAlpha } from '@/utils/colors';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

export const createStyles = (theme: Theme, viewport = Dimensions.get('window')) => {
  const { width, height } = viewport;
  const isCompactScreen = width <= 390 || height <= 760;

  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.backgroundRoot,
      padding: isCompactScreen ? 10 : Spacing.sm,
    },
    scrollContent: {
      padding: isCompactScreen ? 10 : Spacing.sm,
      paddingBottom: isCompactScreen ? 84 : 100,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: Spacing.sm,
      padding: isCompactScreen ? Spacing.sm : Spacing.md,
      borderRadius: BorderRadius.xl,
      backgroundColor: theme.backgroundElevated,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
      shadowColor: theme.shadowColor,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: theme.isDark ? 0.18 : 0.06,
      shadowRadius: 14,
      elevation: 3,
    },
    backButton: {
      marginRight: Spacing.sm,
      width: 42,
      height: 42,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.backgroundTertiary,
    },
    headerContent: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      ...Typography.h4,
      color: theme.textPrimary,
    },
    subtitle: {
      ...Typography.caption,
      color: theme.textSecondary,
      marginTop: 1,
    },
    // 搜索框
    searchContainer: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.backgroundElevated,
      borderRadius: BorderRadius.xl,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
      paddingHorizontal: Spacing.sm,
      marginBottom: isCompactScreen ? Spacing.xs : Spacing.sm,
      minHeight: 44,
    },
    searchIcon: {
      marginRight: Spacing.xs,
    },
    searchInput: {
      flex: 1,
      ...Typography.body,
      color: theme.textPrimary,
      paddingVertical: Spacing.xs + 2,
    },
    searchClear: {
      padding: Spacing.xs,
      minWidth: 36,
      minHeight: 36,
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
      paddingHorizontal: Spacing.sm,
      paddingTop: Spacing.sm,
      marginBottom: Spacing.sm,
      borderRadius: BorderRadius.xl,
      backgroundColor: theme.backgroundElevated,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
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
      borderWidth: BorderWidth.normal,
      borderColor: theme.primary,
      minHeight: 44,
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
      minHeight: 44,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
      backgroundColor: theme.backgroundDefault,
    },
    exportHistoryButtonDisabled: { opacity: 0.5 },
    exportHistoryText: { fontSize: rf(11), fontWeight: '600', color: theme.textSecondary },
    toolbarRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginBottom: Spacing.sm },
    timeSegments: { flexBasis: 0, flexGrow: 4.4, flexShrink: 1, minWidth: 0, flexDirection: 'row', borderRadius: UI_REDESIGN_TOKENS.radius.control, backgroundColor: theme.backgroundDefault },
    timeSegment: { flex: 1, minHeight: 44, minWidth: 0, paddingHorizontal: 2, alignItems: 'center', justifyContent: 'center', borderRadius: UI_REDESIGN_TOKENS.radius.control },
    timeSegmentActive: { backgroundColor: theme.primary },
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
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
      minHeight: 40,
    },
    searchTypeBtnIcon: {
      marginRight: 2,
    },
    searchTypeBtnActive: {
      backgroundColor: theme.primary,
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
      backgroundColor: theme.backgroundElevated,
      borderRadius: BorderRadius.xl,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
      padding: isCompactScreen ? Spacing.sm : Spacing.md,
      marginBottom: Spacing.sm,
      shadowColor: theme.shadowColor,
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: theme.isDark ? 0.18 : 0.05,
      shadowRadius: 12,
      elevation: 2,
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
      borderLeftWidth: BorderWidth.normal,
      borderRightWidth: BorderWidth.normal,
      borderColor: theme.border,
      paddingHorizontal: isCompactScreen ? 6 : Spacing.xs,
    },
    materialsListStart: {
      paddingTop: isCompactScreen ? 6 : Spacing.xs,
    },
    materialsListEnd: {
      borderBottomLeftRadius: BorderRadius.xl,
      borderBottomRightRadius: BorderRadius.xl,
      borderBottomWidth: BorderWidth.normal,
      marginBottom: Spacing.xs,
      paddingBottom: isCompactScreen ? 6 : Spacing.xs,
    },
    noMaterials: {
      paddingVertical: Spacing.md,
      alignItems: 'center',
    },
    noMaterialsText: {
      fontSize: rf(12),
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
    materialIdentity: { flex: 1, minWidth: 0, fontSize: rf(11), color: theme.textPrimary },
    materialScanQuantity: { flexShrink: 0, fontSize: rf(12), fontWeight: '600', color: theme.textPrimary },
    materialGroup: {
      paddingHorizontal: Spacing.sm,
      backgroundColor: theme.backgroundElevated,
      borderLeftWidth: 1,
      borderRightWidth: 1,
      borderColor: theme.border,
    },
    materialGroupStart: {
      paddingTop: Spacing.sm,
      borderTopLeftRadius: BorderRadius.md,
      borderTopRightRadius: BorderRadius.md,
      borderTopWidth: 1,
    },
    materialGroupEnd: {
      paddingBottom: Spacing.sm,
      marginBottom: Spacing.sm,
      borderBottomLeftRadius: BorderRadius.md,
      borderBottomRightRadius: BorderRadius.md,
      borderBottomWidth: 1,
    },
    batchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
    batchCell: { flex: 1, minWidth: 0, fontSize: rf(12), fontWeight: '700', color: theme.textPrimary },
    batchQuantity: { flex: 0.8, textAlign: 'right', fontSize: rf(14), fontWeight: '700', color: theme.textPrimary },
    materialModel: {
      fontSize: rf(12),
      fontWeight: '700',
      color: theme.textPrimary,
      textAlign: 'left',
      marginBottom: 1,
    },
    materialFieldRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 2 },
    materialFieldLabel: { width: rf(56), fontSize: rf(11), fontWeight: '700', color: theme.textSecondary, textAlign: 'left' },
    materialFieldValue: { flex: 1, minWidth: 0, fontSize: rf(11), fontWeight: '700', color: theme.textSecondary, textAlign: 'left' },
    materialSummaryRow: { flexDirection: 'row', alignItems: 'baseline', marginBottom: 2 },
    materialDetails: {
      fontSize: rf(11),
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
      borderWidth: BorderWidth.normal,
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
      minHeight: 38,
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
    // 仓库选择器弹窗样式
    pickerOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: theme.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      padding: Spacing.md,
    },
    pickerBox: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.md,
      padding: Spacing.md,
      width: '100%',
      maxWidth: APP_MODAL_MAX_WIDTH,
      maxHeight: '80%',
    },
    pickerTitle: {
      fontSize: rf(15),
      fontWeight: '700',
      color: theme.textPrimary,
      marginBottom: Spacing.sm,
      textAlign: 'center',
    },
    pickerItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingVertical: Spacing.sm,
      paddingHorizontal: Spacing.sm,
      borderRadius: BorderRadius.sm,
    },
    pickerItemActive: {
      backgroundColor: withAlpha(theme.primary, 0.1),
    },
    pickerItemText: {
      fontSize: rf(14),
      color: theme.textPrimary,
    },
    pickerClose: {
      marginTop: Spacing.sm,
      paddingVertical: Spacing.sm,
      alignItems: 'center',
      borderTopWidth: BorderWidth.normal,
      borderTopColor: theme.border,
    },
    pickerCloseText: {
      fontSize: rf(14),
      color: theme.textMuted,
    },
  });
};
