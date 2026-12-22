import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionChevron } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import React from 'react';
import { ActivityIndicator, Platform, Pressable, type ScaledSize, StyleProp, StyleSheet, Text, TextStyle, View, ViewStyle } from 'react-native';
import { AppIcon, getIconInk, type AppIconName } from '@/components/AppIcon';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AnimatedButton } from '@/components/AnimatedButton';
import { UiSwitchVisual } from '@/components/UiSwitch';
import { useTheme } from '@/hooks/useTheme';
import { BorderWidth, Spacing, Typography, type Theme } from '@/constants/theme';
import {
  getUiActionColors,
  getUiPrimaryLight,
  getUiRedesignIconBackground,
  getUiSurface,
  type UiButtonVariant,
  UI_REDESIGN_TOKENS,
} from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET, rf } from '@/utils/responsive';

type IconName = AppIconName;
type UiButtonSize = 'default' | 'compact' | 'standalone';

interface UiListSectionProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface UiSafeBottomBarProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface UiListItemProps {
  title: string;
  subtitle?: string;
  showFullSubtitle?: boolean;
  icon: IconName;
  color: string;
  onPress?: () => void;
  disabled?: boolean;
  loading?: boolean;
  rightText?: string;
  metaText?: string;
  expanded?: boolean;
  compact?: boolean;
  danger?: boolean;
  switchValue?: boolean;
  onSwitchChange?: (value: boolean) => void;
}

interface UiToolbarButtonProps {
  accessibilityLabel?: string;
  label: string;
  icon?: IconName;
  color?: string;
  variant?: UiButtonVariant;
  size?: UiButtonSize;
  compact?: boolean;
  /** For a short action beside text. Compact changes spacing, fitContent also sizes both button layers. */
  fitContent?: boolean;
  primary?: boolean;
  danger?: boolean;
  loading?: boolean;
  disabled?: boolean;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
}

interface UiTagProps {
  label: string;
  color: string;
  icon?: IconName;
  tone?: 'solid' | 'soft';
  style?: StyleProp<ViewStyle>;
}

interface UiWorkflowSummaryItem {
  key: string;
  label: string;
  value: string;
  icon?: IconName;
  color: string;
  onPress?: () => void;
}

interface UiWorkflowSummaryProps {
  items: UiWorkflowSummaryItem[];
  style?: StyleProp<ViewStyle>;
}

interface UiTabHeaderProps {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}

interface UiPageHeaderProps extends UiTabHeaderProps {
  onBack: () => void;
  backLabel?: string;
  backIcon?: IconName;
  rightIcon?: IconName;
  rightLabel?: string;
  rightDisabled?: boolean;
  rightLoading?: boolean;
  onRightPress?: () => void;
}

export function UiListSection({ children, style }: UiListSectionProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, getMenuStyles);

  return <View style={[styles.section, style]}>{children}</View>;
}

export function UiSafeBottomBar({ children, style }: UiSafeBottomBarProps) {
  const insets = useSafeAreaInsets();
  const bottomInset =
    Platform.OS === 'web'
      ? 0
      : Math.max(insets.bottom, Platform.OS === 'android' ? Spacing.xl : 0);

  return (
    <View style={[style, { paddingBottom: Spacing.sm + bottomInset }]}>
      {children}
    </View>
  );
}

export function UiTabHeader({ title, subtitle, right, style }: UiTabHeaderProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, getMenuStyles);
  return (
    <View style={[styles.tabHeader, style]}>
      <View style={styles.textBlock}>
        <Text accessibilityRole="header" style={styles.tabTitle}>{title}</Text>
        {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function UiPageHeader({
  title,
  subtitle,
  right,
  onBack,
  backLabel = '返回',
  backIcon = 'arrow-left',
  rightIcon,
  rightLabel,
  rightDisabled,
  rightLoading = false,
  onRightPress,
  style,
}: UiPageHeaderProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);

  return (
    <View style={[styles.pageHeader, style]}>
      <TouchableOpacity
        style={styles.headerTarget}
        activeOpacity={0.86}
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel={backLabel}
      >
        <View style={styles.pageHeaderAction}>
          <AppIcon name={backIcon} size={20} color={theme.textPrimary} />
        </View>
      </TouchableOpacity>

      <View style={styles.textBlock}>
        <Text accessibilityRole="header" style={[styles.pageHeaderTitle, subtitle && styles.withSubtitle]}
          numberOfLines={2}>{title}</Text>
        {subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}
      </View>

      {right ?? (rightIcon && onRightPress ? (
        <TouchableOpacity
          style={[styles.headerTarget, (rightDisabled || rightLoading) && styles.itemDisabled]}
          activeOpacity={0.86}
          disabled={rightDisabled || rightLoading}
          onPress={onRightPress}
          accessibilityRole="button"
          accessibilityLabel={rightLabel || title}
          accessibilityState={{ disabled: Boolean(rightDisabled || rightLoading), busy: rightLoading }}
        >
          <View style={styles.pageHeaderAction}>
            {rightLoading ? (
              <ActivityIndicator size="small" color={theme.textPrimary} />
            ) : (
              <AppIcon name={rightIcon} size={19} color={theme.textPrimary} />
            )}
          </View>
        </TouchableOpacity>
      ) : subtitle ? null : <View style={styles.headerTarget} />)}
    </View>
  );
}

export function UiListItem({
  title,
  subtitle,
  showFullSubtitle,
  icon,
  color,
  onPress,
  disabled,
  loading,
  rightText,
  metaText,
  expanded,
  compact,
  danger,
  switchValue,
  onSwitchChange,
}: UiListItemProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, getMenuStyles);
  const isSwitch = typeof switchValue === 'boolean' && onSwitchChange;
  const isDisabled = disabled || loading;
  const handlePress = () => {
    if (isDisabled) return;
    if (isSwitch) {
      onSwitchChange(!switchValue);
      return;
    }
    onPress?.();
  };

  const content = (
    <>
      <View
        style={[
          styles.iconBox,
          compact && styles.iconBoxCompact,
          { backgroundColor: getUiRedesignIconBackground(theme, color) },
        ]}
      >
        {loading ? (
          <ActivityIndicator size="small" color={color} />
        ) : (
          <AppIcon name={icon} size={compact ? 19 : 22} color={color} ink={getIconInk(theme)} />
        )}
      </View>

      <View style={styles.textBlock}>
        <Text style={[styles.title, danger && styles.titleDanger]} numberOfLines={1}>
          {loading ? '处理中...' : title}
        </Text>
        {subtitle ? (
          <Text style={styles.subtitle} numberOfLines={showFullSubtitle ? undefined : (compact ? 1 : 2)}>
            {subtitle}
          </Text>
        ) : null}
        {metaText ? (
          <Text style={[styles.metaText, { color }]} numberOfLines={1}>
            {metaText}
          </Text>
        ) : null}
      </View>

      {isSwitch ? (
        <UiSwitchVisual value={switchValue} />
      ) : rightText ? (
        <Text style={[styles.rightText, { color, backgroundColor: getUiRedesignIconBackground(theme, color) }]} numberOfLines={1}>
          {rightText}
        </Text>
      ) : (
        <MotionChevron expanded={Boolean(expanded)} collapsed="right" size={16} color={theme.textMuted} />
      )}
    </>
  );
  const itemStyle = [styles.item, compact && styles.itemCompact, isDisabled && styles.itemDisabled];
  // One switch target for both the row and the enlarged visual control. Avoid
  // nesting a switch inside a button, which can dispatch the same tap twice.
  if (isSwitch) return <Pressable style={itemStyle} onPress={handlePress} disabled={Boolean(isDisabled)}
    accessibilityRole="switch" accessibilityLabel={title}
    aria-checked={switchValue} aria-disabled={Boolean(isDisabled)}
    accessibilityState={{ checked: switchValue, disabled: Boolean(isDisabled) }}>
    {content}
  </Pressable>;
  return <AnimatedButton style={itemStyle} onPress={handlePress}
    disabled={isDisabled || !onPress} activeScale={0.985} activeOpacity={0.9}>
    {content}
  </AnimatedButton>;
}

export function UiToolbarButton({
  label,
  accessibilityLabel,
  icon,
  color,
  variant,
  size = 'default',
  compact,
  fitContent,
  primary,
  danger,
  loading,
  disabled,
  onPress,
  style,
  containerStyle,
  labelStyle,
}: UiToolbarButtonProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const resolvedVariant: UiButtonVariant =
    variant ?? (danger ? 'danger' : primary ? 'primary' : 'secondary');
  const isCompact = compact || size === 'compact';
  const standalone = size === 'standalone';
  const wrapContent = standalone || fitContent;
  const { color: contentColor, ...surface } = getUiActionColors(theme, resolvedVariant, disabled && !loading, color);
  const iconSize = isCompact ? 14 : 16;

  return (
    <AnimatedButton
      containerStyle={wrapContent
        ? [styles.toolbarContentSlot, standalone && styles.toolbarStandaloneSlot, containerStyle]
        : containerStyle}
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.toolbarButton,
        isCompact ? styles.toolbarButtonCompact : styles.toolbarButtonDefault,
        wrapContent && styles.toolbarContentButton,
        surface,
        resolvedVariant === 'primary' && !color && !disabled && getUiPrimaryLight(theme),
        style,
      ]}
      onPress={onPress}
      disabled={Boolean(disabled || loading)}
      busy={loading}
      activeScale={0.985}
      activeOpacity={0.9}
    >
      {loading ? (
        <ActivityIndicator size="small" color={contentColor} />
      ) : icon ? (
        <AppIcon name={icon} size={iconSize} color={contentColor} />
      ) : null}
      <Text
        style={[
          styles.toolbarButtonText,
          isCompact && styles.toolbarButtonTextCompact,
          standalone && styles.toolbarStandaloneLabel,
          labelStyle,
          { color: contentColor },
        ]}
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.78}
      >
        {label}
      </Text>
    </AnimatedButton>
  );
}

export function UiTag({ label, color, icon, tone = 'soft', style }: UiTagProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const isSolid = tone === 'solid';

  return (
    <View
      style={[
        styles.tag,
        {
          backgroundColor: isSolid ? color : getUiRedesignIconBackground(theme, color),
          borderColor: isSolid ? color : `${color}26`,
        },
        style,
      ]}
    >
      {icon ? <AppIcon name={icon} size={11} color={isSolid ? theme.white : color} /> : null}
      <Text style={[styles.tagText, { color: isSolid ? theme.white : color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export { UiInput } from '@/components/UiInput';

export function UiWorkflowSummary({ items, style }: UiWorkflowSummaryProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);

  return (
    <View style={[styles.workflowSummary, style]}>
      {items.map((item, index) => {
        const isLast = index === items.length - 1;
        const content = (
          <>
            <Text style={styles.workflowLabel} numberOfLines={1}>
              {item.label}
            </Text>
            <View style={styles.workflowValueBlock}>
              <Text style={styles.workflowValue} numberOfLines={1} ellipsizeMode="tail">
                {item.value}
              </Text>
              {item.onPress ? (
                <AppIcon name="chevron-right" size={14} color={theme.textMuted} />
              ) : null}
            </View>
          </>
        );

        if (item.onPress) {
          return (
            <AnimatedButton
              key={item.key}
              style={[styles.workflowItem, styles.interactiveRow, !isLast && styles.workflowItemSeparated]}
              onPress={item.onPress}
              activeScale={0.985}
              activeOpacity={0.9}
            >
              {content}
            </AnimatedButton>
          );
        }

        return (
          <View key={item.key} style={[styles.workflowItem, !isLast && styles.workflowItemSeparated]}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    section: {
      gap: UI_REDESIGN_TOKENS.spacing.sectionGap,
    },
    tabHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    tabTitle: { ...Typography.h3, color: theme.textPrimary },
    headerSubtitle: { ...Typography.caption, color: theme.textSecondary },
    pageHeader: {
      minHeight: 50,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX - 5,
      gap: Spacing.xs,
    },
    headerTarget: {
      width: MIN_TOUCH_TARGET,
      height: MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pageHeaderAction: {
      width: 38,
      height: 38,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      backgroundColor: theme.backgroundTertiary,
      borderWidth: UI_REDESIGN_TOKENS.border.thin,
      borderColor: theme.borderLight,
    },
    withSubtitle: { textAlign: 'left' },
    pageHeaderTitle: {
      minWidth: 0,
      ...UI_REDESIGN_TOKENS.typography.title,
      fontWeight: '700',
      color: theme.textPrimary,
      textAlign: 'center',
      includeFontPadding: false,
    },
    item: {
      minHeight: UI_REDESIGN_TOKENS.size.listItemMinHeight,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      paddingHorizontal: UI_REDESIGN_TOKENS.spacing.itemX,
      paddingVertical: UI_REDESIGN_TOKENS.spacing.itemY,
      ...getUiSurface(theme),
    },
    itemCompact: {
      minHeight: 52,
      paddingVertical: 7,
      shadowOpacity: 0,
      elevation: 0,
      borderWidth: BorderWidth.thin,
    },
    itemDisabled: {
      opacity: 0.5,
    },
    toolbarButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      borderWidth: UI_REDESIGN_TOKENS.border.thin,
    },
    toolbarButtonDefault: {
      height: UI_REDESIGN_TOKENS.size.buttonHeight,
      minHeight: UI_REDESIGN_TOKENS.size.buttonHeight,
      paddingHorizontal: Math.min(16, Spacing.md),
    },
    toolbarButtonCompact: {
      height:
        Platform.OS === 'web'
          ? UI_REDESIGN_TOKENS.size.buttonHeightCompact
          : UI_REDESIGN_TOKENS.size.buttonHeightCompactSmall,
      minHeight:
        Platform.OS === 'web'
          ? UI_REDESIGN_TOKENS.size.buttonHeightCompact
          : UI_REDESIGN_TOKENS.size.buttonHeightCompactSmall,
      gap: 4,
      paddingHorizontal: 6,
    },
    // Under Yoga a 100%-wide touch target can inflate its otherwise unsized wrapper.
    toolbarContentSlot: {
      alignSelf: 'center',
      flexGrow: 0,
      flexShrink: 1,
      minWidth: MIN_TOUCH_TARGET,
      maxWidth: '100%',
    },
    // A shared minimum keeps short actions aligned while allowing longer labels to grow.
    toolbarStandaloneSlot: { minWidth: '60%' },
    toolbarStandaloneLabel: {
      fontSize: Typography.body.fontSize,
      lineHeight: Typography.body.lineHeight,
    },
    toolbarContentButton: {
      width: 'auto',
      minWidth: MIN_TOUCH_TARGET,
    },
    toolbarButtonText: {
      ...UI_REDESIGN_TOKENS.typography.button,
      fontWeight: '700',
      includeFontPadding: false,
      flexShrink: 1,
    },
    toolbarButtonTextCompact: {
      ...UI_REDESIGN_TOKENS.typography.button,
    },
    tag: {
      minHeight: 24,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: UI_REDESIGN_TOKENS.radius.pill,
      borderWidth: UI_REDESIGN_TOKENS.border.thin,
      flexShrink: 0,
    },
    tagText: {
      ...UI_REDESIGN_TOKENS.typography.tag,
      fontWeight: '800',
      includeFontPadding: false,
    },
    workflowSummary: {
      marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      borderTopWidth: UI_REDESIGN_TOKENS.border.thin,
      borderTopColor: theme.borderLight,
    },
    interactiveRow: { minHeight: MIN_TOUCH_TARGET },
    workflowItem: {
      minHeight: 32,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 0,
      paddingVertical: 1,
      gap: Spacing.md,
    },
    workflowItemSeparated: {
      borderBottomWidth: UI_REDESIGN_TOKENS.border.thin,
      borderBottomColor: theme.borderLight,
    },
    workflowLabel: {
      minWidth: 68,
      ...Typography.captionMedium,
      fontWeight: '700',
      color: theme.textMuted,
      includeFontPadding: false,
    },
    workflowValueBlock: {
      flex: 1,
      minWidth: 0,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: Spacing.xs,
    },
    workflowValue: {
      flexShrink: 1,
      minWidth: 0,
      textAlign: 'right',
      ...Typography.formLabel,
      fontWeight: '700',
      color: theme.textPrimary,
      includeFontPadding: false,
    },
    iconBox: {
      width: UI_REDESIGN_TOKENS.size.listIcon,
      height: UI_REDESIGN_TOKENS.size.listIcon,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    iconBoxCompact: {
      width: UI_REDESIGN_TOKENS.size.listIconSmall,
      height: UI_REDESIGN_TOKENS.size.listIconSmall,
    },
    textBlock: {
      flex: 1,
      minWidth: 0,
    },
    title: {
      fontSize: rf(15),
      lineHeight: rf(21),
      fontWeight: '700',
      color: theme.textPrimary,
    },
    titleDanger: {
      color: theme.error,
    },
    subtitle: {
      marginTop: 2,
      fontSize: rf(12),
      lineHeight: rf(16),
      color: theme.textMuted,
    },
    metaText: {
      marginTop: 2,
      fontSize: rf(11),
      lineHeight: rf(15),
      fontWeight: '700',
    },
    rightText: {
      maxWidth: 88,
      paddingHorizontal: Spacing.xs,
      paddingVertical: 3,
      borderRadius: UI_REDESIGN_TOKENS.radius.control,
      overflow: 'hidden',
      fontSize: rf(12),
      fontWeight: '700',
      flexShrink: 0,
    },
  });

// Rows mounted together share one style sheet. Keep only the most recent viewport.
let lastMenuStyles: { theme: Theme; viewport: ScaledSize; styles: ReturnType<typeof createStyles> } | undefined;

function getMenuStyles(theme: Theme, viewport: ScaledSize) {
  if (
    lastMenuStyles?.theme === theme &&
    lastMenuStyles.viewport.width === viewport.width &&
    lastMenuStyles.viewport.height === viewport.height &&
    lastMenuStyles.viewport.scale === viewport.scale &&
    lastMenuStyles.viewport.fontScale === viewport.fontScale
  ) {
    return lastMenuStyles.styles;
  }
  const styles = createStyles(theme);
  lastMenuStyles = { theme, viewport, styles };
  return styles;
}
