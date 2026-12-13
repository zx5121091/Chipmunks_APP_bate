import { useCallback, type ReactNode, type RefObject } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { AppPressable } from '@/components/AppPressable';
import { logger } from '@/utils/logger';

type CopyNotice = {
  showSuccess: (message: string) => void;
  showError: (message: string) => void;
};

/** 复制完成时仍须处于发起复制的同一次访问，切换记录或离开再返回都不补提示。 */
export function useCopyText(
  { showSuccess, showError }: CopyNotice, visitRef: RefObject<number>, activeRef?: RefObject<boolean>,
) {
  return useCallback(async (text: string, successMessage: string) => {
    const visit = visitRef.current;
    const isCurrent = () => visitRef.current === visit && activeRef?.current !== false;
    try {
      if (!(await Clipboard.setStringAsync(text))) throw new Error('剪贴板写入失败');
    } catch (error) {
      logger.error('复制内容失败:', error);
      if (isCurrent()) showError('复制失败，请稍后重试');
      return;
    }
    if (isCurrent()) showSuccess(successMessage);
  }, [activeRef, visitRef, showSuccess, showError]);
}

type Props = {
  label: string;
  value: string;
  style: StyleProp<ViewStyle>;
  onCopy: ReturnType<typeof useCopyText>;
  onToggle?: () => void;
  children: ReactNode;
};

/** 显示内容可以折行、截断或带前缀，长按始终复制字段本身。 */
export function CopyableField({ label, value, style, onCopy, onToggle, children }: Props) {
  return (
    <AppPressable
      style={style}
      feedback="none"
      accessibilityRole="button"
      accessibilityLabel={`${label}，${value}`}
      accessibilityHint={onToggle ? '点击展开或收起，长按复制' : '长按复制'}
      onPress={onToggle}
      onLongPress={() => onCopy(value, `${label}已复制`)}
    >
      {children}
    </AppPressable>
  );
}
