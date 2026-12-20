import { StyleSheet } from 'react-native';
import { BorderRadius, BorderWidth, Spacing, type Theme, Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { withAlpha } from '@/utils/colors';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    header: { marginVertical: Spacing.xs },
    list: { flex: 1, minHeight: 0 },
    listContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: Spacing.xs,
    },
    documentGap: {
      marginTop: Spacing.sm,
    },
    emptyListContent: {
      flexGrow: 1,
      justifyContent: 'center',
    },
    documentCard: {
      padding: Spacing.sm,
      borderRadius: UI_REDESIGN_TOKENS.radius.card,
      borderWidth: BorderWidth.thin,
      borderColor: theme.border,
      backgroundColor: theme.backgroundDefault,
      overflow: 'visible',
    },
    documentCardContinued: {
      paddingBottom: 0,
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    documentContinuation: {
      paddingHorizontal: Spacing.sm,
      borderLeftWidth: BorderWidth.thin,
      borderRightWidth: BorderWidth.thin,
      borderColor: theme.border,
      backgroundColor: theme.backgroundDefault,
    },
    documentContinuationEnd: {
      paddingBottom: Spacing.sm,
      borderBottomWidth: BorderWidth.thin,
      borderBottomLeftRadius: UI_REDESIGN_TOKENS.radius.card,
      borderBottomRightRadius: UI_REDESIGN_TOKENS.radius.card,
    },
    documentHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    documentIcon: {
      width: 34,
      height: 34,
      borderRadius: UI_REDESIGN_TOKENS.radius.card,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: withAlpha(theme.primary, theme.isDark ? 0.18 : 0.1),
      borderWidth: BorderWidth.thin,
      borderColor: withAlpha(theme.primary, theme.isDark ? 0.28 : 0.14),
    },
    disclosureIcon: {
      width: 20,
      height: 20,
      alignItems: 'center',
      justifyContent: 'center',
    },
    documentTitleRow: {
      flex: 1,
      minWidth: 0,
      minHeight: 28,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    documentNo: {
      ...Typography.smallMedium,
      flex: 1,
      minWidth: 0,
      fontWeight: '800',
      color: theme.textPrimary,
    },
    syncInlineButton: {
      minHeight: 26,
      minWidth: 70,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingHorizontal: Spacing.xs,
      borderRadius: BorderRadius.full,
      borderWidth: BorderWidth.thin,
    },
    syncInlineButtonDisabled: {
      opacity: 0.72,
    },
    syncInlineText: {
      ...Typography.formHint,
      fontWeight: '800',
    },
    documentMeta: {
      ...Typography.caption,
      color: theme.textSecondary,
      marginTop: 2,
    },
    statsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: Spacing.sm,
      paddingVertical: 6,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      backgroundColor: theme.backgroundTertiary,
    },
    statItem: {
      flex: 1,
      minWidth: 0,
      textAlign: 'center',
      textAlignVertical: 'center',
      minHeight: 36,
    },
    statValue: {
      ...Typography.bodyMedium,
      fontWeight: '800',
      color: theme.textPrimary,
    },
    statLabel: {
      ...Typography.formHint,
      lineHeight: Typography.formHint.lineHeight + 1,
      color: theme.textSecondary,
    },
    statDivider: {
      width: BorderWidth.thin,
      height: 24,
      backgroundColor: theme.border,
    },
    detailWrap: {
      marginTop: Spacing.sm,
      gap: Spacing.xs,
      paddingTop: Spacing.xs,
      borderTopWidth: BorderWidth.thin,
      borderTopColor: theme.borderLight,
    },
    detailHintRow: {
      minHeight: 22,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 2,
    },
    detailHint: {
      ...Typography.caption,
      color: theme.textMuted,
    },
    detailGroupCard: {
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: BorderWidth.thin,
      borderColor: theme.borderLight,
    },
    detailGroupOffset: {
      paddingTop: Spacing.xs,
    },
    detailGroupCardContinued: {
      borderBottomWidth: 0,
      borderBottomLeftRadius: 0,
      borderBottomRightRadius: 0,
    },
    detailGroupRow: {
      minHeight: 58,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.sm,
    },
    detailGroupContent: {
      flex: 1,
      minWidth: 0,
    },
    detailGroupTitle: {
      ...Typography.captionMedium,
      fontWeight: '700',
      color: theme.textPrimary,
    },
    detailGroupModelSpacing: {
      marginTop: 2,
    },
    detailGroupMeta: {
      ...Typography.formHint,
      color: theme.textSecondary,
      marginTop: 2,
    },
    detailGroupRight: {
      minWidth: 58,
      alignItems: 'flex-end',
    },
    detailGroupQuantityRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 3,
    },
    detailGroupCount: {
      ...Typography.formHint,
      fontWeight: '800',
      color: theme.textMuted,
      marginTop: 2,
    },
    detailGroupQty: {
      ...Typography.captionMedium,
      fontWeight: '900',
      color: theme.primary,
    },
    detailGroupDetails: {
      paddingHorizontal: Spacing.xs,
      paddingBottom: Spacing.xs,
      borderLeftWidth: BorderWidth.thin,
      borderRightWidth: BorderWidth.thin,
      borderColor: theme.borderLight,
      backgroundColor: theme.backgroundTertiary,
    },
    detailGroupDetailsStart: {
      borderTopWidth: BorderWidth.thin,
    },
    detailGroupDetailsEnd: {
      borderBottomWidth: BorderWidth.thin,
      borderBottomLeftRadius: UI_REDESIGN_TOKENS.radius.control,
      borderBottomRightRadius: UI_REDESIGN_TOKENS.radius.control,
    },
    detailRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      padding: Spacing.sm,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: BorderWidth.thin,
      borderColor: theme.borderLight,
    },
    detailIndex: {
      width: 26,
      height: 26,
      borderRadius: BorderRadius.full,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: withAlpha(theme.primary, theme.isDark ? 0.18 : 0.08),
    },
    detailIndexText: {
      ...Typography.tiny,
      fontWeight: '800',
      color: theme.primary,
    },
    detailContent: {
      flex: 1,
      minWidth: 0,
    },
    detailTitle: {
      ...Typography.captionMedium,
      color: theme.textPrimary,
      fontWeight: '700',
    },
    detailMeta: {
      ...Typography.formHint,
      color: theme.textSecondary,
      marginTop: 1,
    },
    detailQtyBox: {
      minWidth: 54,
      alignItems: 'flex-end',
    },
    detailQuantityRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 3,
    },
    detailQty: {
      ...Typography.captionMedium,
      fontWeight: '900',
      color: theme.primary,
    },
    detailQtyUnit: {
      ...Typography.captionMedium,
      fontWeight: '900',
      color: theme.primary,
    },
  });
