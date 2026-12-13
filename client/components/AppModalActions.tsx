import { AppPressable as TouchableOpacity } from '@/components/AppPressable';

import { StyleProp, Text, View, ViewStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { BorderWidth, Spacing, Typography } from '@/constants/theme';
import { getUiActionColors, getUiPrimaryLight, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import { feedbackCancel, feedbackConfirm } from '@/utils/feedback';

interface AppModalActionsProps {
  primaryLabel: string;
  onPrimaryPress: () => void;
  secondaryLabel?: string;
  onSecondaryPress?: () => void;
  primaryDisabled?: boolean;
  secondaryDisabled?: boolean;
  primaryVariant?: 'primary' | 'danger';
  secondaryVariant?: 'secondary' | 'danger';
  containerStyle?: StyleProp<ViewStyle>;
}

export function AppModalActions({
  primaryLabel,
  onPrimaryPress,
  secondaryLabel,
  onSecondaryPress,
  primaryDisabled = false,
  secondaryDisabled = !onSecondaryPress,
  primaryVariant = 'primary',
  secondaryVariant = 'secondary',
  containerStyle,
}: AppModalActionsProps) {
  const { theme } = useTheme();
  const { color: secondaryColor, ...secondarySurface } = getUiActionColors(theme, secondaryVariant, secondaryDisabled);
  const { color: primaryColor, ...primarySurface } = getUiActionColors(theme, primaryVariant, primaryDisabled);
  const buttonStyle: ViewStyle = {
    flex: 1, minWidth: 0, minHeight: MIN_TOUCH_TARGET,
    borderRadius: UI_REDESIGN_TOKENS.radius.control, borderWidth: BorderWidth.thin,
    alignItems: 'center', justifyContent: 'center',
    paddingHorizontal: Spacing.sm, paddingVertical: Spacing.xs,
  };

  return (
    <View
      style={[
        {
          width: '100%',
          alignSelf: 'stretch',
          flexDirection: 'row',
          gap: Spacing.sm,
          marginTop: Spacing.lg,
        },
        containerStyle,
      ]}
    >
      {secondaryLabel ? (
        <TouchableOpacity
          style={[buttonStyle, secondarySurface]}
          activeOpacity={0.86}
          accessibilityRole="button"
          accessibilityState={{ disabled: secondaryDisabled }}
          disabled={secondaryDisabled}
          onPress={() => {
            if (secondaryLabel === '取消') void feedbackCancel();
            onSecondaryPress?.();
          }}
        >
          <Text style={{ ...Typography.bodyMedium, color: secondaryColor, textAlign: 'center' }}>
            {secondaryLabel}
          </Text>
        </TouchableOpacity>
      ) : null}

      <TouchableOpacity
        style={[buttonStyle, primarySurface, primaryVariant === 'primary' && !primaryDisabled && getUiPrimaryLight(theme)]}
        activeOpacity={0.86}
        accessibilityRole="button"
        accessibilityState={{ disabled: primaryDisabled }}
        disabled={primaryDisabled}
        onPress={() => {
          if (primaryLabel === '确认' || primaryLabel === '确定') void feedbackConfirm();
          onPrimaryPress();
        }}
      >
        <Text style={{ ...Typography.dialogAction, color: primaryColor, textAlign: 'center' }}>
          {primaryLabel}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
