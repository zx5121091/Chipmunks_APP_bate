import { Platform, type ViewStyle } from 'react-native';
import { warehouseLight } from '@/resources/colors';
import { scaleControlSize } from '@/utils/responsive';
import {
  AppComponentTokens,
  BorderRadius,
  BorderWidth,
  Spacing,
  type Theme,
} from '@/constants/theme';
import { withAlpha } from '@/utils/colors';

export const UI_REDESIGN_TOKENS = {
  radius: {
    get card() { return BorderRadius.md; },
    get modal() { return scaleControlSize(16); },
    get control() { return BorderRadius.sm; },
    get pill() { return BorderRadius.full; },
  },
  border: {
    get width() { return BorderWidth.normal; },
    get thin() { return BorderWidth.thin; },
  },
  spacing: {
    get pageX() { return scaleControlSize(13); },
    get sectionGap() { return Spacing.sm; },
    get itemX() { return Spacing.md; },
    get itemY() { return Spacing.sm; },
  },
  size: AppComponentTokens.size,
  typography: AppComponentTokens.typography,
} as const;

export const getUiRedesignShadow = (theme: Theme) => ({
  shadowColor: theme.shadowColor,
  shadowOffset: { width: 0, height: 3 },
  shadowOpacity: theme.isDark ? 0.13 : 0.06,
  shadowRadius: 6,
  elevation: 2,
});

export const getUiSurface = (theme: Theme) => ({
  backgroundColor: theme.backgroundDefault,
  borderWidth: UI_REDESIGN_TOKENS.border.thin,
  borderColor: theme.border,
  borderRadius: UI_REDESIGN_TOKENS.radius.card,
  ...getUiRedesignShadow(theme),
});

export const getUiModalShadow = (theme: Theme) => ({
  shadowColor: theme.shadowColor,
  shadowOffset: { width: 0, height: 9 },
  shadowOpacity: theme.isDark ? 0.28 : 0.19,
  shadowRadius: 18,
  elevation: 10,
});

// A single background layer avoids adding children to touch targets or scroll hosts.
const gradient = (image: string): ViewStyle => Platform.OS === 'web'
  ? { backgroundImage: image } as ViewStyle
  : { experimental_backgroundImage: image };

export const getUiPageLight = (background: string) =>
  gradient(`linear-gradient(170deg, ${warehouseLight.pageTop}, ${background} 35%)`);

export const getUiPrimaryLight = (theme: Theme) => theme.isDark
  ? undefined
  : gradient(`linear-gradient(180deg, ${warehouseLight.actionTop}, ${theme.primary})`);

export type UiButtonVariant = 'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'text';

export function getUiActionColors(theme: Theme, variant: UiButtonVariant, disabled = false, custom?: string) {
  const textOnly = variant === 'text';
  if (disabled) {
    return {
      backgroundColor: textOnly ? 'transparent' : theme.backgroundInset,
      borderColor: 'transparent',
      color: theme.textMuted,
    };
  }
  const tint = custom || ({
    primary: theme.primary, secondary: theme.primary, text: theme.accent,
    success: theme.success, warning: theme.warning, danger: theme.error,
  })[variant];
  if (textOnly) return { backgroundColor: 'transparent', borderColor: 'transparent', color: tint };
  if (variant === 'secondary') {
    return {
      backgroundColor: theme.backgroundDefault,
      borderColor: custom || (theme.isDark ? theme.border : warehouseLight.controlBorder),
      color: tint,
    };
  }
  return { backgroundColor: tint, borderColor: tint, color: theme.buttonPrimaryText };
}

export const getUiRedesignIconBackground = (theme: Theme, color: string) =>
  withAlpha(color, theme.isDark ? 0.18 : 0.1);
