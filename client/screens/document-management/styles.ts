import { StyleSheet } from 'react-native';
import { BorderWidth, Spacing, Theme, Typography } from '@/constants/theme';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

export const createStyles = (theme: Theme) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingTop: 10,
      paddingBottom: Spacing.xl,
      gap: Spacing.md,
    },
    cardList: {
      gap: Spacing.sm,
    },
    card: {
      minHeight: 96,
      flexDirection: 'row',
      alignItems: 'center',
      gap: UI_REDESIGN_TOKENS.spacing.pageX,
      padding: UI_REDESIGN_TOKENS.spacing.pageX,
      ...getUiSurface(theme),
    },
    cardMuted: {
      opacity: 0.94,
    },
    iconBox: {
      width: 40,
      height: 40,
      borderRadius: UI_REDESIGN_TOKENS.radius.card,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: BorderWidth.thin,
    },
    iconBoxMuted: {
      backgroundColor: theme.backgroundTertiary,
      borderColor: theme.border,
    },
    cardTextBlock: {
      flex: 1,
      minWidth: 0,
    },
    cardTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: Spacing.xs,
    },
    cardTitle: {
      ...Typography.bodyMedium,
      fontWeight: '800',
      color: theme.textPrimary,
    },
    cardDescription: {
      marginTop: 6,
      ...Typography.caption,
      color: theme.textSecondary,
      lineHeight: 18,
    },
  });
