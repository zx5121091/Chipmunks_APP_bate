/**
 * 掌上仓库唯一的作业声音入口。页面仅在结果确定且仍属当前作业时调用。
 * 不从按钮、提示框、ERP 或异常文本推断语音。导航、搜索、取消和后台任务保持安静。
 */
import { captureFeedbackLifecycle, playFeedback } from './feedbackPlayback';

export {
  cleanupSounds, initSoundSetting, isSoundEnabled, pauseFeedbackForAppInactive,
  resumeFeedbackAfterAppActive, setSoundEnabled, subscribeSoundSetting,
} from './feedbackPlayback';

// urgent 清掉旧成功并优先播报。busy 只是等待，保留触觉，不表示当前包被拒收。
const issues = {
  busy: null,
  notReceived: '未接收，请重扫',
  rescanOrderFirst: '本包未接收，请先重扫订单',
  draftUnconfirmed: '暂存异常，请核对',
  saveFailed: '保存失败，请查看提示',
  deleteFailed: '删除失败，请查看提示',
  scanInvalid: '无法识别，请检查标签',
  modelMissing: '未识别到型号',
  quantityInvalid: '数量无效，请重新扫描',
  ruleConflict: '解析规则冲突，请查看提示',
  supplierInvalid: '供应商归属异常，请查看提示',
  wrongAccount: '不在当前账套',
  scanFailed: '扫码处理失败，请查看提示',
  orderUnavailable: '入库单不可用，请查看提示',
  orderComplete: '本单已入库，无需重扫',
  inboundNoLongerComplete: '入库单有变，尚未扫齐',
  warehouseInvalid: '仓库信息无效，请重新选择',
  accountSwitchFailed: '账套切换失败',
  accountUnavailable: '账套未开放',
  verificationFailed: '核验失败，请查看提示',
  savedPendingSync: '已保存，待同步',
  savedNeedsReview: '已保存，请核对提示',
  inboundPartialPendingSync: '部分入库已保存，待同步',
  outboundLoadFailed: '出库数据加载失败，请重新加载',
  warehouseSwitchFailed: '仓库切换失败',
  databasePaused: '数据库暂未就绪，扫码已暂停',
  orderUnverified: '订单未核验，请重新扫描订单',
  orderRecordsMissing: '订单记录未加载，请重新扫描订单',
  orderAccountMissing: '订单未匹配账套',
  orderLoadFailed: '订单加载失败，请查看提示',
  scanOrderFirst: '请先扫描订单',
  chooseWarehouse: '请先选择仓库',
  orderQuantityInvalid: '订单数量无效，本次未录入',
  returnOverQuantity: '退货数量超出，本次未录入',
  unpackInvalid: '拆包信息不完整，请查看提示',
  unpackFailed: '拆包失败，请查看提示',
  unpackPrintPending: '标签待处理',
  syncFailed: '同步失败，请查看提示',
  syncNeedsReview: '同步结果待核对',
} as const;

export type FeedbackIssue = keyof typeof issues;
export const feedbackError = (issue: FeedbackIssue) => playFeedback(issues[issue], 'Error', 'urgent');
export const feedbackWarning = (issue: FeedbackIssue) => playFeedback(issues[issue], 'Warning', 'urgent');

export const feedbackSuccess = () => playFeedback('成功', 'Success', 'scan-success');
export const feedbackDuplicate = () => playFeedback('扫码重复', 'Error', 'urgent');
export const feedbackNotBound = () => playFeedback('未绑定', 'Error', 'urgent');
export const feedbackNotInOrder = () => playFeedback('不在本单', 'Error', 'urgent');
export const feedbackOverQuantity = () => playFeedback('超量了', 'Warning', 'urgent');
export const feedbackDeleted = () => playFeedback('已删除', null);
export const feedbackQuantityUpdated = () => playFeedback('已修改', null);
export const feedbackClear = () => playFeedback('已清空', 'Warning', 'replace');
export const feedbackClearFailed = () => playFeedback('清空失败', 'Error', 'urgent');
export const feedbackQuerySuccess = () => playFeedback('查询成功', 'Success');
export const feedbackQueryFailed = () => playFeedback('查询失败', 'Error', 'urgent');
export const feedbackSyncComplete = () => playFeedback('已同步', 'Success');
// 与切单同优先级。等重要提示说完，快速切换只报最后选中的账套，不额外振动。
export const feedbackAccountSwitched = (name: string) => playFeedback(name, null, 'order-ready');

const printResults = {
  submitted: '已提交',
  replacement: '已提交，换贴后请确认',
  partial: '部分标签待处理',
  pending: '提交结果待核对',
  failed: '提交失败',
} as const;

export function feedbackPrintResult(status: keyof typeof printResults) {
  const submitted = status === 'submitted' || status === 'replacement';
  return playFeedback(printResults[status], submitted ? 'Success' : status === 'failed' ? 'Error' : 'Warning',
    submitted ? 'enqueue' : 'urgent');
}

export function feedbackBackupResult(status: 'uploaded' | 'localOnly' | 'failed') {
  if (status === 'uploaded') return playFeedback('已备份到服务器', 'Success');
  if (status === 'localOnly') return playFeedback('本机已备份，服务器备份未确认', 'Warning', 'urgent');
  return playFeedback('备份失败', 'Error', 'urgent');
}

export const feedbackInboundStart = () => playFeedback('开始入库', 'Success', 'replace');
export const feedbackInboundScanComplete = () => playFeedback('本单已扫齐，请确认入库', 'Success', 'replace');
export const feedbackInboundComplete = (complete = true) => playFeedback(
  complete ? '入库完成' : '部分入库已保存', 'Success', 'replace', true);
export const feedbackInventoryComplete = () => playFeedback('盘点完成', 'Success', 'replace', true);
export const feedbackUnpackRequired = () => playFeedback('需要拆包', 'Warning', 'order-result');
export const feedbackOutboundOrderComplete = () => playFeedback('本单已扫齐，可扫下一单', 'Success', 'order-result');

export type UnpackSaveResult = 'partial' | 'complete' | 'review';
export type UnpackPrintReceipt = 'ok' | 'pending' | 'stale';
const UNPACK_RECEIPT_WAIT_MS = 400;
const unpackMessages = {
  partial: { ok: '拆包完成', pending: '拆包已保存，标签待处理' },
  complete: { ok: '拆包完成，本单已扫齐', pending: '本单已扫齐，标签待处理' },
  review: { ok: '拆包已保存，请查看提示', pending: '拆包已保存，标签待处理，请核对' },
};

// 先为本次拆包占一个播报位置。仅语音短暂等回执，不阻塞下一次扫码或标签提交。
export function feedbackUnpackComplete(
  result: UnpackSaveResult,
  receipt: Promise<UnpackPrintReceipt>,
  isCurrent: () => boolean,
) {
  const messages = unpackMessages[result];
  const active = captureFeedbackLifecycle();
  const canReport = () => active() && isCurrent();
  let pending = false;
  let submitted = false;
  const ready = new Promise<void>(resolve => {
    const timer = setTimeout(resolve, UNPACK_RECEIPT_WAIT_MS);
    const finish = (status: UnpackPrintReceipt) => {
      clearTimeout(timer);
      pending = status === 'pending';
      resolve();
      if (pending && submitted && canReport()) {
        void playFeedback(issues.unpackPrintPending, 'Warning', 'order-result');
      }
    };
    void receipt.then(finish, () => finish('pending'));
  });
  // 即使已过 400 毫秒，上一句仍在播放时收到的异常也能合并。
  const read = () => {
    if (!canReport()) return null;
    submitted = true;
    return pending ? messages.pending : messages.ok;
  };
  return playFeedback({ ready, read }, result === 'review' ? 'Warning' : 'Success', 'order-result');
}

export type OutboundOrderReadyStatus = 'loaded' | 'switched' | 'current' | 'complete' | 'switchedComplete';

const outboundMessages = {
  loaded: '订单已载入',
  switched: '已切换订单',
  current: '当前订单，请继续扫码',
  complete: '该订单已完成',
  switchedComplete: '该订单已完成，无需重扫',
};
const returnMessages = {
  loaded: '销售退货单已载入',
  switched: '已切换退货单',
  current: '当前退货单，请继续扫码',
  complete: '该退货单已收齐',
  switchedComplete: '该退货单已收齐，无需重扫',
};

export function orderReadyMessage(status: OutboundOrderReadyStatus, isReturn: boolean) {
  return (isReturn ? returnMessages : outboundMessages)[status];
}

/** 切单和重扫的屏幕提示与语音共用文案。非默认仓库追加在同一句中。 */
function reportOrderReady(status: OutboundOrderReadyStatus | 'verifying', isReturn: boolean, warehouseName?: string) {
  const message = status === 'verifying' ? '订单正在核验，请稍候' : orderReadyMessage(status, isReturn);
  const haptic = status === 'switched' || status === 'switchedComplete' || status === 'verifying'
    ? 'Warning' : 'Success';
  const text = warehouseName ? `${message}，${warehouseName}` : message;
  return playFeedback(text, haptic, 'order-ready', status === 'complete' || status === 'switchedComplete');
}

export const feedbackOutboundOrderReady = (status: OutboundOrderReadyStatus | 'verifying', warehouseName?: string) =>
  reportOrderReady(status, false, warehouseName);
export const feedbackSalesReturnOrderReady = (status: OutboundOrderReadyStatus, warehouseName?: string) =>
  reportOrderReady(status, true, warehouseName);

/** 仅在退货记录保存成功之后调用；收齐时只播报一条完成提示。 */
export async function feedbackSalesReturnSaved(complete = false) {
  if (!complete) return feedbackSuccess();
  await playFeedback('本单退货已收齐', 'Success', 'order-result');
}
