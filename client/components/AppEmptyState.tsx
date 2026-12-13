
import {
  ActivityIndicator,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { AppIcon, getIconInk, type AppIconName } from '@/components/AppIcon';
import { BorderRadius, BorderWidth, Spacing, Typography } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import { withAlpha } from '@/utils/colors';
import { MotionContent } from '@/components/AppMotion';

interface AppEmptyStateProps {
  icon?: AppIconName;
  title: string;
  description?: string;
  loading?: boolean;
  compact?: boolean;
  style?: StyleProp<ViewStyle>;
}

export function AppEmptyState({
  icon = 'inbox',
  title,
  description,
  loading = false,
  compact = false,
  style,
}: AppEmptyStateProps) {
  const { theme } = useTheme();
  const iconSize = compact ? 23 : 27;
  const iconWrapSize = compact ? 50 : 60;

  const styles = StyleSheet.create({
    container: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: compact ? Spacing.lg : Spacing.xl,
      paddingVertical: compact ? Spacing.md : Spacing['2xl'],
    },
    iconWrap: {
      width: iconWrapSize,
      height: iconWrapSize,
      borderRadius: compact ? BorderRadius.md : BorderRadius.lg,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: compact ? Spacing.md : Spacing.lg,
      backgroundColor: withAlpha(theme.primary, theme.isDark ? 0.12 : 0.06),
      borderWidth: BorderWidth.thin,
      borderColor: withAlpha(theme.primary, compact ? 0.12 : 0.16),
    },
    title: {
      ...(compact ? Typography.bodyMedium : Typography.h4),
      color: theme.textPrimary,
      textAlign: 'center',
      marginBottom: description ? 6 : 0,
    },
    description: {
      ...(compact ? Typography.caption : Typography.body),
      color: theme.textSecondary,
      textAlign: 'center',
      lineHeight: compact ? 18 : 22,
      maxWidth: compact ? 260 : 320,
    },
  });

  return (
    <View style={[styles.container, style]}>
      <MotionContent contentKey={loading} direction="fade" style={styles.iconWrap}>
        {loading ? (
          <ActivityIndicator size="small" color={theme.primary} />
        ) : (
          <AppIcon name={icon} size={iconSize} color={theme.primary} ink={getIconInk(theme)} />
        )}
      </MotionContent>
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
    </View>
  );
}
