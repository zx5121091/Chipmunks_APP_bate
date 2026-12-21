import { Text, View, useWindowDimensions, type TextStyle } from 'react-native';
import { Spacing } from '@/constants/theme';

type Props = {
  message?: string | null;
  style: TextStyle;
};

/** Keep the input and actions still. Unexpected longer errors can grow and scroll normally. */
export function AppModalError({ message, style }: Props) {
  const { fontScale } = useWindowDimensions();
  const minHeight = Math.ceil((style.lineHeight ?? 18) * fontScale) * 2;
  return <View testID="app-modal-error-space" style={{ minHeight, marginTop: Spacing.xs }}>
    {message ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={style}>{message}</Text> : null}
  </View>;
}
