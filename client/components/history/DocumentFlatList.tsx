import { useCallback, useLayoutEffect, useState } from 'react';
import { FlatList, Platform, type FlatListProps } from 'react-native';
import { useNavigation } from 'expo-router';
import type { NativeStackNavigationProp } from 'expo-router/native-stack';
import type { ParamListBase } from 'expo-router/react-navigation';
import { APP_MOTION } from '@/constants/motion';
import { useAppMotion } from '@/hooks/useAppMotion';

type DocumentListProps<Item> = FlatListProps<Item> & {
  /** 当前这批数据的筛选范围。刷新、展开和从详情页返回时保持不变。 */
  scopeKey: string;
};

export function DocumentFlatList<Item>({ scopeKey, ...props }: DocumentListProps<Item>) {
  if (Platform.OS !== 'android') return <FlatList {...props} />;
  return <AndroidDocumentList scopeKey={scopeKey} {...props} />;
}

// 单头、型号和批次行高度不同。滑入和快滑时约每两个 60 Hz 帧复查一次可见范围。
const BATCH_PERIOD_MS = 32;
const visibleAnchor = { minIndexForVisible: 0 };
const listWindows = {
  entering: { windowSize: 1, batch: 2 },
  resting: { windowSize: 2, batch: 1 },
  // 出库的订单摘要和批次行较矮。入库、盘点再由上层限制为每批四行。
  scrolling: { windowSize: 5, batch: 5 },
} as const;
type ListPhase = keyof typeof listWindows | 'default';

function AndroidDocumentList<Item>({ scopeKey, ...props }: DocumentListProps<Item>) {
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const reduced = useAppMotion();
  const [phase, setPhase] = useState<ListPhase>(() =>
    !reduced && navigation.getState().index > 0 ? 'entering' : 'default');
  if (reduced && phase !== 'default') setPhase('default');

  const { onScrollBeginDrag } = props;
  const handleDrag = useCallback<NonNullable<FlatListProps<Item>['onScrollBeginDrag']>>(event => {
    if (navigation.isFocused()) setPhase('scrolling');
    onScrollBeginDrag?.(event);
  }, [navigation, onScrollBeginDrag]);

  useLayoutEffect(() => {
    if (phase !== 'entering') return;

    let active = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      active = false;
      clearTimeout(fallback);
    };
    const finishEntry = () => {
      if (!active || !navigation.isFocused()) return;
      cancel();
      setPhase(current => current === 'entering' ? 'resting' : current);
    };
    const onFocus = () => {
      if (active || !navigation.isFocused()) return;
      active = true;
      // 恢复路由时可能没有结束事件，超时只影响屏幕外的预渲染。
      fallback = setTimeout(finishEntry, APP_MOTION.page * 2);
    };
    const offFocus = navigation.addListener('focus', onFocus);
    const offBlur = navigation.addListener('blur', cancel);
    const offStart = navigation.addListener('transitionStart', event => {
      if (event.data.closing) cancel();
      else onFocus();
    });
    const offEnd = navigation.addListener('transitionEnd', event => {
      if (event.data.closing) cancel();
      else finishEntry();
    });
    onFocus();
    return () => {
      cancel();
      offFocus();
      offBlur();
      offStart();
      offEnd();
    };
  }, [navigation, phase]);

  // 仅换范围时丢弃旧列表的滚动位置和行高缓存，页面及转场监听保持原样。
  const anchor = props.maintainVisibleContentPosition ??
    (phase === 'scrolling' || phase === 'default' ? visibleAnchor : undefined);
  if (phase === 'default') return <FlatList key={scopeKey} {...props} maintainVisibleContentPosition={anchor} />;
  // 滑入时先显示两行，再按实测行高填满视口。停稳后只向下多备半屏，
  // 首次拖动后上下各留两屏。补画时由 Android 保持首个可见项的位置，松手和返回都不缩窗。
  const { windowSize, batch } = listWindows[phase];
  return (
    <FlatList
      key={scopeKey}
      {...props}
      initialNumToRender={2}
      windowSize={Math.min(props.windowSize ?? windowSize, windowSize)}
      maxToRenderPerBatch={Math.min(props.maxToRenderPerBatch ?? batch, batch)}
      updateCellsBatchingPeriod={props.updateCellsBatchingPeriod ?? (phase === 'resting' ? undefined : BATCH_PERIOD_MS)}
      maintainVisibleContentPosition={anchor}
      onScrollBeginDrag={phase === 'scrolling' ? onScrollBeginDrag : handleDrag}
    />
  );
}
