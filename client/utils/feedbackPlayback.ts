/**
 * 全局语音与振动的播放队列。业务文案和优先级统一放在 feedback.ts。
 */

import { requireOptionalNativeModule } from 'expo';
import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { getPortableSetting, setPortableSetting } from './portableSettings';
import { AppState, Platform } from 'react-native';
import { STORAGE_KEYS } from '@/constants/config';
import { logger } from './logger';

// 新 APK 使用可释放重连的系统 TTS。旧版 APK、iOS 和预览环境仍可加载原通道。
type SpeechStatus = 'done' | 'stopped' | 'rejected' | 'error';
type AndroidSpeech = {
  warmup(): Promise<boolean>;
  speak(text: string, rate: number): Promise<SpeechStatus>;
  stop(): Promise<boolean>;
  reset(): void;
};
const androidSpeech = Platform.OS === 'android'
  ? requireOptionalNativeModule<AndroidSpeech>('WarehouseSpeech') : null;

// 声音开关状态缓存（同步访问）
let soundEnabled: boolean = true;
let soundSettingRevision = 0;
let savedSoundEnabled = soundEnabled;
let pendingSoundWrite: Promise<void> | null = null;
const soundSettingListeners = new Set<() => void>();

export function subscribeSoundSetting(listener: () => void) {
  soundSettingListeners.add(listener);
  return () => { soundSettingListeners.delete(listener); };
}

function publishSoundSetting(value: boolean) {
  if (soundEnabled === value) return;
  soundEnabled = value;
  soundSettingListeners.forEach(listener => listener());
}
let speechSessionGeneration = 0;
let engineRevision = 0;
let feedbackLifecycle = 0;
let stopping = false;
let stopSettleMs = 0;
let speechReadyAt = 0;
let lastSpeechStartedAt = -Infinity;
let speechWarmupPromise: Promise<void> | null = null;
let speechResetPromise: Promise<void> = Promise.resolve();
let latestReplacementRequest = 0;
type SpeechMode = 'enqueue' | 'replace' | 'order-ready' | 'order-result' | 'scan-success' | 'urgent';
type SpeechText = string | { ready: Promise<void>; read: () => string | null };
type ProtectedSpeech = {
  kind: 'urgent' | 'completion' | 'notice';
  finished: Promise<void>;
  finish: () => void;
};
const protectedQueue: ProtectedSpeech[] = [];
type ScanSuccessSpeech = {
  text: string;
  generation: number;
  response: Promise<void>;
  settle: () => void;
  watchdog?: ReturnType<typeof setTimeout>;
};
let activeScanSuccess: ScanSuccessSpeech | null = null;
let pendingScanSuccess: ScanSuccessSpeech | null = null;

const SCAN_SUCCESS_RATE = 1.3;

const SPEECH_MIN_INTERVAL_MS = 120;
const SPEECH_STOP_SETTLE_MS = Platform.OS === 'android' ? 120 : 40;
const SPEECH_RESUME_SETTLE_MS = Platform.OS === 'android' ? 350 : 120;
const SPEECH_STOP_TIMEOUT_MS = 1200;
const SPEECH_FINISH_TIMEOUT_MS = 2500;
const SCAN_SUCCESS_PLAYBACK_TIMEOUT_MS = 5000;
const PLAYBACK_CALLBACK_TIMEOUT_MS = 10000;
const WARMUP_TIMEOUT_MS = 2500;
const isWebPlatform = Platform.OS === 'web';

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const getAndroidHapticType = (type: Haptics.NotificationFeedbackType): Haptics.AndroidHaptics => {
  switch (type) {
    case Haptics.NotificationFeedbackType.Success:
      return Haptics.AndroidHaptics.Confirm;
    case Haptics.NotificationFeedbackType.Error:
      return Haptics.AndroidHaptics.Reject;
    case Haptics.NotificationFeedbackType.Warning:
    default:
      return Haptics.AndroidHaptics.Context_Click;
  }
};

const performNotificationHaptic = async (type: Haptics.NotificationFeedbackType): Promise<void> => {
  if (Platform.OS === 'android') {
    await Haptics.performAndroidHapticsAsync(getAndroidHapticType(type));
    return;
  }

  await Haptics.notificationAsync(type);
};

// 系统校时可能回拨数分钟。用单调时钟计算播放间隔，兼容环境也限制单次等待。
const playbackTime = () => globalThis.performance?.now?.() ?? Date.now();

const waitForSpeechReady = async (): Promise<void> => {
  const waitMs = speechReadyAt - playbackTime();
  if (waitMs > 0) {
    await delay(Math.min(waitMs, SPEECH_RESUME_SETTLE_MS));
  }

  const sinceLastSpeech = playbackTime() - lastSpeechStartedAt;
  if (sinceLastSpeech >= 0 && sinceLastSpeech < SPEECH_MIN_INTERVAL_MS) {
    await delay(SPEECH_MIN_INTERVAL_MS - sinceLastSpeech);
  }
};

async function bounded<T>(operation: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

function resetEngine() {
  engineRevision += 1;
  speechWarmupPromise = null;
  try {
    androidSpeech?.reset();
  } catch (error) {
    logger.warn('[Feedback] 释放语音引擎失败', error);
  }
}

const queueSpeechStop = (reason: string, settleMs: number): Promise<void> => {
  // 停止期间不会提交新语音。共用这一次停止，避免连续扫码叠加多轮超时。
  stopSettleMs = Math.max(stopSettleMs, settleMs);
  if (stopping) return speechResetPromise;
  stopping = true;
  speechResetPromise = Promise.resolve().then(async () => {
    try {
      const operation = androidSpeech ? androidSpeech.stop() : Speech.stop();
      const stopped = await bounded<boolean | void>(operation, SPEECH_STOP_TIMEOUT_MS, '停止语音超时');
      if (stopped === false) throw new Error('语音引擎未停止');
    } catch (error) {
      logger.warn(`[Feedback] 停止语音失败(${reason}):`, error);
      resetEngine();
    } finally {
      speechReadyAt = Math.max(speechReadyAt, playbackTime() + stopSettleMs);
      stopSettleMs = 0;
      stopping = false;
    }
  });
  return speechResetPromise;
};

const clearScanSuccessQueue = () => {
  clearTimeout(activeScanSuccess?.watchdog);
  activeScanSuccess?.settle();
  pendingScanSuccess?.settle();
  activeScanSuccess = null;
  pendingScanSuccess = null;
};

const resetSpeechSession = (
  reason: string,
  settleMs = SPEECH_STOP_SETTLE_MS
): Promise<void> => {
  clearScanSuccessQueue();
  return isWebPlatform ? Promise.resolve() : queueSpeechStop(reason, settleMs);
};

const warmupSpeechEngine = (reason: string): Promise<void> => {
  if (isWebPlatform || !soundEnabled) {
    return Promise.resolve();
  }

  if (!speechWarmupPromise) {
    const revision = engineRevision;
    speechWarmupPromise = Promise.resolve().then(async () => {
      const operation = androidSpeech ? androidSpeech.warmup() : Speech.getAvailableVoicesAsync();
      const ready = await bounded<boolean | Speech.Voice[]>(operation, WARMUP_TIMEOUT_MS, '语音预热超时');
      if (ready === false) throw new Error('语音引擎初始化失败');
    }).catch(error => {
      if (revision !== engineRevision) return;
      resetEngine();
      logger.warn(`[Feedback] 预热语音引擎失败(${reason}):`, error);
    });
  }

  return speechWarmupPromise;
};

const cancelSpeechSession = (
  reason: string,
  settleMs = SPEECH_STOP_SETTLE_MS
): Promise<void> => {
  if (reason !== 'priority') feedbackLifecycle += 1;
  speechSessionGeneration += 1;
  for (const playback of [...protectedQueue]) playback.finish();
  return resetSpeechSession(reason, settleMs);
};

// 从请求登记开始占位，直到原生结束回调。调用方的 2.5 秒超时不等于播报结束。
const protectPlayback = (kind: ProtectedSpeech['kind']): ProtectedSpeech => {
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const playback: ProtectedSpeech = {
    kind,
    finished,
    finish: () => {
      const index = protectedQueue.indexOf(playback);
      if (index >= 0) protectedQueue.splice(index, 1);
      resolveFinished();
    },
  };
  protectedQueue.push(playback);
  return playback;
};

// 打印回执可能晚于静音、离开前台或清理操作。重新开启声音也不补播旧回执。
export function captureFeedbackLifecycle() {
  const at = feedbackLifecycle;
  const enabled = soundEnabled && (!AppState.currentState || AppState.currentState === 'active');
  return () => enabled && soundEnabled && at === feedbackLifecycle;
}

/**
 * 初始化声音开关状态
 */
export async function initSoundSetting() {
  const revision = ++soundSettingRevision;
  try {
    if (pendingSoundWrite) await pendingSoundWrite;
    if (revision !== soundSettingRevision) return;
    const value = await getPortableSetting(STORAGE_KEYS.SOUND_ENABLED);
    if (revision !== soundSettingRevision) return;
    const enabled = value !== 'false';
    savedSoundEnabled = enabled;
    const shouldStopSpeech = soundEnabled && !enabled && !isWebPlatform;
    publishSoundSetting(enabled);
    if (shouldStopSpeech) void cancelSpeechSession('sound-disabled');
    logger.log('[Feedback] 声音开关状态:', soundEnabled);
    if (soundEnabled) {
      void warmupSpeechEngine('sound-setting');
    }
  } catch (error) {
    if (revision !== soundSettingRevision) return;
    logger.warn('[Feedback] 读取声音开关失败，沿用当前设置', error);
    if (soundEnabled) void warmupSpeechEngine('sound-setting-fallback');
  }
}

/**
 * 设置声音开关状态（设置页面调用）
 */
export function setSoundEnabled(enabled: boolean, onSaveError?: () => void): Promise<void> {
  soundSettingRevision += 1;
  publishSoundSetting(enabled);
  if (!enabled && !isWebPlatform) {
    void cancelSpeechSession('sound-disabled');
  }
  logger.log('[Feedback] 设置声音开关:', enabled);
  // 快速连续切换时按点击顺序落盘，只有最后一次失败才回退界面。
  const write: Promise<void> = (pendingSoundWrite || Promise.resolve()).then(async () => {
    try {
      await setPortableSetting(STORAGE_KEYS.SOUND_ENABLED, String(enabled));
      savedSoundEnabled = enabled;
    } catch (error) {
      logger.warn('[Feedback] 保存声音开关失败', error);
      if (pendingSoundWrite === write) {
        publishSoundSetting(savedSoundEnabled);
        if (!savedSoundEnabled && !isWebPlatform) void cancelSpeechSession('sound-disabled');
        onSaveError?.();
      }
    }
  }).finally(() => {
    if (pendingSoundWrite === write) pendingSoundWrite = null;
  });
  pendingSoundWrite = write;
  return write;
}

/**
 * 获取声音开关状态
 */
export function isSoundEnabled(): boolean {
  return soundEnabled;
}

/**
 * 播放中文语音
 */
async function speakChinese(
  text: SpeechText,
  mode: SpeechMode = 'enqueue',
  isOrderCompletion = false,
  scanSuccess?: { request: ScanSuccessSpeech; onFinished: () => void },
  rate = 1.0
) {
  let submitted = false;
  let playbackFinished = false;
  let callbackTimer: ReturnType<typeof setTimeout> | undefined;
  const isPlaybackCurrent = () => !scanSuccess ||
    (activeScanSuccess === scanSuccess.request && scanSuccess.request.generation === speechSessionGeneration);
  const notifyPlaybackFinished = () => {
    if (playbackFinished) return;
    playbackFinished = true;
    clearTimeout(callbackTimer);
    scanSuccess?.onFinished();
  };
  if (!soundEnabled) {
    logger.log('[Feedback] 声音已关闭，跳过语音');
    notifyPlaybackFinished();
    return;
  }

  if (isWebPlatform) {
    logger.log('[Feedback] Web 预览跳过语音:', text);
    notifyPlaybackFinished();
    return;
  }

  if (typeof text === 'string' && !text.trim()) {
    notifyPlaybackFinished();
    return;
  }

  // 同一次完成提示后连续切单，仅保留最后一张单的载入提示。已保存的整单结果不能合并。
  const isNotice = mode === 'order-ready';
  const isResult = mode === 'order-result';
  const tail = protectedQueue[protectedQueue.length - 1];
  if (isNotice && tail?.kind === 'notice' && protectedQueue.length > 1) tail.finish();
  const last = protectedQueue[protectedQueue.length - 1];
  const preceding = mode === 'urgent' ? undefined
    : isNotice && last?.kind === 'notice' ? undefined
    : mode === 'replace' && !protectedQueue.some(entry => entry.kind === 'urgent') ? undefined
    : last;
  const replacementRequest = preceding && mode === 'replace' ? ++latestReplacementRequest : null;
  const replacesSuccess = isNotice || isResult || mode === 'replace';
  if (preceding && replacesSuccess) clearScanSuccessQueue();
  const shouldReplace = mode === 'urgent' || (!preceding && replacesSuccess);
  const resetPromise = shouldReplace ? cancelSpeechSession('priority') : speechResetPromise;
  const generation = speechSessionGeneration;
  const guard = mode === 'urgent' ? protectPlayback('urgent')
    : isNotice ? protectPlayback(isOrderCompletion && !preceding ? 'completion' : 'notice')
    : isResult || isOrderCompletion ? protectPlayback('completion') : null;
  const current = () => soundEnabled && (!AppState.currentState || AppState.currentState === 'active') &&
    generation === speechSessionGeneration && isPlaybackCurrent() &&
    (!guard || protectedQueue.includes(guard)) &&
    (replacementRequest === null || replacementRequest === latestReplacementRequest);
  try {
    await resetPromise;
    if (preceding) await preceding.finished;
    if (!current()) return;
    if (guard && isOrderCompletion) guard.kind = 'completion';
    const warmup = warmupSpeechEngine('before-speak');
    if (typeof text !== 'string') await text.ready;
    await warmup;
    // Recovery can queue a stop while another utterance is waiting to speak.
    for (;;) {
      const pendingStop = speechResetPromise;
      await pendingStop;
      await waitForSpeechReady();
      if (pendingStop === speechResetPromise) break;
    }
    if (!current()) return;
    const normalizedText = (typeof text === 'string' ? text : text.read())?.trim();
    if (!normalizedText) return;

    await new Promise<void>((resolve) => {
      let settled = false;
      const resolveOnce = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeoutId);
        resolve();
      };
      const finishPlayback = () => {
        if (playbackFinished) return;
        guard?.finish();
        notifyPlaybackFinished();
        resolveOnce();
      };
      const timeoutId = setTimeout(resolveOnce, SPEECH_FINISH_TIMEOUT_MS);

      let revision = engineRevision;
      const ownsEngine = () => !playbackFinished && current() && revision === engineRevision;
      const onError = (error: unknown) => {
        if (ownsEngine()) {
          logger.error('播放语音失败:', error);
          resetEngine();
          speechReadyAt = Math.max(speechReadyAt, playbackTime() + SPEECH_RESUME_SETTLE_MS);
        }
        finishPlayback();
      };
      const onStart = () => {
        if (ownsEngine()) lastSpeechStartedAt = playbackTime();
      };

      // 只计算提交后的时间。调用方提前返回，不能释放仍在播放的整单提示。
      callbackTimer = setTimeout(() => {
        if (ownsEngine()) {
          logger.warn('[Feedback] 未收到语音结束回执，恢复播报队列');
          resetEngine();
          // 旧版通道没有 reset，先停止旧播放再交接给下一句。
          if (!androidSpeech && scanSuccess) void queueSpeechStop('scan-success-timeout', SPEECH_RESUME_SETTLE_MS);
        }
        finishPlayback();
      }, scanSuccess ? SCAN_SUCCESS_PLAYBACK_TIMEOUT_MS : PLAYBACK_CALLBACK_TIMEOUT_MS);
      if (scanSuccess) scanSuccess.request.watchdog = callbackTimer;

      if (androidSpeech) {
        const submit = async () => {
          onStart();
          let status = await androidSpeech.speak(normalizedText, rate);
          // 只有明确未被系统接收时才在新连接重试一次。超时或播放中报错不重播。
          if (status === 'rejected' && ownsEngine()) {
            resetEngine();
            revision = engineRevision;
            status = await androidSpeech.speak(normalizedText, rate);
          }
          if (status === 'done' || status === 'stopped') finishPlayback();
          else onError(new Error('Android 语音服务未完成播报'));
        };
        void submit().catch(onError);
      } else {
        Speech.speak(normalizedText, {
          language: 'zh-CN', pitch: 1.0, rate, onStart, onDone: finishPlayback, onStopped: finishPlayback, onError,
        });
      }
      submitted = true;
    });

    if (generation === speechSessionGeneration) {
      logger.log('[Feedback] 播放语音:', normalizedText);
    }
  } catch (error) {
    logger.error('播放语音失败:', error);
    if (generation === speechSessionGeneration) {
      resetEngine();
      await resetSpeechSession('speak-error', SPEECH_RESUME_SETTLE_MS);
      await warmupSpeechEngine('speak-error');
    }
    notifyPlaybackFinished();
  } finally {
    // A cancelled preparation never reached the native queue. A submitted
    // utterance keeps its slot even after the caller's 2.5-second wait expires.
    if (!submitted) {
      guard?.finish();
      notifyPlaybackFinished();
    }
  }
}

const createScanSuccessSpeech = (text: string): ScanSuccessSpeech => {
  let resolve!: () => void;
  const response = new Promise<void>(done => { resolve = done; });
  const timer = setTimeout(() => resolve(), SPEECH_FINISH_TIMEOUT_MS);
  return {
    text,
    generation: speechSessionGeneration,
    response,
    settle: () => { clearTimeout(timer); resolve(); },
  };
};

const playScanSuccess = (request: ScanSuccessSpeech) => {
  activeScanSuccess = request;
  const finished = () => {
    request.settle();
    // A late/double native callback cannot release a newer playback slot.
    if (activeScanSuccess !== request) return;
    activeScanSuccess = null;
    const pending = pendingScanSuccess;
    pendingScanSuccess = null;
    if (!pending) return;
    if (!soundEnabled || pending.generation !== speechSessionGeneration) {
      pending.settle();
      return;
    }
    playScanSuccess(pending);
  };
  void speakChinese(request.text, 'enqueue', false, { request, onFinished: finished },
    SCAN_SUCCESS_RATE).then(request.settle);
};

const queueScanSuccess = (text: string): Promise<void> => {
  if (!soundEnabled || isWebPlatform) return Promise.resolve();
  if (activeScanSuccess) {
    // Reserve one shared pending utterance, including during slow TTS warmup.
    // Further saved packs still vibrate individually without growing the queue.
    pendingScanSuccess ??= createScanSuccessSpeech(text);
    return pendingScanSuccess.response;
  }
  const request = createScanSuccessSpeech(text);
  playScanSuccess(request);
  return request.response;
};

// 仅供 feedback.ts 调用。业务页面不直接控制语音队列或振动。
export async function playFeedback(
  text: SpeechText | null,
  haptic: 'Success' | 'Warning' | 'Error' | null,
  mode: SpeechMode = 'enqueue',
  isOrderCompletion = false,
): Promise<void> {
  if (AppState.currentState && AppState.currentState !== 'active') return;
  // 先登记语音，振动与播报互不阻塞。静音只关闭语音。
  const speech = !text ? undefined : mode === 'scan-success' && typeof text === 'string' ? queueScanSuccess(text)
    : speakChinese(text, mode, isOrderCompletion);
  if (haptic) {
    try {
      await performNotificationHaptic(Haptics.NotificationFeedbackType[haptic]);
    } catch (error) {
      logger.error('[Feedback] 震动失败:', error);
    }
  }
  await speech;
}

/**
 * 清理语音资源
 */
export function cleanupSounds() {
  if (isWebPlatform) {
    return;
  }

  void cancelSpeechSession('cleanup');
}

export async function pauseFeedbackForAppInactive() {
  await cancelSpeechSession('app-inactive', SPEECH_RESUME_SETTLE_MS);
}

export async function resumeFeedbackAfterAppActive() {
  try {
    await initSoundSetting();
  } catch (error) {
    logger.warn('[Feedback] 恢复声音设置失败:', error);
  }

  speechReadyAt = Math.max(speechReadyAt, playbackTime() + SPEECH_STOP_SETTLE_MS);
  void warmupSpeechEngine('app-active');
}
