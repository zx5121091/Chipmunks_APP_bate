import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { NativeSyntheticEvent, TextInputSubmitEditingEventData } from 'react-native';

import type { WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import {
  MATERIAL_SCAN_QUIET_MS,
  RECENT_SCAN_DUPLICATE_WINDOW_MS,
  cancelScanSubmit,
  resolvePendingScannerSubmit,
  resolveScannerChangeAfterSubmit,
  resolveScannerTextAfterConsumedPrefix,
  sanitizeStructuredScannerInput,
  scheduleScanSubmit,
  scheduleScanSubmitWithCompletionCheck,
} from '@/utils/scannerInput';

type ScanTiming = {
  delay: number;
  immediate?: boolean;
  shouldWaitForMore?: (isCurrent: () => boolean) => boolean | Promise<boolean>;
};

type ScannerSessionOptions = {
  inputRef: RefObject<WarehouseScanInputHandle | null>;
  getSession: () => number | null;
  canAccept?: () => boolean;
  nativeMode?: 'cumulative' | 'recent';
  resolveCode?: (raw: string, previousNativeText: string | null) => string;
  getTiming: (text: string) => ScanTiming | null;
  onScan: (code: string, previousNativeText: string | null) => void;
  onEmpty?: () => void;
};

/** 扫码输入与原生回车共用一次消费。业务队列、扫码校验及写入仍由页面管理。 */
export function useScannerSession(options: ScannerSessionOptions) {
  const optionsRef = useRef(options);
  useLayoutEffect(() => {
    optionsRef.current = options;
  }, [options]);

  const [inputValue, setInputValue] = useState('');
  const liveInputValueRef = useRef('');
  const submitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revisionRef = useRef(0);
  const pendingSubmitRef = useRef<string | null>(null);
  const consumedPrefixRef = useRef('');
  const lastConfirmedRef = useRef<string | null>(null);
  // 盘点的“上次已消费输入”保护跨越页面重新聚焦和同页切账套。
  const lastConsumedRef = useRef<{ text: string; at: number } | null>(null);

  const resetScannerInput = useCallback((reset: { clearNative?: boolean; keepValue?: boolean } = {}) => {
    cancelScanSubmit(submitTimerRef);
    revisionRef.current += 1;
    pendingSubmitRef.current = null;
    consumedPrefixRef.current = '';
    lastConfirmedRef.current = null;
    liveInputValueRef.current = '';
    if (!reset.keepValue) setInputValue('');
    if (reset.clearNative) optionsRef.current.inputRef.current?.clear({ discardPendingSubmits: true });
  }, []);

  useEffect(() => () => resetScannerInput({ keepValue: true }), [resetScannerInput]);

  const submitScannerInput = useCallback((rawText = liveInputValueRef.current, preserveNativeInput = false) => {
    const { canAccept, inputRef, nativeMode, onEmpty, onScan, resolveCode } = optionsRef.current;
    if (canAccept?.() === false) return;
    const usesRecentText = nativeMode === 'recent';
    const raw = usesRecentText ? sanitizeStructuredScannerInput(rawText) : rawText;
    const previous = usesRecentText ? lastConsumedRef.current?.text ?? null : lastConfirmedRef.current;
    const code = resolveCode ? resolveCode(raw, previous) : (raw.trim() ? raw : '');
    if (!code && !usesRecentText && !onEmpty) return;

    if (usesRecentText) {
      if (code) lastConsumedRef.current = { text: raw, at: Date.now() };
    } else {
      lastConfirmedRef.current = code ? consumedPrefixRef.current + rawText : null;
    }
    cancelScanSubmit(submitTimerRef);
    revisionRef.current += 1;
    pendingSubmitRef.current = null;
    liveInputValueRef.current = '';
    setInputValue('');
    if (!preserveNativeInput) {
      consumedPrefixRef.current = '';
      inputRef.current?.clear();
    }
    if (code) onScan(code, previous);
    else onEmpty?.();
  }, []);

  const updateInput = useCallback((incomingText: string, nativeSnapshotOnly: boolean) => {
    const { canAccept, getSession, getTiming, nativeMode } = optionsRef.current;
    if (canAccept?.() === false) return;
    const usesRecentText = nativeMode === 'recent';
    let text = incomingText;
    if (!usesRecentText) {
      const native = nativeSnapshotOnly
        ? { text: incomingText, prefix: consumedPrefixRef.current }
        : resolveScannerTextAfterConsumedPrefix(consumedPrefixRef.current, incomingText, liveInputValueRef.current);
      if ('ignore' in native && native.ignore) return;
      consumedPrefixRef.current = native.prefix;
      const change = resolveScannerChangeAfterSubmit(pendingSubmitRef.current, native.text);
      if (change.ignore) return;
      if (change.completedText) {
        submitScannerInput(change.completedText, true);
        if (canAccept?.() === false) return;
        if (native.text.startsWith(change.completedText)) consumedPrefixRef.current += change.completedText;
      }
      text = change.text;
      pendingSubmitRef.current = change.confirmed ? text : null;
    }

    cancelScanSubmit(submitTimerRef);
    const revision = ++revisionRef.current;
    if (pendingSubmitRef.current !== text) pendingSubmitRef.current = null;
    liveInputValueRef.current = text;
    setInputValue(text);
    if (!text) return;

    // 有明确回车且最后一次文本回调已到达，可立即消费。
    if (!nativeSnapshotOnly && pendingSubmitRef.current === text) {
      submitScannerInput(text);
      return;
    }
    const timing = getTiming(text);
    if (!timing) return;
    if (timing.immediate) {
      submitScannerInput(text);
      return;
    }

    const session = getSession();
    const isCurrent = () => session !== null && optionsRef.current.getSession() === session
      && optionsRef.current.canAccept?.() !== false
      && revisionRef.current === revision && liveInputValueRef.current === text;
    const submit = () => submitScannerInput(text);
    const shouldWaitForMore = timing.shouldWaitForMore;
    if (shouldWaitForMore) {
      const isConfirmed = () => pendingSubmitRef.current === text;
      scheduleScanSubmitWithCompletionCheck(submitTimerRef, {
        delay: timing.delay,
        minimumQuietMs: MATERIAL_SCAN_QUIET_MS,
        isConfirmed,
        isCurrent,
        shouldWaitForMore: () => !isConfirmed() && shouldWaitForMore(isCurrent),
        submit,
      });
    } else {
      scheduleScanSubmit(submitTimerRef, () => {
        if (isCurrent()) submit();
      }, timing.delay);
    }
  }, [submitScannerInput]);

  const handleInputChange = useCallback((text: string) => updateInput(text, false), [updateInput]);

  const handleSubmitEditing = useCallback((event?: NativeSyntheticEvent<TextInputSubmitEditingEventData>) => {
    const { canAccept, nativeMode } = optionsRef.current;
    if (canAccept?.() === false) return;
    const currentText = liveInputValueRef.current;
    let nativeText = event?.nativeEvent.text;
    if (nativeMode === 'recent') {
      const lastConsumed = lastConsumedRef.current;
      if (lastConsumed && sanitizeStructuredScannerInput(nativeText ?? '') === lastConsumed.text
        && lastConsumed.text !== currentText && Date.now() - lastConsumed.at < RECENT_SCAN_DUPLICATE_WINDOW_MS) return;
    } else if (typeof nativeText === 'string') {
      const native = resolveScannerTextAfterConsumedPrefix(consumedPrefixRef.current, nativeText, currentText);
      if (native.ignore) return;
      nativeText = native.text;
    }
    const pending = resolvePendingScannerSubmit(currentText, nativeText);
    if (!pending) return;
    if (pending.advanced || pendingSubmitRef.current === pending.text) {
      pendingSubmitRef.current = pending.text;
      updateInput(pending.text, true);
      return;
    }
    submitScannerInput(nativeMode === 'recent' ? currentText : pending.text);
  }, [submitScannerInput, updateInput]);

  return {
    inputValue,
    liveInputValueRef,
    submitTimerRef,
    handleInputChange,
    handleSubmitEditing,
    resetScannerInput,
    submitScannerInput,
  };
}
