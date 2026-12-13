import { AppPressable as TouchableOpacity } from '@/components/AppPressable';

import { Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { Spacing, Typography } from '@/constants/theme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

interface AppModalHeaderProps {
  title: string;
  subtitle?: string;
  compact?: boolean;
  onClose?: () => void;
}

export function AppModalHeader({ title, subtitle, compact, onClose }: AppModalHeaderProps) {
  const { theme } = useTheme();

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
            style={{
              ...Typography.caption,
              color: theme.textSecondary,
              marginTop: 4,
              lineHeight: 18,
            }}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {onClose ? (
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
          onPress={onClose}
        >
          <AppIcon name="x" size={20} color={theme.textSecondary} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
}
