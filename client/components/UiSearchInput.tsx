import type { ComponentProps } from 'react';
import { StyleSheet } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppPressable } from '@/components/AppPressable';
import { UiInput } from '@/components/UiInput';
import { useTheme } from '@/hooks/useTheme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

type Props = Omit<ComponentProps<typeof UiInput>, 'value' | 'onChangeText'> & {
  value: string;
  onChangeText: (text: string) => void;
  clearLabel?: string;
  onClear?: () => void;
};

/** 普通搜索框只管理输入和清空按钮。是否立即查询、提交或收起键盘由页面决定。 */
export function UiSearchInput({
  value, onChangeText, onClear, clearLabel = '清空搜索', leftElement, rightElement, ...input
}: Props) {
  const { theme } = useTheme();
  return (
    <UiInput
      {...input}
      value={value}
      onChangeText={onChangeText}
      leftElement={leftElement ?? <AppIcon name="search" size={18} color={theme.textMuted} />}
      rightElement={
        <>
          {value.length > 0 && (
            <AppPressable
              accessibilityRole="button"
              accessibilityLabel={clearLabel}
              style={styles.clearButton}
              disabled={input.editable === false || input.readOnly}
              onPress={() => {
                onChangeText('');
                onClear?.();
              }}
            >
              <AppIcon name="x" size={18} color={theme.textMuted} />
            </AppPressable>
          )}
          {rightElement}
        </>
      }
    />
  );
}

const styles = StyleSheet.create({
  clearButton: {
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
});
