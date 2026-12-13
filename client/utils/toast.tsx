import { useState, useCallback, useContext, useRef, useEffect, useMemo, useSyncExternalStore } from 'react';
import { NavigationContext } from 'expo-router/react-navigation';
import { AppPillToast } from '@/components/AppPillToast';
import { getFeedbackDuration, type FeedbackTimingOptions, type FeedbackType } from '@/utils/feedbackTiming';

type ToastState = { text: string; type: FeedbackType; title?: string } | null;
export type ToastOptions = FeedbackTimingOptions & { bottom?: number };

// 每页只保留一条提示，仅提示条订阅更新，连扫时不重绘作业列表。
function createToastStore() {
  let value: ToastState = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: ToastState) {
      value = next;
      listeners.forEach(listener => listener());
    },
  };
}

export function useToast({ duration, persistentErrors, bottom }: ToastOptions = {}) {
  const navigation = useContext(NavigationContext);
  const [store] = useState(createToastStore);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const active = useRef(true);
  const dismiss = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    store.set(null);
  }, [store]);
  const showToast = useCallback((text: string, type: FeedbackType = 'success', title?: string) => {
    if (!active.current || (navigation && !navigation.isFocused())) return;
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    store.set({ text, type, title });
    const delay = getFeedbackDuration(type, { duration, persistentErrors });
    if (delay !== null) timerRef.current = setTimeout(dismiss, delay);
  }, [dismiss, duration, navigation, persistentErrors, store]);
  // 切换底部标签时旧页通常不会卸载。离页就清除提示，不影响页面自己的草稿和队列。
  useEffect(() => navigation?.addListener('blur', dismiss), [navigation, dismiss]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      dismiss();
    };
  }, [dismiss]);
  const ToastContainer = useMemo(() => function ToastHost() {
    const value = useSyncExternalStore(store.subscribe, store.get, store.get);
    return (
      <AppPillToast
        text={value?.text || ''}
        errorTitle={value?.title}
        type={value?.type}
        bottom={bottom}
        visible={Boolean(value)}
      />
    );
  }, [store, bottom]);
  return { showToast, ToastContainer };
}
