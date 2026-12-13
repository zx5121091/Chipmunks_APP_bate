import { useState, type ReactNode, type Ref } from 'react';
import { Platform, StyleSheet, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { Spacing, type Theme } from '@/constants/theme';
import { getUiRedesignIconBackground, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';

interface UiInputProps extends TextInputProps {
  ref?: Ref<TextInput>;
  leftElement?: ReactNode;
  rightElement?: ReactNode;
  active?: boolean;
  invalid?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
}

/** 普通文本和搜索框共用外框。输入焦点、提交事件及原生 ref 仍属于 TextInput。 */
export function UiInput({
  leftElement, rightElement, active, invalid, containerStyle, style,
  onFocus, onBlur, placeholderTextColor, ...props
}: UiInputProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const [focused, setFocused] = useState(false);
  const disabled = props.editable === false || props.readOnly;
  const withActions = !!(leftElement || rightElement);
  return (
    <View style={[
      styles.shell, withActions && styles.withActions, containerStyle,
      active && { borderColor: theme.primary, backgroundColor: getUiRedesignIconBackground(theme, theme.primary) },
      focused && !disabled && styles.focused, invalid && styles.invalid, disabled && styles.disabled,
    ]}>
      {leftElement}
      <TextInput
        underlineColorAndroid="transparent"
        {...props}
        style={[
          styles.input, !withActions && styles.plain,
          props.multiline && styles.multiline, style, disabled && styles.disabledText,
        ]}
        placeholderTextColor={placeholderTextColor ?? theme.textMuted}
        onFocus={event => { setFocused(true); onFocus?.(event); }}
        onBlur={event => { setFocused(false); onBlur?.(event); }}
      />
      {rightElement}
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  shell: {
    minHeight: UI_REDESIGN_TOKENS.size.inputHeightSmall,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.card,
    borderWidth: UI_REDESIGN_TOKENS.border.width,
    borderColor: theme.border,
    backgroundColor: theme.backgroundDefault,
  },
  withActions: { paddingHorizontal: Spacing.sm, minHeight: UI_REDESIGN_TOKENS.size.inputHeight },
  focused: {
    borderColor: theme.accent,
    ...(Platform.OS === 'web' ? { outlineWidth: 2, outlineOffset: -2, outlineColor: theme.accent, outlineStyle: 'solid' as const } : {}),
  },
  invalid: { borderColor: theme.error, ...(Platform.OS === 'web' ? { outlineColor: theme.error } : {}) },
  disabled: { borderColor: theme.border, backgroundColor: theme.backgroundInset },
  disabledText: { color: theme.textSecondary },
  input: {
    flex: 1,
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 0,
    ...UI_REDESIGN_TOKENS.typography.input,
    color: theme.textPrimary,
    ...(Platform.OS === 'web' ? { outlineWidth: 0 } : {}),
  },
  plain: { paddingHorizontal: Spacing.sm },
  multiline: { paddingVertical: Spacing.sm, textAlignVertical: 'top' },
});
