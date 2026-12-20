import { useCallback, useLayoutEffect, useState } from 'react';
import { FlatList, Platform, type FlatListProps } from 'react-native';
import { useNavigation } from 'expo-router';
import type { NativeStackNavigationProp } from 'expo-router/native-stack';
import type { ParamListBase } from 'expo-router/react-navigation';
import { APP_MOTION } from '@/constants/motion';
import { useAppMotion } from '@/hooks/useAppMotion';

/** 首屏始终可见。Android 只调整屏幕外的预渲染，不裁剪数据或替换列表。 */
export function DocumentFlatList<Item>(props: FlatListProps<Item>) {
  if (Platform.OS !== 'android') return <FlatList {...props} />;
  return <AndroidDocumentList {...props} />;
}

// 型号行与批次行高度相差较大，首屏按约两个 60 Hz 帧的间隔复查可见范围。
const ENTRY_BATCH_PERIOD_MS = 32;
const listWindows = {
  entering: { windowSize: 1, batch: 2 },
  resting: { windowSize: 2, batch: 1 },
  scrolling: { windowSize: 3, batch: 4 },
} as const;
type ListPhase = keyof typeof listWindows | 'default';

function AndroidDocumentList<Item>(props: FlatListProps<Item>) {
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

  if (phase === 'default') return <FlatList {...props} />;
  // 滑入时先显示两行，再按实测行高填满视口。停稳后只向下多备半屏，
  // 避免查看后直接返回时还要销毁多屏卡片。首次拖动后上下各留一屏，返回时不再缩窗。
  const { windowSize, batch } = listWindows[phase];
  return (
    <FlatList
      {...props}
      initialNumToRender={2}
      windowSize={Math.min(props.windowSize ?? windowSize, windowSize)}
      maxToRenderPerBatch={Math.min(props.maxToRenderPerBatch ?? batch, batch)}
      updateCellsBatchingPeriod={props.updateCellsBatchingPeriod ?? (phase === 'entering' ? ENTRY_BATCH_PERIOD_MS : undefined)}
      onScrollBeginDrag={phase === 'scrolling' ? onScrollBeginDrag : handleDrag}
    />
  );
}
