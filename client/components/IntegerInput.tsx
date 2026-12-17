import type { Ref } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { Spacing, type Theme } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { selectExistingTextOnFocus } from '@/utils/textInputSelection';

type IntegerInputProps = Pick<TextInputProps,
  'accessibilityLabel' | 'autoFocus' | 'editable' | 'onFocus' | 'onSubmitEditing' | 'placeholder' | 'returnKeyType' | 'selectTextOnFocus' | 'style' | 'testID'
> & {
  ref?: Ref<TextInput>;
  value: string;
  onChangeText: (value: string) => void;
  maxDigits?: number;
};

export function IntegerInput({ editable = true, maxDigits, onChangeText, style, ...props }: IntegerInputProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);

  return (
    <TextInput
      {...props}
      {...(props.selectTextOnFocus && selectExistingTextOnFocus(props.value, props.onFocus))}
      editable={editable}
      style={[styles.input, style]}
      placeholderTextColor={theme.textMuted}
      keyboardType="number-pad"
      showSoftInputOnFocus
      autoCapitalize="none"
      autoCorrect={false}
      underlineColorAndroid="transparent"
      onChangeText={(text) => {
        // Validate before applying any length limit so a mixed paste is rejected in full.
        if (!editable || /\D/.test(text)) return;
        onChangeText(text.slice(0, maxDigits));
      }}
    />
  );
}

const createStyles = (theme: Theme) => ({
  input: {
    minHeight: UI_REDESIGN_TOKENS.size.inputHeight,
    borderRadius: UI_REDESIGN_TOKENS.radius.card,
    borderWidth: UI_REDESIGN_TOKENS.border.width,
    borderColor: theme.border,
    backgroundColor: theme.backgroundDefault,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
    ...UI_REDESIGN_TOKENS.typography.input,
    color: theme.textPrimary,
  },
});
