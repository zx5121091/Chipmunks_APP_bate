import { useMemo } from 'react';
import { Animated, StyleProp, StyleSheet, Text, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { BorderRadius, BorderWidth, Spacing, Typography, withAlpha } from '@/constants/theme';
import { rf } from '@/utils/responsive';
import { useMotionPresence, useRetainedValue } from '@/components/AppMotion';
import type { FeedbackType } from '@/utils/feedbackTiming';

export type AppPillToastType = FeedbackType;

interface AppPillToastProps {
  text: string;
  errorTitle?: string;
  type?: AppPillToastType;
  bottom?: number;
  style?: StyleProp<ViewStyle>;
  visible?: boolean;
}

// 旧页面已写明「保存失败，请重试」这类短标题时，只调整排版，不猜测原因或改变播报。
function errorLines(text: string, title?: string) {
  if (title) return { title, text };
  const prefix = /^([^，。\n：:]{1,14}(?:失败|异常|无效|未确认|未验证|未加载|已满|未保存|未恢复))[，：:]\s*/.exec(text);
  return prefix && text.length > prefix[0].length
    ? { title: prefix[1], text: text.slice(prefix[0].length) }
    : { title: undefined, text };
}

export function AppPillToast({ text: inputText, type: inputType = 'success', errorTitle, bottom, style, visible = true }: AppPillToastProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const insets = useSafeAreaInsets();
  const { present, progress: anim } = useMotionPresence(visible && Boolean(inputText));
  const value = useMemo(() => ({
    type: inputType,
    ...(inputType === 'error' ? errorLines(inputText, errorTitle) : { text: inputText, title: undefined }),
  }), [inputText, inputType, errorTitle]);
  const { text, type, title } = useRetainedValue(visible && Boolean(inputText), value);
  if (!present) return null;

  const color =
    type === 'error'
      ? theme.error
      : type === 'warning'
        ? theme.warning
        : type === 'info'
          ? theme.info
          : theme.success;
  const icon =
    type === 'error'
      ? 'x-circle'
      : type === 'warning'
        ? 'alert-circle'
        : type === 'info'
          ? 'info'
          : 'check-circle';
  // 浅色主题的状态色使用深字，深色主题使用深蓝字，保证所有状态提示都有足够对比度。
  const foregroundColor = theme.isDark ? theme.buttonPrimaryText : theme.black;
  const persistentError = type === 'error';

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.wrap,
        {
          bottom: bottom ?? insets.bottom + 28,
          opacity: anim,
          transform: [
            {
              translateY: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [10, 0],
              }),
            },
            {
              scale: anim.interpolate({
                inputRange: [0, 1],
                outputRange: [0.96, 1],
              }),
            },
          ],
        },
        style,
      ]}
    >
      <Animated.View
        style={[
          styles.pill,
          persistentError && styles.persistentError,
          {
            backgroundColor: color,
            borderColor: withAlpha(foregroundColor, 0.18),
            shadowColor: theme.shadowColor,
          },
        ]}
      >
        <AppIcon
          name={icon}
          size={rf(16)}
          color={foregroundColor}
          style={persistentError ? styles.persistentErrorIcon : undefined}
        />
        <Text
          accessibilityRole={persistentError ? 'alert' : undefined}
          style={[
            styles.text,
            ...(text.includes('\n') && !persistentError ? [styles.multilineText] : []),
            ...(persistentError ? [styles.persistentErrorText] : []),
            { color: foregroundColor },
          ]}
        >
          {title ? (
            <>
              <Text style={styles.errorTitle}>{title}</Text>{'\n'}
              <Text style={styles.errorDetail}>{text}</Text>
            </>
          ) : text}
        </Text>
      </Animated.View>
    </Animated.View>
  );
}

const createStyles = () => StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: Spacing.md,
    right: Spacing.md,
    alignItems: 'center',
    zIndex: 5000,
  },
  pill: {
    minWidth: rf(220),
    maxWidth: '100%',
    minHeight: 42,
    paddingHorizontal: rf(26),
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.full,
    borderWidth: BorderWidth.thin,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 16,
    elevation: 8,
  },
  persistentError: {
    width: '100%',
    borderRadius: BorderRadius.xl,
    alignItems: 'flex-start',
    justifyContent: 'flex-start',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm + 2,
  },
  persistentErrorIcon: {
    marginTop: 2,
  },
  text: {
    ...Typography.feedback,
    flexShrink: 1,
    textAlign: 'center',
    includeFontPadding: false,
  },
  errorTitle: {
    fontSize: rf(16),
    lineHeight: rf(22),
    fontWeight: '800',
  },
  errorDetail: {
    fontWeight: '500',
  },
  multilineText: {
    flexShrink: 1,
  },
  persistentErrorText: {
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
    textAlign: 'left',
  },
});
