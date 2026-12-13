import { View } from 'react-native';
import { AnimatedButton } from '@/components/AnimatedButton';
import { AppIcon } from '@/components/AppIcon';
import type { Theme } from '@/constants/theme';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { MIN_TOUCH_TARGET, scaleControlSize } from '@/utils/responsive';

interface UiReorderButtonsProps {
  label: string;
  index: number;
  count: number;
  disabled?: boolean;
  onMove: (direction: -1 | 1) => void;
}

// 仓库档案的其他操作沿用同一圆底。图标随屏幕缩放，触控区保持 48 dp。
export const createRowActionStyles = (theme: Theme) => {
  const size = scaleControlSize(32);
  return {
    actionButtonWrap: { width: MIN_TOUCH_TARGET },
    actionButton: { minHeight: MIN_TOUCH_TARGET, justifyContent: 'center', alignItems: 'center' },
    actionIcon: {
      width: size,
      height: size,
      borderRadius: size / 2,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
    },
  } as const;
};

export function UiReorderButtons({ label, index, count, disabled, onMove }: UiReorderButtonsProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createRowActionStyles);
  const button = (direction: -1 | 1) => {
    const up = direction === -1;
    const blocked = disabled || index < 0 || index >= count || (up ? index === 0 : index === count - 1);
    return (
      <AnimatedButton
        accessibilityLabel={`${up ? '上移' : '下移'}${label}`}
        containerStyle={styles.actionButtonWrap}
        style={styles.actionButton}
        activeScale={0.92}
        disabled={blocked}
        onPress={() => { if (!blocked) return onMove(direction); }}
      >
        <View style={[styles.actionIcon, blocked && { opacity: 0.4 }]}>
          <AppIcon name={up ? 'arrow-up' : 'arrow-down'} size={18} color={blocked ? theme.textMuted : theme.textSecondary} />
        </View>
      </AnimatedButton>
    );
  };
  return <>{button(-1)}{button(1)}</>;
}
