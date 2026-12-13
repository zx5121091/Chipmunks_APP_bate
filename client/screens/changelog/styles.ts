import { StyleSheet } from 'react-native';
import { withAlpha } from '@/utils/colors';
import { Spacing, BorderRadius, Theme, BorderWidth } from '@/constants/theme';
import { rf } from '@/utils/responsive';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingBottom: Spacing['5xl'],
    },
    header: {
      marginHorizontal: -UI_REDESIGN_TOKENS.spacing.pageX,
      marginBottom: Spacing.sm,
    },
    versionBlock: {
      marginBottom: Spacing.xl,
      paddingBottom: Spacing.md,
      borderBottomWidth: BorderWidth.thin,
      borderBottomColor: theme.borderLight,
    },
    versionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: Spacing.md,
    },
    versionText: {
      fontSize: rf(15),
      fontWeight: '700',
      color: theme.primary,
    },
    dateText: {
      fontSize: rf(12),
      color: theme.textMuted,
      marginLeft: Spacing.sm,
    },
    changeItem: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginBottom: Spacing.sm,
    },
    changeTag: {
      paddingHorizontal: Spacing.xs,
      paddingVertical: 1,
      borderRadius: BorderRadius.sm,
      marginRight: Spacing.sm,
      minWidth: 36,
      alignItems: 'center',
    },
    tagFeat: {
      backgroundColor: withAlpha(theme.success, 0.08),
    },
    tagFix: {
      backgroundColor: withAlpha(theme.error, 0.08),
    },
    tagImprove: {
      backgroundColor: withAlpha(theme.primary, 0.08),
    },
    tagTextFeat: {
      fontSize: rf(10),
      fontWeight: '600',
      color: theme.success,
    },
    tagTextFix: {
      fontSize: rf(10),
      fontWeight: '600',
      color: theme.error,
    },
    tagTextImprove: {
      fontSize: rf(10),
      fontWeight: '600',
      color: theme.primary,
    },
    changeText: {
      flex: 1,
      fontSize: rf(13),
      lineHeight: 20,
      color: theme.textSecondary,
    },
  });
};
