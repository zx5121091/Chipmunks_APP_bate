import { StyleSheet } from 'react-native';
import { BorderRadius, BorderWidth, Spacing, Theme } from '@/constants/theme';
import { withAlpha } from '@/utils/colors';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET, rf, rs, scaleControlSize } from '@/utils/responsive';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    editorScreen: {
      flex: 1,
    },
    editorScroll: {
      flex: 1,
      minHeight: 0,
    },
    listContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: Spacing.sm,
    },
    emptyListContent: {
      flexGrow: 1,
    },
    configCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      padding: Spacing.sm,
      marginBottom: Spacing.sm,
      ...getUiSurface(theme),
    },
    configIcon: {
      width: scaleControlSize(30),
      height: scaleControlSize(30),
      borderRadius: BorderRadius.md,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: withAlpha(theme.primary, 0.09),
    },
    configSubtitle: {
      flex: 1,
      minWidth: 0,
      fontSize: rf(12),
      lineHeight: rf(18),
      color: theme.textMuted,
    },
    sampleInputCard: {
      padding: Spacing.md,
      borderRadius: BorderRadius.lg,
      backgroundColor: theme.backgroundTertiary,
      borderWidth: BorderWidth.normal,
      borderColor: theme.border,
    },
    summaryGrid: {
      flexDirection: 'row',
      flexWrap: 'nowrap',
      gap: Spacing.xs,
      marginTop: Spacing.md,
    },
    summaryPill: {
      flex: 1,
      minHeight: rs(54),
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 2,
      borderRadius: BorderRadius.lg,
      backgroundColor: withAlpha(theme.primary, 0.08),
      borderWidth: BorderWidth.normal,
      borderColor: withAlpha(theme.primary, 0.18),
    },
    summaryValue: {
      fontSize: rf(14),
      fontWeight: '800',
      color: theme.textPrimary,
      marginBottom: 3,
    },
    summaryLabel: {
      fontSize: rf(10),
      fontWeight: '700',
      color: theme.textMuted,
    },
    errorHint: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginTop: Spacing.md,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderRadius: BorderRadius.lg,
      backgroundColor: withAlpha(theme.error, 0.1),
      borderWidth: BorderWidth.normal,
      borderColor: withAlpha(theme.error, 0.22),
    },
    errorHintText: {
      flex: 1,
      fontSize: rf(12),
      lineHeight: rf(18),
      fontWeight: '600',
      color: theme.error,
    },
    cardActions: {
      marginTop: Spacing.md,
    },
    sectionHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      columnGap: Spacing.sm,
      marginBottom: Spacing.xs,
    },
    sectionTitle: {
      fontSize: rf(16),
      fontWeight: '800',
      color: theme.textPrimary,
      letterSpacing: 0,
    },
    sectionDesc: {
      flexShrink: 1,
      fontSize: rf(12),
      color: theme.textMuted,
    },
    warehouseCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      minHeight: MIN_TOUCH_TARGET,
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.xs,
      ...getUiSurface(theme),
    },
    warehouseCardConfigured: {
      borderColor: withAlpha(theme.success, 0.28),
      // Android 的 elevation 会透过半透明卡片底色，绑定状态只用描边和绿色链条区分。
      backgroundColor: theme.backgroundDefault,
    },
    warehouseIcon: {
      width: scaleControlSize(28),
      height: scaleControlSize(28),
      borderRadius: BorderRadius.full,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.backgroundTertiary,
    },
    warehouseIconConfigured: {
      backgroundColor: theme.success,
    },
    warehouseTextWrap: {
      flex: 1,
      minWidth: 0,
    },
    warehouseTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      marginBottom: 1,
    },
    warehouseName: {
      flexShrink: 1,
      fontSize: rf(15),
      fontWeight: '800',
      color: theme.textPrimary,
    },
    warehouseDesc: {
      fontSize: rf(12),
      color: theme.textMuted,
    },
    defaultBadge: {
      paddingHorizontal: Spacing.xs,
      paddingVertical: scaleControlSize(2),
      borderRadius: BorderRadius.full,
      backgroundColor: withAlpha(theme.primary, 0.12),
    },
    defaultBadgeText: {
      fontSize: rf(10),
      fontWeight: '800',
      color: theme.primary,
    },
    itemGap: {
      height: Spacing.xs,
    },
    emptyContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: Spacing['4xl'],
    },
    editorContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: Spacing.sm,
      gap: Spacing.sm,
    },
    editorInfoCard: {
      padding: Spacing.md,
      ...getUiSurface(theme),
    },
    editorInfoTopRow: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    editorBadge: {
      width: rs(42),
      height: rs(42),
      borderRadius: BorderRadius.full,
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: Spacing.sm,
      backgroundColor: withAlpha(theme.primary, 0.12),
    },
    editorTitleWrap: {
      flex: 1,
    },
    editorTitle: {
      fontSize: rf(17),
      fontWeight: '800',
      color: theme.textPrimary,
      marginBottom: 3,
    },
    editorSubtitle: {
      fontSize: rf(12),
      lineHeight: rf(18),
      color: theme.textMuted,
    },
    editorInputCard: {
      padding: Spacing.md,
      ...getUiSurface(theme),
    },
    editorInputLabel: {
      fontSize: rf(14),
      fontWeight: '800',
      color: theme.textPrimary,
      marginBottom: Spacing.sm,
    },
    editorInputWrap: { minHeight: UI_REDESIGN_TOKENS.size.inputHeight },
    editorHint: {
      marginTop: Spacing.sm,
      fontSize: rf(12),
      lineHeight: rf(18),
      color: theme.textMuted,
    },
    editorActions: {
      marginTop: Spacing.sm,
    },
  });
