import { Platform, type TextInput, type TextInputProps } from 'react-native';

/** Select the old value once, without leaving a selection pending for the next layout. */
export function selectExistingTextOnFocus(
  value: string, onFocus?: TextInputProps['onFocus'],
): Pick<TextInputProps, 'selectTextOnFocus' | 'onFocus'> {
  if (Platform.OS !== 'android') return { selectTextOnFocus: true, onFocus };
  return {
    // ReactEditText also calls selectAll() on its first focused layout, which
    // can happen AFTER typing. setSelection uses the current native event count.
    selectTextOnFocus: false,
    onFocus(event) {
      if (value.length) {
        const input = event.currentTarget as TextInput;
        if (input?.isFocused?.()) input.setSelection(0, value.length);
      }
      onFocus?.(event);
    },
  };
}
