import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { Text, View } from 'react-native';
import { AppIcon, type AppIconName } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { BorderWidth, Spacing, Typography } from '@/constants/theme';
import { getUiActionColors, getUiPrimaryLight, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import { MotionSelection } from '@/components/AppMotion';

interface AppSegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: AppIconName;
}

interface AppSegmentedOptionsProps<T extends string> {
  options: AppSegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

export function AppSegmentedOptions<T extends string>({
  options,
  value,
  onChange,
}: AppSegmentedOptionsProps<T>) {
  const { theme } = useTheme();

  return (
    <View
      style={{
        flexDirection: 'row',
        gap: Spacing.xs,
      }}
    >
      {options.map((option) => {
        const active = option.value === value;
        const { color, ...surface } = getUiActionColors(theme, active ? 'primary' : 'secondary');

        return (
          <TouchableOpacity
            key={option.value}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: MIN_TOUCH_TARGET,
              paddingHorizontal: Spacing.xs,
              paddingVertical: Spacing.sm - 1,
              borderRadius: UI_REDESIGN_TOKENS.radius.control,
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'row',
              gap: 6,
              borderWidth: BorderWidth.thin,
              ...surface,
            }}
            activeOpacity={0.86}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(option.value)}
          >
            <MotionSelection selected={active} style={[
              { borderRadius: UI_REDESIGN_TOKENS.radius.control, borderWidth: BorderWidth.thin, borderColor: theme.primary },
              getUiPrimaryLight(theme),
            ]} />
            {option.icon ? (
              <AppIcon
                name={option.icon}
                size={15}
                color={color}
              />
            ) : null}
            <Text
              style={{
                ...Typography.captionMedium,
                fontWeight: active ? '700' : '600',
                color, flexShrink: 1, textAlign: 'center',
              }}
            >
              {option.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}
