import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { UiToolbarButton } from '@/components/UiRedesign';
import { Spacing, Typography } from '@/constants/theme';
import { getUiSurface } from '@/constants/uiRedesign';
import { useTheme } from '@/hooks/useTheme';

export function UpdatePanel({ title, children }: { title: string; children: ReactNode }) {
  const { theme } = useTheme();
  return (
    <View style={{ ...getUiSurface(theme), padding: Spacing.md }}>
      <Text style={{ ...Typography.title, color: theme.textPrimary }}>{title}</Text>
      {children}
    </View>
  );
}

export function UpdateAction({ label, onPress, disabled }: {
  label: string;
  onPress: () => void;
  disabled: boolean;
}) {
  return <UiToolbarButton size="standalone" label={label} onPress={onPress} disabled={disabled} primary
    containerStyle={{ marginTop: Spacing.md }} />;
}
