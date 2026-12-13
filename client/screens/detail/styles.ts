import { Platform, StyleSheet } from 'react-native';
import { Spacing, Typography, Theme } from '@/constants/theme';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { rf } from '@/utils/responsive';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingBottom: 96,
    },
    header: {
      marginHorizontal: -5,
      paddingHorizontal: 0,
      marginBottom: Spacing.sm,
    },
    card: {
      ...getUiSurface(theme),
      padding: Spacing.md,
      marginBottom: Spacing.sm,
    },
    cardTitle: {
      ...Typography.bodyMedium,
      fontWeight: '700',
      color: theme.textPrimary,
      marginBottom: Spacing.xs,
    },
    fieldRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    fieldColumn: {
      paddingVertical: Spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    fieldRowLast: {
      borderBottomWidth: 0,
    },
    fieldLabel: {
      fontSize: rf(13),
      color: theme.textSecondary,
      marginBottom: Spacing.xs,
    },
    fieldValue: {
      fontSize: rf(14),
      fontWeight: '600',
      color: theme.textPrimary,
      flex: 1,
      textAlign: 'right',
    },
    fieldValueLong: {
      fontSize: rf(13),
      fontWeight: '600',
      color: theme.textPrimary,
      lineHeight: 20,
    },
    modelValue: {
      fontSize: rf(19),
      fontWeight: '800',
      color: theme.textPrimary,
    },
    rawContentCard: {
      marginTop: Spacing.md,
    },
    rawContentText: {
      fontSize: rf(11),
      color: theme.textMuted,
      fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
      lineHeight: 16,
    },
    noDataText: {
      fontSize: rf(13),
      color: theme.textMuted,
      textAlign: 'center',
      paddingVertical: Spacing.md,
    },
    actionsContainer: {
      marginTop: Spacing.sm,
      gap: Spacing.sm,
    },
    loadingContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    loadingText: {
      fontSize: rf(14),
      color: theme.textSecondary,
    },
    errorContainer: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      padding: Spacing.md,
    },
    errorText: {
      fontSize: rf(14),
      color: theme.error,
      textAlign: 'center',
      marginBottom: Spacing.md,
    },
    backButton: { width: 128 },
    // Modal样式
    modalOverlay: {
      flex: 1,
      backgroundColor: theme.overlay,
      justifyContent: 'center',
      alignItems: 'center',
      padding: Spacing.md,
    },
    modalActions: {
      marginTop: 0,
    },
  });
};
