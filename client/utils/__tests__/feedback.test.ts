import * as Haptics from 'expo-haptics';
import * as Speech from 'expo-speech';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  feedbackAccountSwitched,
  feedbackInboundStart,
  feedbackInboundComplete,
  feedbackSuccess,
  feedbackQuerySuccess,
  feedbackQueryFailed,
  feedbackNotBound,
  feedbackClear,
  feedbackClearFailed,
  feedbackUnpackRequired,
  feedbackUnpackComplete,
  feedbackOutboundOrderComplete,
  feedbackOutboundOrderReady,
  feedbackSalesReturnOrderReady,
  feedbackSalesReturnSaved,
  feedbackError,
  feedbackWarning,
  feedbackPrintResult,
  feedbackBackupResult,
  feedbackQuantityUpdated,
  feedbackSyncComplete,
  feedbackDeleted,
  setSoundEnabled,
  initSoundSetting,
  isSoundEnabled,
  subscribeSoundSetting,
} from '@/utils/feedback';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn(() => null) }));

jest.mock('expo-haptics', () => ({
  AndroidHaptics: {
    Confirm: 'confirm',
    Context_Click: 'context-click',
    Reject: 'reject',
  },
  NotificationFeedbackType: {
    Error: 'error',
    Success: 'success',
    Warning: 'warning',
  },
  notificationAsync: jest.fn(async () => undefined),
  performAndroidHapticsAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-speech', () => ({
  getAvailableVoicesAsync: jest.fn(async () => []),
  speak: jest.fn((_text: string, options?: Record<string, () => void>) => {
    options?.onStart?.();
    options?.onDone?.();
  }),
  stop: jest.fn(async () => undefined),
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => 'true'),
  setItem: jest.fn(async () => undefined),
}));
jest.mock('@/utils/portableSettings', () => {
  const storage = require('@react-native-async-storage/async-storage');
  return {
    getPortableSetting: (key: string) => storage.getItem(key),
    setPortableSetting: (key: string, value: string) => storage.setItem(key, value),
  };
});

const initialState = AppState.currentState;
beforeAll(() => { AppState.currentState = 'active'; });
afterAll(() => { AppState.currentState = initialState; });

describe('feedback speech scheduling', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await setSoundEnabled(true);
    jest.clearAllMocks();
  });

  it('keeps a manual toggle when an earlier settings read finishes later', async () => {
    let finish!: (value: string) => void;
    jest.mocked(AsyncStorage.getItem).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const subscriber = jest.fn();
    const unsubscribe = subscribeSoundSetting(subscriber);
    try {
      const loading = initSoundSetting();
      setSoundEnabled(false);
      finish('true');
      await loading;
      expect(isSoundEnabled()).toBe(false);
      expect(subscriber).toHaveBeenCalledTimes(1);
      expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
    } finally { unsubscribe(); }
  });

  it('retains a muted setting after a storage read failure', async () => {
    setSoundEnabled(false);
    jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(Error('unavailable'));
    await initSoundSetting();
    expect(isSoundEnabled()).toBe(false);
  });

  it('restores the last saved setting and reports the latest failed toggle', async () => {
    const report = jest.fn();
    await setSoundEnabled(false);
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(Error('storage full'));
    const saving = setSoundEnabled(true, report);
    expect(isSoundEnabled()).toBe(true);
    await saving;
    expect(isSoundEnabled()).toBe(false);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('serializes rapid toggles and prevents a superseded failure from undoing the final choice', async () => {
    const slow = deferred<void>();
    const report = jest.fn();
    jest.mocked(AsyncStorage.setItem).mockReturnValueOnce(slow.promise);
    const first = setSoundEnabled(false, report);
    const second = setSoundEnabled(true, report);
    const last = setSoundEnabled(false, report);
    await Promise.resolve();
    expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
    slow.reject(Error('write failed'));
    await Promise.all([first, second, last]);
    expect(jest.mocked(AsyncStorage.setItem).mock.calls.map(([, value]) => value)).toEqual(['false', 'true', 'false']);
    expect(isSoundEnabled()).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });

  it('keeps normal scan speech smooth and replaces it for inbound navigation', async () => {
    await feedbackSuccess();

    expect(Speech.stop).not.toHaveBeenCalled();
    expect(Speech.speak).toHaveBeenCalledWith(
      '成功',
      expect.objectContaining({
        language: 'zh-CN',
        pitch: 1,
        rate: 1.3,
      })
    );

    await feedbackSuccess();
    expect(Speech.speak).toHaveBeenCalledTimes(2);

    await feedbackInboundStart();

    expect(Speech.stop).toHaveBeenCalledTimes(1);
    expect(Speech.speak).toHaveBeenLastCalledWith(
      '开始入库',
      expect.objectContaining({
        language: 'zh-CN',
        rate: 1,
      })
    );
    expect(
      (Haptics.performAndroidHapticsAsync as jest.Mock).mock.calls.length +
        (Haptics.notificationAsync as jest.Mock).mock.calls.length
    ).toBeGreaterThan(0);
  });

  it('speaks each query success and the specific query and clear outcomes', async () => {
    await feedbackQuerySuccess();
    await feedbackQuerySuccess();
    expect(Speech.speak).toHaveBeenCalledTimes(2);
    expect(Speech.stop).not.toHaveBeenCalled();
    await feedbackNotBound();
    await feedbackQueryFailed();
    await feedbackClear();
    await feedbackClearFailed();
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '查询成功', '查询成功', '未绑定', '查询失败', '已清空', '清空失败',
    ]);
    expect(jest.mocked(Speech.speak).mock.calls.map(([, options]) => options?.rate)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('prioritizes each unpack stage over ordinary scan feedback', async () => {
    await feedbackSuccess();
    await feedbackUnpackRequired();
    await feedbackUnpackComplete('partial', Promise.resolve('ok'), () => true);
    await feedbackUnpackRequired();
    await feedbackUnpackComplete('partial', Promise.resolve('ok'), () => true);
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '成功', '需要拆包', '拆包完成', '需要拆包', '拆包完成',
    ]);
    expect(Speech.stop).toHaveBeenCalledTimes(4);
  });

  it('distinguishes inbound rechecks, pending partial sync and already saved orders', async () => {
    await feedbackWarning('inboundNoLongerComplete');
    await feedbackWarning('inboundPartialPendingSync');
    await feedbackError('orderComplete');
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '入库单有变，尚未扫齐', '部分入库已保存，待同步', '本单已入库，无需重扫',
    ]);
  });

  it('announces a completed outbound order with one clear priority message', async () => {
    await feedbackOutboundOrderComplete();
    await feedbackUnpackComplete('complete', Promise.resolve('ok'), () => true);

    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '本单已扫齐，可扫下一单',
      '拆包完成，本单已扫齐',
    ]);
    expect(Speech.stop).toHaveBeenCalledTimes(2);
  });

  it('distinguishes restored order states', async () => {
    await feedbackOutboundOrderReady('loaded');
    await feedbackOutboundOrderReady('switched');
    await feedbackOutboundOrderReady('current');
    await feedbackOutboundOrderReady('complete');
    await feedbackOutboundOrderReady('switchedComplete');
    await feedbackSalesReturnOrderReady('switchedComplete');
    await feedbackOutboundOrderReady('verifying');

    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '订单已载入', '已切换订单', '当前订单，请继续扫码', '该订单已完成',
      '该订单已完成，无需重扫', '该退货单已收齐，无需重扫', '订单正在核验，请稍候',
    ]);
    expect(Speech.stop).toHaveBeenCalledTimes(7);
  });

  it('keeps waiting tactile and distinguishes a rejected scan from a draft with an unknown outcome', async () => {
    await feedbackWarning('busy');
    expect(Speech.speak).not.toHaveBeenCalled();
    expect(Speech.stop).not.toHaveBeenCalled();

    await feedbackError('notReceived');
    await feedbackWarning('draftUnconfirmed');
    await feedbackError('wrongAccount');
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '未接收，请重扫', '暂存异常，请核对', '不在当前账套',
    ]);
    expect(Speech.stop).toHaveBeenCalledTimes(3);
  });

  it('speaks the order status and archive warehouse as a single utterance', async () => {
    await feedbackOutboundOrderReady('loaded', '苏州仓库');
    await feedbackOutboundOrderReady('switched', 'B仓');
    await feedbackSalesReturnOrderReady('complete', 'B仓');

    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '订单已载入，苏州仓库', '已切换订单，B仓', '该退货单已收齐，B仓',
    ]);
  });

  it('uses dedicated return messages and announces a completed save only once', async () => {
    await feedbackSalesReturnOrderReady('loaded');
    await feedbackSalesReturnOrderReady('switched');
    await feedbackSalesReturnOrderReady('current');
    await feedbackSalesReturnOrderReady('complete');
    await feedbackSalesReturnSaved();
    await feedbackSalesReturnSaved(true);
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '销售退货单已载入', '已切换退货单', '当前退货单，请继续扫码', '该退货单已收齐',
      '成功', '本单退货已收齐',
    ]);
    expect(jest.mocked(Speech.speak).mock.calls.map(([, options]) => options?.rate)).toEqual([1, 1, 1, 1, 1.3, 1]);
    expect(Speech.stop).toHaveBeenCalledTimes(5);
  });

  it('speaks only the selected account name, respects mute and adds no vibration', async () => {
    await feedbackAccountSwitched('上海花栗鼠');
    await feedbackAccountSwitched('无锡笃能');
    await setSoundEnabled(false);
    await feedbackAccountSwitched('上海花栗鼠');
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual(['上海花栗鼠', '无锡笃能']);
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
    expect(Haptics.performAndroidHapticsAsync).not.toHaveBeenCalled();
  });

  it('drops an outdated account name when the user immediately switches back', async () => {
    await Promise.all([feedbackAccountSwitched('无锡笃能'), feedbackAccountSwitched('上海花栗鼠')]);
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual(['上海花栗鼠']);
  });

  it('respects the sound switch for query, clear and unpack announcements', async () => {
    setSoundEnabled(false);
    await feedbackQuerySuccess();
    await feedbackQueryFailed();
    await feedbackClear();
    await feedbackClearFailed();
    await feedbackUnpackRequired();
    await feedbackUnpackComplete('partial', Promise.resolve('ok'), () => true);
    await feedbackOutboundOrderComplete();
    await feedbackOutboundOrderReady('complete');
    await feedbackSalesReturnOrderReady('complete');
    await feedbackSalesReturnSaved(true);
    await feedbackError('saveFailed');
    await feedbackWarning('scanOrderFirst');
    expect(Speech.speak).not.toHaveBeenCalled();
  });

  it('uses the same switch for record, sync, print and backup outcomes', async () => {
    setSoundEnabled(false);
    await feedbackQuantityUpdated();
    await feedbackPrintResult('failed');
    await feedbackBackupResult('uploaded');
    await feedbackSyncComplete();
    await feedbackDeleted();
    expect(Speech.speak).not.toHaveBeenCalled();

    setSoundEnabled(true);
    await feedbackQuantityUpdated();
    await feedbackDeleted();
    await feedbackWarning('savedPendingSync');
    await feedbackSyncComplete();
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '已修改', '已删除', '已保存，待同步', '已同步',
    ]);
  });

  it('only announces what the label and backup receipts establish', async () => {
    for (const status of ['submitted', 'partial', 'pending', 'replacement', 'failed'] as const) {
      await feedbackPrintResult(status);
    }
    for (const status of ['localOnly', 'uploaded', 'failed'] as const) await feedbackBackupResult(status);
    expect(jest.mocked(Speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '已提交', '部分标签待处理', '提交结果待核对', '已提交，换贴后请确认', '提交失败',
      '本机已备份，服务器备份未确认', '已备份到服务器', '备份失败',
    ]);
  });
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};

describe('feedback with delayed native operations', () => {
  let feedback: typeof import('@/utils/feedback');
  let speech: typeof import('expo-speech');
  let haptics: typeof import('expo-haptics');

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    require('react-native').AppState.currentState = 'active';
    feedback = require('@/utils/feedback');
    speech = require('expo-speech');
    haptics = require('expo-haptics');
    feedback.setSoundEnabled(true);
  });

  afterEach(async () => {
    await jest.runAllTimersAsync();
    jest.useRealTimers();
  });

  it.each(['outbound', 'return'] as const)(
    'reserves the %s completion before native start, then speaks the switch before a saved pack',
    async direction => {
      const calls: Parameters<typeof speech.speak>[1][] = [];
      jest.mocked(speech.speak).mockImplementation((_text, options) => { calls.push(options); });
      const said = () => jest.mocked(speech.speak).mock.calls.map(([text]) => text);
      const first = direction === 'outbound' ? feedback.feedbackOutboundOrderComplete() : feedback.feedbackSalesReturnSaved(true);
      const firstText = direction === 'outbound' ? '本单已扫齐，可扫下一单' : '本单退货已收齐';
      const switched = feedback.feedbackOutboundOrderReady('switched');
      const pack = feedback.feedbackSuccess();
      await jest.advanceTimersByTimeAsync(300);
      expect(said()).toEqual([firstText]);
      calls[0]?.onStart?.();
      await jest.advanceTimersByTimeAsync(3000);
      expect(said()).toEqual([firstText]);
      calls[0]?.onDone?.();
      await jest.advanceTimersByTimeAsync(300);
      expect(said()).toEqual([firstText, '已切换订单']);
      calls[1]?.onStart?.();
      calls[1]?.onDone?.();
      await jest.advanceTimersByTimeAsync(300);
      expect(said()).toEqual([firstText, '已切换订单', '成功']);
      calls[2]?.onDone?.();
      expect(speech.stop).toHaveBeenCalledTimes(1);
      await Promise.all([first, switched, pack]);
    }
  );

  it('keeps two consecutive one-pack orders distinct before the first utterance starts', async () => {
    const first = feedback.feedbackOutboundOrderComplete();
    const next = feedback.feedbackOutboundOrderReady('switched');
    const last = feedback.feedbackOutboundOrderComplete();
    await jest.runAllTimersAsync();
    await Promise.all([first, next, last]);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '本单已扫齐，可扫下一单', '已切换订单', '本单已扫齐，可扫下一单',
    ]);
  });

  it.each([
    ['complete', 'ok', '拆包完成，本单已扫齐'],
    ['complete', 'pending', '本单已扫齐，标签待处理'],
    ['partial', 'ok', '拆包完成'],
    ['partial', 'pending', '拆包已保存，标签待处理'],
    ['review', 'ok', '拆包已保存，请查看提示'],
    ['review', 'pending', '拆包已保存，标签待处理，请核对'],
  ] as const)('merges the %s split with an early %s receipt into exactly one result', async (state, result, expected) => {
    const response = deferred<'ok' | 'pending'>();
    const split = feedback.feedbackUnpackComplete(state, response.promise, () => true);
    await jest.advanceTimersByTimeAsync(200);
    response.resolve(result);
    await jest.advanceTimersByTimeAsync(800);
    await split;
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([expected]);
  });

  it('combines a pending label received while the unpack prompt is still playing', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    void feedback.feedbackUnpackRequired();
    await jest.advanceTimersByTimeAsync(250);
    const receipt = deferred<'pending'>();
    void feedback.feedbackUnpackComplete('complete', receipt.promise, () => true);
    await jest.advanceTimersByTimeAsync(650);
    receipt.resolve('pending');
    await jest.advanceTimersByTimeAsync(100);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    done[0]();
    await jest.advanceTimersByTimeAsync(250);
    done[1]();
    await jest.advanceTimersByTimeAsync(500);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '需要拆包', '本单已扫齐，标签待处理',
    ]);
  });

  it('finishes the one-pack split before a late print warning and does not repeat the saved status', async () => {
    const calls: Parameters<typeof speech.speak>[1][] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => { options?.onStart?.(); calls.push(options); });
    const response = deferred<'ok' | 'pending'>();
    const split = feedback.feedbackUnpackComplete('complete', response.promise, () => true);
    await jest.advanceTimersByTimeAsync(650);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    response.resolve('pending');
    await jest.advanceTimersByTimeAsync(300);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    calls[0]?.onDone?.();
    await jest.advanceTimersByTimeAsync(300);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['拆包完成，本单已扫齐', '标签待处理']);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    calls[1]?.onDone?.();
    await split;
  });

  it('does not announce an old success when its vibration finishes after a new error', async () => {
    const vibration = deferred<void>();
    jest.mocked(haptics.notificationAsync).mockImplementationOnce(() => vibration.promise);
    jest.mocked(haptics.performAndroidHapticsAsync).mockImplementationOnce(() => vibration.promise);

    const oldSuccess = feedback.feedbackSuccess();
    const error = feedback.feedbackError('saveFailed');
    await jest.runAllTimersAsync();
    await error;
    vibration.resolve();
    await oldSuccess;

    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['保存失败，请查看提示']);
  });

  it('cancels an old success that is still waiting for the speech engine to warm up', async () => {
    const voices = deferred<Speech.Voice[]>();
    jest.mocked(speech.getAvailableVoicesAsync).mockImplementationOnce(() => voices.promise);
    const oldSuccess = feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(0);
    expect(speech.getAvailableVoicesAsync).toHaveBeenCalledTimes(1);

    const warning = feedback.feedbackWarning('scanOrderFirst');
    voices.resolve([]);
    await jest.runAllTimersAsync();
    await Promise.all([oldSuccess, warning]);

    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['请先扫描订单']);
  });

  it('shares a delayed stop and keeps only the latest competing priority event', async () => {
    const firstStop = deferred<void>();
    jest.mocked(speech.stop).mockImplementationOnce(() => firstStop.promise);
    const firstOrder = feedback.feedbackOutboundOrderReady('loaded');
    await Promise.resolve();
    expect(speech.stop).toHaveBeenCalledTimes(1);

    const secondOrder = feedback.feedbackOutboundOrderReady('switched');
    const latestError = feedback.feedbackError('orderLoadFailed');
    await jest.advanceTimersByTimeAsync(900);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    expect(speech.speak).not.toHaveBeenCalled();

    firstStop.resolve();
    await jest.runAllTimersAsync();
    await Promise.all([firstOrder, secondOrder, latestError]);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['订单加载失败，请查看提示']);
    expect(speech.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps the next announcement audible after the device clock moves backwards', async () => {
    void feedback.feedbackInboundStart();
    await jest.advanceTimersByTimeAsync(500);
    jest.setSystemTime(Date.now() - 60 * 60 * 1000);
    void feedback.feedbackOutboundOrderComplete();
    await jest.advanceTimersByTimeAsync(1000);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '开始入库', '本单已扫齐，可扫下一单',
    ]);
  });

  it('releases the whole app after a lost stop response, even if it resolves much later', async () => {
    const lost = deferred<void>();
    jest.mocked(speech.stop).mockReturnValueOnce(lost.promise);
    const first = feedback.feedbackOutboundOrderReady('loaded');
    await jest.advanceTimersByTimeAsync(1000);
    expect(speech.speak).not.toHaveBeenCalled();
    const pack = feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(1500);
    const invalid = feedback.feedbackError('scanInvalid');
    await jest.advanceTimersByTimeAsync(2500);
    const inbound = feedback.feedbackInboundStart();
    await jest.advanceTimersByTimeAsync(4000);
    const saved = feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(5000);
    const complete = feedback.feedbackOutboundOrderComplete();
    await jest.advanceTimersByTimeAsync(30000);
    await Promise.all([first, pack, invalid, inbound, saved, complete]);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '订单已载入', '成功', '无法识别，请检查标签', '开始入库', '成功', '本单已扫齐，可扫下一单',
    ]);
    lost.resolve();
    await jest.runAllTimersAsync();
    expect(speech.speak).toHaveBeenCalledTimes(6);
  });

  it.each(['pause', 'mute', 'screen', 'cleanup'] as const)(
    'drops an old split receipt after %s even when speech has resumed', async action => {
      let active = true;
      const receipt = deferred<'pending'>();
      void feedback.feedbackUnpackComplete('complete', receipt.promise, () => active);
      await jest.advanceTimersByTimeAsync(700);
      if (action === 'mute') {
        await feedback.setSoundEnabled(false);
        await feedback.setSoundEnabled(true);
      } else if (action === 'pause') {
        await feedback.pauseFeedbackForAppInactive();
        await feedback.resumeFeedbackAfterAppActive();
      } else if (action === 'screen') {
        active = false;
      } else {
        feedback.cleanupSounds();
      }
      receipt.resolve('pending');
      await jest.runAllTimersAsync();
      expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['拆包完成，本单已扫齐']);
    }
  );

  it('bounds queued successes and clears the pending success when a later scan fails', async () => {
    const nativeQueue: string[] = [];
    jest.mocked(speech.speak).mockImplementation((text, options) => {
      nativeQueue.push(text);
      options?.onStart?.();
    });
    jest.mocked(speech.stop).mockImplementation(async () => { nativeQueue.length = 0; });

    const first = feedback.feedbackSuccess();
    const second = feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(3000);
    await Promise.all([first, second]);
    expect(nativeQueue).toEqual(['成功']);

    const error = feedback.feedbackError('saveFailed');
    await jest.runAllTimersAsync();
    await error;
    expect(nativeQueue).toEqual(['保存失败，请查看提示']);
  });

  it('replaces pending pack successes with one inbound scan notice and reports the saved result separately', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const packs = [feedback.feedbackSuccess(), feedback.feedbackSuccess()];
    await jest.advanceTimersByTimeAsync(200);
    const scanned = feedback.feedbackInboundScanComplete();
    await jest.advanceTimersByTimeAsync(300);
    done[0]();
    done[1]();
    await jest.advanceTimersByTimeAsync(300);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual(['成功', '本单已扫齐，请确认入库']);
    const saved = feedback.feedbackInboundComplete(true);
    await jest.advanceTimersByTimeAsync(300);
    done[2]();
    await Promise.all([...packs, scanned, saved]);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '成功', '本单已扫齐，请确认入库', '入库完成',
    ]);
  });

  it.each([false, true])('keeps only the current inbound result behind a warning (saved=%s)', async saved => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const warning = feedback.feedbackError('draftUnconfirmed');
    await jest.advanceTimersByTimeAsync(200);
    const pack = feedback.feedbackSuccess();
    const scanned = feedback.feedbackInboundScanComplete();
    const confirmed = saved ? feedback.feedbackInboundComplete(true) : undefined;
    await jest.advanceTimersByTimeAsync(300);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    done[0]();
    await jest.advanceTimersByTimeAsync(300);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '暂存异常，请核对', saved ? '入库完成' : '本单已扫齐，请确认入库',
    ]);
    done[1]();
    await Promise.all([warning, pack, scanned, confirmed]);
  });

  it('keeps inbound scan and save speech silent when muted', async () => {
    await feedback.setSoundEnabled(false);
    await feedback.feedbackInboundScanComplete();
    await feedback.feedbackInboundComplete(true);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it('drops old success speech on draft failure and does not let the next result cut the warning short', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const spoken = () => jest.mocked(speech.speak).mock.calls.map(([text]) => text);
    void feedback.feedbackSuccess();
    void feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(200);
    void feedback.feedbackError('draftUnconfirmed');
    void feedback.feedbackInventoryComplete();
    await jest.advanceTimersByTimeAsync(500);
    done[0]();
    await jest.advanceTimersByTimeAsync(3000);
    expect(spoken()).toEqual(['成功', '暂存异常，请核对']);
    done[1]();
    await jest.advanceTimersByTimeAsync(300);
    expect(spoken()).toEqual(['成功', '暂存异常，请核对', '盘点完成']);
    done[2]();
  });

  it('does not wait indefinitely for voice discovery and retries discovery on the next request', async () => {
    const lost = deferred<Speech.Voice[]>();
    jest.mocked(speech.getAvailableVoicesAsync).mockImplementationOnce(() => lost.promise);
    void feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(3000);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    void feedback.feedbackError('notReceived');
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.getAvailableVoicesAsync).toHaveBeenCalledTimes(2);
    expect(speech.speak).toHaveBeenLastCalledWith('未接收，请重扫', expect.any(Object));
    lost.resolve([]);
  });

  it('does not start a late result in the background', async () => {
    const { AppState } = require('react-native');
    const original = AppState.currentState;
    try {
      AppState.currentState = 'background';
      await feedback.feedbackQuerySuccess();
      await feedback.feedbackError('orderLoadFailed');
      expect(speech.speak).not.toHaveBeenCalled();
      expect(haptics.performAndroidHapticsAsync).not.toHaveBeenCalled();
      expect(haptics.notificationAsync).not.toHaveBeenCalled();
    } finally {
      AppState.currentState = original;
    }
  });

  it('coalesces a fast batch into one active and one pending success while vibrating for every saved pack', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const saves = Array.from({ length: 40 }, (_, index) => index % 2
      ? feedback.feedbackSalesReturnSaved(false) : feedback.feedbackSuccess());
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(jest.mocked(haptics.notificationAsync).mock.calls.length +
      jest.mocked(haptics.performAndroidHapticsAsync).mock.calls.length).toBe(40);
    expect(speech.stop).not.toHaveBeenCalled();

    // The caller's wait can expire while the native playback slot remains occupied.
    await jest.advanceTimersByTimeAsync(3000);
    await Promise.all(saves);
    expect(speech.speak).toHaveBeenCalledTimes(1);

    done[0]();
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    done[1]();
    await jest.runAllTimersAsync();
    expect(speech.speak).toHaveBeenCalledTimes(2);
    expect(speech.stop).not.toHaveBeenCalled();
    expect(jest.mocked(speech.speak).mock.calls.map(([text, options]) => [text, options?.rate]))
      .toEqual([['成功', 1.3], ['成功', 1.3]]);
  });

  it('recovers a missing native completion after stopping the old playback and ignores its late callbacks', async () => {
    const stop = deferred<void>();
    const callbacks: Parameters<typeof speech.speak>[1][] = [];
    jest.mocked(speech.stop).mockReturnValueOnce(stop.promise);
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      callbacks.push(options);
    });

    void feedback.feedbackSuccess();
    void feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(4900);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(speech.stop).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(600);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    expect(speech.speak).toHaveBeenCalledTimes(1);

    stop.resolve(undefined);
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    void feedback.feedbackSuccess();
    callbacks[0]?.onDone?.();
    callbacks[0]?.onStopped?.();
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    callbacks[1]?.onDone?.();
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(3);
    callbacks[2]?.onDone?.();
    await jest.advanceTimersByTimeAsync(5500);
    expect(speech.stop).toHaveBeenCalledTimes(1);
  });

  it('reserves a playback slot during slow warmup instead of submitting every saved pack afterward', async () => {
    const voices = deferred<Speech.Voice[]>();
    const done: (() => void)[] = [];
    jest.mocked(speech.getAvailableVoicesAsync).mockImplementationOnce(() => voices.promise);
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const saves = Array.from({ length: 20 }, () => feedback.feedbackSuccess());
    await jest.advanceTimersByTimeAsync(1800);
    expect(speech.speak).not.toHaveBeenCalled();
    voices.resolve([]);
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    done[0]();
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    done[1]();
    await Promise.all(saves);
  });

  it('discards stale successes waiting behind a completion when another order becomes ready', async () => {
    const callbacks: Parameters<typeof speech.speak>[1][] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      callbacks.push(options);
    });
    const first = feedback.feedbackOutboundOrderComplete();
    await jest.advanceTimersByTimeAsync(500);
    const stale = [feedback.feedbackSuccess(), feedback.feedbackSuccess()];
    const next = feedback.feedbackOutboundOrderReady('loaded');
    await jest.advanceTimersByTimeAsync(5500);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    callbacks[0]?.onDone?.();
    await jest.advanceTimersByTimeAsync(500);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text))
      .toEqual(['本单已扫齐，可扫下一单', '订单已载入']);
    callbacks[1]?.onDone?.();
    await Promise.all([first, next, ...stale]);
  });

  it('clears pending scan speech on a native submission failure and accepts a later fresh success', async () => {
    jest.mocked(speech.speak).mockImplementationOnce(() => { throw new Error('TTS unavailable'); });
    const saves = Array.from({ length: 10 }, () => feedback.feedbackSuccess());
    await jest.advanceTimersByTimeAsync(3000);
    await Promise.all(saves);
    expect(speech.speak).toHaveBeenCalledTimes(1);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    const fresh = feedback.feedbackSuccess();
    await jest.runAllTimersAsync();
    await fresh;
    expect(speech.speak).toHaveBeenCalledTimes(2);
  });

  it.each(['done', 'stopped', 'error'] as const)('releases the scan slot on native %s and ignores a repeated old callback', async outcome => {
    const end: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      end.push(() => {
        if (outcome === 'done') options?.onDone?.();
        else if (outcome === 'stopped') options?.onStopped?.();
        else options?.onError?.(new Error('native TTS error'));
      });
    });
    void feedback.feedbackSuccess();
    void feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(200);
    end[0]();
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    void feedback.feedbackSuccess();
    end[0]();
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(2);
    end[1]();
    await jest.advanceTimersByTimeAsync(500);
    expect(speech.speak).toHaveBeenCalledTimes(3);
    end[2]();
  });

  it.each(['error', 'warning', 'complete', 'order', 'sound-off', 'inactive', 'cleanup'] as const)(
    'discards old active and pending successes on %s without reviving them on late native callbacks',
    async outcome => {
      const done: (() => void)[] = [];
      jest.mocked(speech.speak).mockImplementation((_text, options) => {
        options?.onStart?.();
        done.push(() => options?.onDone?.());
      });
      const oldSaves = [feedback.feedbackSuccess(), feedback.feedbackSuccess(), feedback.feedbackSuccess()];
      await jest.advanceTimersByTimeAsync(200);
      const replacement = outcome === 'error' ? feedback.feedbackError('saveFailed')
        : outcome === 'warning' ? feedback.feedbackWarning('ruleConflict')
        : outcome === 'complete' ? feedback.feedbackOutboundOrderComplete()
        : outcome === 'order' ? feedback.feedbackOutboundOrderReady('switched')
        : outcome === 'inactive' ? feedback.pauseFeedbackForAppInactive()
        : outcome === 'cleanup' ? feedback.cleanupSounds()
        : feedback.setSoundEnabled(false);
      await jest.advanceTimersByTimeAsync(3000);
      await Promise.all([...oldSaves, replacement]);
      expect(speech.stop).toHaveBeenCalledTimes(1);
      done[0]();
      done[0]();
      await jest.advanceTimersByTimeAsync(500);
      expect(jest.mocked(speech.speak).mock.calls.filter(([text]) => text === '成功')).toHaveLength(1);
      done.slice(1).forEach(finish => finish());
    }
  );

  it('announces a new event even when it has the same wording as the current priority speech', async () => {
    jest.mocked(speech.speak).mockImplementation((_text, options) => { options?.onStart?.(); });
    const first = feedback.feedbackOutboundOrderReady('current');
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(1);

    const second = feedback.feedbackOutboundOrderReady('current');
    await jest.runAllTimersAsync();
    await Promise.all([first, second]);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '当前订单，请继续扫码', '当前订单，请继续扫码',
    ]);
    expect(speech.stop).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    'lets an active completion finish before announcing the next completed order (from scan: %s)',
    async (fromMaterialScan) => {
      const done: (() => void)[] = [];
      jest.mocked(speech.speak).mockImplementation((_text, options) => {
        options?.onStart?.();
        done.push(() => options?.onDone?.());
      });

      const first = fromMaterialScan
        ? feedback.feedbackOutboundOrderComplete()
        : feedback.feedbackOutboundOrderReady('complete');
      await jest.advanceTimersByTimeAsync(200);
      const second = feedback.feedbackOutboundOrderReady('complete');
      // 即使普通反馈 Promise 超时，只要原生还没结束，第二单也不能截断第一句。
      await jest.advanceTimersByTimeAsync(3000);
      expect(speech.stop).toHaveBeenCalledTimes(1);
      expect(speech.speak).toHaveBeenCalledTimes(1);

      done[0]();
      await jest.advanceTimersByTimeAsync(200);
      expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
        fromMaterialScan ? '本单已扫齐，可扫下一单' : '该订单已完成', '该订单已完成',
      ]);
      expect(speech.stop).toHaveBeenCalledTimes(1);
      done[1]();
      await Promise.all([first, second]);
    }
  );

  it('still interrupts completion immediately for an error and discards the waiting order notice', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const first = feedback.feedbackOutboundOrderReady('complete');
    await jest.advanceTimersByTimeAsync(200);
    const nextOrder = feedback.feedbackOutboundOrderReady('complete');
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(1);

    const error = feedback.feedbackError('orderLoadFailed');
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.stop).toHaveBeenCalledTimes(2);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '该订单已完成', '订单加载失败，请查看提示',
    ]);
    done.forEach((finish) => finish());
    await jest.runAllTimersAsync();
    await Promise.all([first, nextOrder, error]);
    expect(speech.speak).toHaveBeenCalledTimes(2);
  });

  it('keeps only the latest order notice while a completed order announcement is playing', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const first = feedback.feedbackOutboundOrderReady('complete');
    await jest.advanceTimersByTimeAsync(200);
    const obsolete = feedback.feedbackOutboundOrderReady('complete');
    const latest = feedback.feedbackOutboundOrderReady('current');
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.speak).toHaveBeenCalledTimes(1);

    done[0]();
    await jest.advanceTimersByTimeAsync(200);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '该订单已完成', '当前订单，请继续扫码',
    ]);
    expect(speech.stop).toHaveBeenCalledTimes(1);
    done[1]();
    await Promise.all([first, obsolete, latest]);
  });

  it('cancels waiting feedback when the app goes inactive', async () => {
    const voices = deferred<Speech.Voice[]>();
    jest.mocked(speech.getAvailableVoicesAsync).mockImplementationOnce(() => voices.promise);
    const success = feedback.feedbackSuccess();
    await Promise.resolve();
    const paused = feedback.pauseFeedbackForAppInactive();
    voices.resolve([]);
    await jest.runAllTimersAsync();
    await Promise.all([success, paused]);
    expect(speech.speak).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'protects return completion until native onDone before the next order (from save: %s)',
    async (fromSaved) => {
      const done: (() => void)[] = [];
      jest.mocked(speech.speak).mockImplementation((_text, options) => {
        options?.onStart?.();
        done.push(() => options?.onDone?.());
      });
      const first = fromSaved
        ? feedback.feedbackSalesReturnSaved(true)
        : feedback.feedbackSalesReturnOrderReady('complete');
      await jest.advanceTimersByTimeAsync(200);
      const nextOrder = feedback.feedbackOutboundOrderReady('loaded');
      await jest.advanceTimersByTimeAsync(3000);
      expect(speech.stop).toHaveBeenCalledTimes(1);
      expect(speech.speak).toHaveBeenCalledTimes(1);
      done[0]();
      await jest.advanceTimersByTimeAsync(200);
      expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
        fromSaved ? '本单退货已收齐' : '该退货单已收齐', '订单已载入',
      ]);
      expect(speech.stop).toHaveBeenCalledTimes(1);
      done[1]();
      await Promise.all([first, nextOrder]);
    }
  );

  it('lets an error interrupt return completion and cancels its waiting switch notice', async () => {
    const done: (() => void)[] = [];
    jest.mocked(speech.speak).mockImplementation((_text, options) => {
      options?.onStart?.();
      done.push(() => options?.onDone?.());
    });
    const first = feedback.feedbackSalesReturnSaved(true);
    await jest.advanceTimersByTimeAsync(200);
    const next = feedback.feedbackSalesReturnOrderReady('switched');
    await jest.advanceTimersByTimeAsync(200);
    const error = feedback.feedbackError('saveFailed');
    await jest.advanceTimersByTimeAsync(200);
    expect(speech.stop).toHaveBeenCalledTimes(2);
    expect(jest.mocked(speech.speak).mock.calls.map(([text]) => text)).toEqual([
      '本单退货已收齐', '保存失败，请查看提示',
    ]);
    done.forEach(finish => finish());
    await jest.runAllTimersAsync();
    await Promise.all([first, next, error]);
    expect(speech.speak).toHaveBeenCalledTimes(2);
  });
});


describe('Android speech engine recovery', () => {
  const createEngine = () => ({
    warmup: jest.fn(async () => true),
    stop: jest.fn(async () => true),
    reset: jest.fn(),
    speak: jest.fn(async (_text: string, _rate: number): Promise<string> => 'done'),
  });
  let engine: ReturnType<typeof createEngine>;
  let feedback: typeof import('@/utils/feedback');
  let originalPlatform: string;

  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
    const { Platform, AppState } = require('react-native');
    originalPlatform = Platform.OS;
    Platform.OS = 'android';
    AppState.currentState = 'active';
    engine = createEngine();
    require('expo').requireOptionalNativeModule.mockImplementation((name: string) =>
      name === 'WarehouseSpeech' ? engine : null);
    feedback = require('@/utils/feedback');
  });

  afterEach(async () => {
    await jest.runAllTimersAsync();
    expect(require('expo-speech').speak).not.toHaveBeenCalled();
    require('react-native').Platform.OS = originalPlatform;
    jest.useRealTimers();
  });

  it.each(['lost', 'false', 'throw'] as const)('reconnects when stopping returns %s', async failure => {
    const stop = deferred<boolean>();
    if (failure === 'lost') engine.stop.mockReturnValueOnce(stop.promise);
    else if (failure === 'false') engine.stop.mockResolvedValueOnce(false);
    else engine.stop.mockRejectedValueOnce(new Error('disconnected'));
    const start = feedback.feedbackInboundStart();
    await jest.advanceTimersByTimeAsync(1800);
    await start;
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(engine.speak).toHaveBeenCalledWith('开始入库', 1);
    stop.resolve(false);
    const scan = feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(400);
    await scan;
    expect(engine.speak).toHaveBeenLastCalledWith('成功', 1.3);
    expect(engine.reset).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'lost'] as const)('uses a new connection after %s initialization', async failure => {
    const init = deferred<boolean>();
    engine.warmup.mockReturnValueOnce(init.promise);
    const query = feedback.feedbackQuerySuccess();
    if (failure === 'failed') init.resolve(false);
    await jest.advanceTimersByTimeAsync(3000);
    await query;
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(engine.speak).toHaveBeenCalledWith('查询成功', 1);
    init.resolve(false);
    void feedback.feedbackInventoryComplete();
    await jest.advanceTimersByTimeAsync(600);
    expect(engine.speak).toHaveBeenLastCalledWith('盘点完成', 1);
    expect(engine.warmup).toHaveBeenCalledTimes(2);
    expect(engine.reset).toHaveBeenCalledTimes(1);
  });

  it.each(['done', 'rejected'] as const)('only retries a rejected submission once, retry=%s', async result => {
    engine.speak.mockResolvedValueOnce('rejected').mockResolvedValueOnce(result);
    const saved = feedback.feedbackOutboundOrderComplete();
    await jest.runAllTimersAsync();
    await saved;
    expect(engine.speak.mock.calls).toEqual([['本单已扫齐，可扫下一单', 1], ['本单已扫齐，可扫下一单', 1]]);
    expect(engine.reset).toHaveBeenCalledTimes(result === 'done' ? 1 : 2);
  });

  it.each(['error', 'throw'] as const)('never repeats an uncertain utterance after %s', async failure => {
    if (failure === 'throw') engine.speak.mockRejectedValueOnce(new Error('unavailable'));
    else engine.speak.mockResolvedValueOnce('error');
    void feedback.feedbackInboundComplete();
    void feedback.feedbackOutboundOrderReady('loaded');
    await jest.runAllTimersAsync();
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(engine.speak.mock.calls.map(([text]) => text)).toEqual(['入库完成', '订单已载入']);
  });

  it.each(['success', 'order', 'query'] as const)('detaches a silent %s and ignores its late failure', async kind => {
    const lost = deferred<string>();
    engine.speak.mockReturnValueOnce(lost.promise);
    if (kind === 'success') {
      void feedback.feedbackSuccess();
      void feedback.feedbackSuccess();
    } else if (kind === 'order') {
      void feedback.feedbackOutboundOrderComplete();
      void feedback.feedbackOutboundOrderReady('switched');
    } else {
      void feedback.feedbackQuerySuccess();
    }
    await jest.advanceTimersByTimeAsync(kind === 'success' ? 5700 : 10800);
    expect(engine.reset).toHaveBeenCalledTimes(1);
    if (kind === 'query') void feedback.feedbackQuerySuccess();
    await jest.advanceTimersByTimeAsync(500);
    expect(engine.speak).toHaveBeenCalledTimes(2);
    expect(engine.speak.mock.calls[1][0]).toBe(kind === 'order' ? '已切换订单' : kind === 'success' ? '成功' : '查询成功');
    lost.resolve('rejected');
    await jest.runAllTimersAsync();
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(engine.speak).toHaveBeenCalledTimes(2);
  });

  it('does not retry old speech after a background stop times out or after muting', async () => {
    const old = deferred<string>();
    engine.speak.mockReturnValueOnce(old.promise);
    engine.stop.mockReturnValueOnce(deferred<boolean>().promise);
    void feedback.feedbackSuccess();
    await jest.advanceTimersByTimeAsync(200);
    const pause = feedback.pauseFeedbackForAppInactive();
    await jest.advanceTimersByTimeAsync(1500);
    await pause;
    await feedback.resumeFeedbackAfterAppActive();
    void feedback.feedbackInboundStart();
    await jest.advanceTimersByTimeAsync(600);
    old.resolve('rejected');
    await feedback.setSoundEnabled(false);
    void feedback.feedbackSuccess();
    await jest.runAllTimersAsync();
    expect(engine.speak.mock.calls.map(([text]) => text)).toEqual(['成功', '开始入库']);
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(require('expo-haptics').performAndroidHapticsAsync).toHaveBeenCalledTimes(3);
  });
});

it.each([
  [true, '入库完成'],
  [false, '部分入库已保存'],
] as const)('announces the saved inbound result once (complete=%s)', async (complete, message) => {
  setSoundEnabled(true);
  jest.clearAllMocks();
  await feedbackInboundComplete(complete);
  expect(Speech.speak).toHaveBeenCalledTimes(1);
  expect(Speech.speak).toHaveBeenCalledWith(message, expect.any(Object));
});
