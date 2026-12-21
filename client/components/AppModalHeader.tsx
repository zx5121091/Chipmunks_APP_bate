import { AppPressable as TouchableOpacity } from '@/components/AppPressable';

import { Text, View, useWindowDimensions } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { Spacing, Typography } from '@/constants/theme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

interface AppModalHeaderProps {
  title: string;
  subtitle?: string;
  subtitleLines?: number;
  compact?: boolean;
  onClose?: () => void;
  closeDisabled?: boolean;
}

export function AppModalHeader({ title, subtitle, subtitleLines, compact, onClose, closeDisabled }: AppModalHeaderProps) {
  const { theme } = useTheme();
  const { fontScale } = useWindowDimensions();
  const subtitleLineHeight = 18;

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: compact ? 'center' : 'flex-start',
        justifyContent: 'space-between',
        gap: Spacing.sm,
        marginBottom: compact ? 0 : Spacing.xs,
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={{ ...Typography.title, color: theme.textPrimary }}>{title}</Text>
        {subtitle ? (
          <Text
            numberOfLines={subtitleLines}
            accessibilityLabel={subtitleLines ? subtitle : undefined}
            style={{
              ...Typography.caption,
              color: theme.textSecondary,
              marginTop: 4,
              lineHeight: subtitleLineHeight,
              ...(subtitleLines ? { height: Math.ceil(subtitleLineHeight * fontScale) * subtitleLines, includeFontPadding: false } : null),
            }}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {/* Keep the same touch target when a busy flow temporarily blocks closing. */}
      {onClose || closeDisabled ? (
        <TouchableOpacity
          style={{
            width: MIN_TOUCH_TARGET,
            height: MIN_TOUCH_TARGET,
            alignItems: 'center',
            justifyContent: 'center',
          }}
          activeOpacity={0.86}
          accessibilityLabel="关闭"
          accessibilityRole="button"
          accessibilityState={{ disabled: !!closeDisabled }}
          disabled={closeDisabled}
          onPress={closeDisabled ? undefined : onClose}
        >
          <AppIcon name="x" size={20} color={closeDisabled ? theme.textMuted : theme.textSecondary} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
