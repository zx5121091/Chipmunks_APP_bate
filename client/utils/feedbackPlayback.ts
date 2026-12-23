/**
 * 全局语音与振动的播放队列。业务文案和优先级统一放在 feedback.ts。
 */

import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { getPortableSetting, setPortableSetting } from './portableSettings';
import { AppState, Platform } from 'react-native';
import { STORAGE_KEYS } from '@/constants/config';
import { logger } from './logger';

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
let speechReadyAt = 0;
let lastSpeechStartedAt = 0;
let speechWarmupPromise: Promise<void> | null = null;
let speechResetPromise: Promise<void> = Promise.resolve();
let latestOrderReadyRequest = 0;
let latestReplacementRequest = 0;
type SpeechMode = 'enqueue' | 'replace' | 'order-ready' | 'scan-success' | 'urgent';
type ProtectedSpeech = { kind: 'urgent' | 'completion'; finished: Promise<void>; finish: () => void };
let protectedSpeech: ProtectedSpeech | null = null;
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

const waitForSpeechReady = async (): Promise<void> => {
  const waitMs = speechReadyAt - Date.now();
  if (waitMs > 0) {
    await delay(waitMs);
  }

  const sinceLastSpeech = Date.now() - lastSpeechStartedAt;
  if (sinceLastSpeech < SPEECH_MIN_INTERVAL_MS) {
    await delay(SPEECH_MIN_INTERVAL_MS - sinceLastSpeech);
  }
};

const queueSpeechStop = (reason: string, settleMs: number): Promise<void> => {
  // 串行停止，避免较早的异步 stop 在新提示开始后才返回。
  speechResetPromise = speechResetPromise.then(async () => {
    try {
      await Speech.stop();
    } catch (error) {
      logger.warn(`[Feedback] 停止语音失败(${reason}):`, error);
    }

    speechReadyAt = Math.max(speechReadyAt, Date.now() + settleMs);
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
    // Native voice discovery is just a warmup. A lost callback must not block future speech.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('语音预热超时')), WARMUP_TIMEOUT_MS);
    });
    speechWarmupPromise = Promise.race([Promise.resolve().then(() => Speech.getAvailableVoicesAsync()), timeout])
      .then(() => undefined)
      .catch((error) => {
        speechWarmupPromise = null;
        logger.warn(`[Feedback] 预热语音引擎失败(${reason}):`, error);
      })
      .finally(() => clearTimeout(timer));
  }

  return speechWarmupPromise;
};

const cancelSpeechSession = (
  reason: string,
  settleMs = SPEECH_STOP_SETTLE_MS
): Promise<void> => {
  speechSessionGeneration += 1;
  protectedSpeech?.finish();
  return resetSpeechSession(reason, settleMs);
};

const protectPlayback = (kind: ProtectedSpeech['kind']): ProtectedSpeech => {
  // 以原生结束回调为准，不能把反馈 Promise 的 2.5 秒超时当成语音播放结束。
  protectedSpeech?.finish();
  let resolveFinished!: () => void;
  const finished = new Promise<void>((resolve) => { resolveFinished = resolve; });
  const playback: ProtectedSpeech = {
    kind,
    finished,
    finish: () => {
      clearTimeout(timeout);
      if (protectedSpeech === playback) protectedSpeech = null;
      resolveFinished();
    },
  };
  // 原生回调丢失时解除等待；接续提示仍采用 enqueue，不会主动截断正在播放的语音。
  const timeout = setTimeout(playback.finish, PLAYBACK_CALLBACK_TIMEOUT_MS);
  protectedSpeech = playback;
  return playback;
};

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
  text: string,
  mode: SpeechMode = 'enqueue',
  isOrderCompletion = false,
  scanSuccess?: { request: ScanSuccessSpeech; onFinished: () => void },
  rate = 1.0
) {
  let submitted = false;
  let playbackFinished = false;
  const isPlaybackCurrent = () => !scanSuccess ||
    (activeScanSuccess === scanSuccess.request && scanSuccess.request.generation === speechSessionGeneration);
  const notifyPlaybackFinished = () => {
    if (playbackFinished) return;
    playbackFinished = true;
    clearTimeout(scanSuccess?.request.watchdog);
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

  const normalizedText = text.trim();
  if (!normalizedText) {
    notifyPlaybackFinished();
    return;
  }

  const orderReadyRequest = mode === 'order-ready' ? ++latestOrderReadyRequest : null;
  // 拒收/未保存从发出请求就受保护，避免下一包成功或完成提示抢先。新的异常仍可打断。
  // 已经起播的完成提示只需防止下一单的载入提示打断。
  const preceding = mode !== 'urgent' && (protectedSpeech?.kind === 'urgent' || mode === 'order-ready')
    ? protectedSpeech : null;
  // 等待异常说完时也要替换过期的结果，避免保存后再补播「成功」和「请确认入库」。
  const replacementRequest = preceding && mode === 'replace' ? ++latestReplacementRequest : null;
  if (replacementRequest !== null) clearScanSuccessQueue();
  const shouldReplace = mode === 'urgent' || (!preceding && (mode === 'replace' || mode === 'order-ready'));
  const resetPromise = shouldReplace
    ? cancelSpeechSession(`priority:${normalizedText}`)
    : speechResetPromise;
  const generation = speechSessionGeneration;
  const urgent = mode === 'urgent' ? protectPlayback('urgent') : null;
  try {
    await resetPromise;
    if (preceding) {
      await preceding.finished;
      if (orderReadyRequest !== null && orderReadyRequest !== latestOrderReadyRequest) return;
      if (replacementRequest !== null && replacementRequest !== latestReplacementRequest) return;
    }
    if (!soundEnabled || generation !== speechSessionGeneration || !isPlaybackCurrent()) {
      return;
    }

    await warmupSpeechEngine('before-speak');
    // Recovery can queue a stop while another utterance is waiting to speak.
    for (;;) {
      const pendingStop = speechResetPromise;
      await pendingStop;
      await waitForSpeechReady();
      if (pendingStop === speechResetPromise) break;
    }
    if (!soundEnabled || generation !== speechSessionGeneration || !isPlaybackCurrent()) {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      let completionPlayback: ProtectedSpeech | null = null;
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
        completionPlayback?.finish();
        urgent?.finish();
        notifyPlaybackFinished();
        resolveOnce();
      };
      const timeoutId = setTimeout(resolveOnce, SPEECH_FINISH_TIMEOUT_MS);

      if (scanSuccess) {
        const recoverScanSuccess = async () => {
          // Native stop is global. Let an already-playing order completion finish first.
          if (protectedSpeech) await protectedSpeech.finished;
          if (playbackFinished || !isPlaybackCurrent()) return;
          logger.warn('[Feedback] 成功语音结束回调超时，恢复播报队列');
          // Queue the native stop before handing the slot to a pending success.
          void queueSpeechStop('scan-success-timeout', SPEECH_RESUME_SETTLE_MS);
          finishPlayback();
        };
        scanSuccess.request.watchdog = setTimeout(() => { void recoverScanSuccess(); }, SCAN_SUCCESS_PLAYBACK_TIMEOUT_MS);
      }
      Speech.speak(normalizedText, {
        language: 'zh-CN',
        pitch: 1.0,
        rate,
        onStart: () => {
          if (!playbackFinished && isPlaybackCurrent() && generation === speechSessionGeneration) {
            lastSpeechStartedAt = Date.now();
            if (isOrderCompletion) completionPlayback = protectPlayback('completion');
          }
        },
        onDone: finishPlayback,
        onStopped: finishPlayback,
        onError: (error) => {
          if (playbackFinished) return;
          logger.error('播放语音失败:', error);
          speechReadyAt = Math.max(speechReadyAt, Date.now() + SPEECH_RESUME_SETTLE_MS);
          finishPlayback();
        },
      });
      submitted = true;
    });

    if (generation === speechSessionGeneration) {
      logger.log('[Feedback] 播放语音:', normalizedText);
    }
  } catch (error) {
    logger.error('播放语音失败:', error);
    if (generation === speechSessionGeneration) {
      await resetSpeechSession('speak-error', SPEECH_RESUME_SETTLE_MS);
      await warmupSpeechEngine('speak-error');
    }
    notifyPlaybackFinished();
  } finally {
    // A cancelled preparation never reached the native queue. A submitted
    // utterance keeps its slot even after the caller's 2.5-second wait expires.
    if (!submitted) {
      urgent?.finish();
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
  text: string | null,
  haptic: 'Success' | 'Warning' | 'Error' | null,
  mode: SpeechMode = 'enqueue',
  isOrderCompletion = false,
): Promise<void> {
  if (AppState.currentState && AppState.currentState !== 'active') return;
  // 先登记语音，振动与播报互不阻塞。静音只关闭语音。
  const speech = !text ? undefined : mode === 'scan-success' ? queueScanSuccess(text)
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

  speechReadyAt = Math.max(speechReadyAt, Date.now() + SPEECH_STOP_SETTLE_MS);
  void warmupSpeechEngine('app-active');
}
