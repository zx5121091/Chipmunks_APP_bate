import { AppIcon } from '@/components/AppIcon';
import { StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { AppPressable } from '@/components/AppPressable';
import { Spacing, Typography } from '@/constants/theme';
import { getUiActionColors, getUiPrimaryLight, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

interface WarehouseChoiceProps {
  label: string;
  selected: boolean;
  disabled?: boolean;
  busy?: boolean;
  onPress: () => void;
  role?: 'button' | 'radio';
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** The owner decides availability, saves drafts and restores scanner focus. */
export function WarehouseChoice({
  label, selected, onPress, disabled = false, busy = false, role = 'button', accessibilityLabel, style, testID,
}: WarehouseChoiceProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  // 切账套和保存草稿期间只暂停交互，仍显示当前选中项。
  const { color, ...surface } = getUiActionColors(theme, selected ? 'primary' : 'secondary', disabled);
  const blocked = disabled || busy;
  return (
    <AppPressable
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={role === 'radio' ? { checked: selected, disabled: blocked } : { selected, disabled: blocked }}
      aria-checked={role === 'radio' ? selected : undefined}
      style={[styles.button, surface, selected && !disabled && getUiPrimaryLight(theme), style]}
      onPress={onPress}
      disabled={blocked}
      activeOpacity={0.86}
    >
      {selected && <AppIcon name="check" size={16} color={color} />}
      <Text style={[styles.label, { color }]}>{label}</Text>
    </AppPressable>
  );
}

const createStyles = () => StyleSheet.create({
  button: {
    flex: 1, minWidth: 0, minHeight: MIN_TOUCH_TARGET,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    borderRadius: UI_REDESIGN_TOKENS.radius.control, borderWidth: UI_REDESIGN_TOKENS.border.thin,
    paddingHorizontal: Spacing.xs, paddingVertical: Spacing.xs, gap: Spacing.xs,
  },
  label: {
    ...Typography.smallMedium, flexShrink: 1, minWidth: 0, textAlign: 'center',
    fontWeight: '600', includeFontPadding: false,
  },
});
