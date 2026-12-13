import { memo } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { iconGlyphs, type AppIconName, type IconGlyph } from '@/constants/iconGlyphs';
import type { Theme } from '@/constants/theme';

export type { AppIconName } from '@/constants/iconGlyphs';
export const getIconInk = (theme: Theme) => theme.isDark ? theme.textPrimary : '#163451';

interface AppIconProps {
  name: AppIconName;
  size: number;
  color: string;
  /** 浅底业务入口用深色轮廓。按钮和小尺寸控件沿用文字前景色。 */
  ink?: string;
  strokeWidth?: number;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

export const AppIcon = memo(function AppIcon({
  name, size, color, ink, strokeWidth, style, accessibilityLabel,
}: AppIconProps) {
  const glyph: IconGlyph = iconGlyphs[name];
  const outline = size >= 18 && ink && glyph.accent ? ink : color;
  const accentPath = outline !== color ? glyph.accent : undefined;
  // 高频列表的小图标合为一条路径，避免增加原生绘制节点。
  const path = !accentPath && glyph.accent ? glyph.outline + ' ' + glyph.accent : glyph.outline;
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" style={style}
      fill="none" stroke={outline} strokeLinecap="round" strokeLinejoin="round"
      strokeWidth={strokeWidth ?? (size <= 16 ? 2 : size < 24 ? 1.8 : 1.5)}
      pointerEvents="none" accessible={!!accessibilityLabel} accessibilityLabel={accessibilityLabel}>
      {ink && size >= 18 && glyph.fill ? (
        <Path d={glyph.fill} fill={color} fillOpacity={0.16} stroke="none" />
      ) : null}
      <Path d={path} />
      {accentPath ? <Path d={accentPath} stroke={color} /> : null}
    </Svg>
  );
});
