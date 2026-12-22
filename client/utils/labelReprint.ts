import { beginOtaSensitiveOperation } from '@/utils/otaSafety';
import { fetchSyncResponse } from './syncRequest';
import { NETWORK_CONFIG, type SyncConfig } from '@/constants/config';
import { loadStoredSyncConfig } from '@/utils/syncConfig';
import {
  checkInternalLabelPrint,
  detectRule,
  generateId,
  getActiveRules,
  getQRCodeRuleSegmentCount,
  getInventoryBindingsByModel,
  parseWithRule,
  requireActiveInternalLabel,
  reserveLabelCorrectionTraceNo,
  stageInternalLabelCorrection,
  storeInternalLabelPrintTask,
  type InventoryBinding,
  type QRCodeRule,
} from '@/utils/database';
import {
  getSyncConfigError,
  getSyncPairingHeaders,
  getSyncServiceBaseUrl,
} from '@/utils/heartbeat';
import { parseQuantity } from '@/utils/quantity';
import { isQRCode } from '@/utils/qrcodeParser';
import { assertRuleSupplierForScan, RuleSupplierValidationError, supplierNameKey } from '@/utils/ruleSupplierValidation';
import { nextLabelTraceNo, rewriteLabelQrQuantity } from '@/utils/labelQrQuantity';
import { buildInternalLabel, isInternalLabelInput, type InternalLabelPackage } from '@/utils/internalLabelCode';
import { InternalPrintMismatchError, trackInternalPrint } from '@/utils/internalLabelRegistry';
import { logger } from '@/utils/logger';
import { DONGWEI_SUPPLIER, getDongweiRuleFieldCount } from '@/utils/dongweiLabel';
import { isRongpaiSupplier, getRongpaiFieldCount } from '@/utils/rongpaiLabel';
import { assertDongweiSixPrintSupported, assertRongpaiEightPrintSupported, DongweiPrintCompatibilityError } from '@/utils/dongweiPrintCompatibility';
import { resolveInventoryBindingFromSnapshot } from '@/utils/inboundRecords';

export interface LabelReprintRecord {
  model: string;
  version: string;
  batch: string;
  quantity: number;
  production_date: string;
  trace_no: string;
  source_no: string;
  supplier: string;
  package: string;
  source_qr: string;
  qr_field_count?: 6 | 7 | 8 | 10;
  inventory_code?: string;
  inventory_name?: string;
  specification?: string;
}

export interface LabelReprintTask {
  id: string;
  model: string;
  version: string;
  batch: string;
  quantity: number;
  traceNo: string;
  boxNo: string;
  supplier: string;
  sourceQr: string;
  createdAt: string;
  updatedAt: string;
  status: 'pending' | 'submitting' | 'submitted' | 'failed';
  lastError: string;
  lastMessage: string;
  attemptCount: number;
  record: Readonly<LabelReprintRecord>;
  /** Display snapshot from the material binding, separate from the print payload. */
  inventoryCode?: string;
  reprintSessionId?: string;
  errorCode?: string;
  retryAllowed?: boolean;
  resultUnknown?: boolean;
  internalPackageId?: string;
  internalAction?: 'create' | 'correction' | 'reprint';
  internalActivated?: boolean;
  internalCanceled?: boolean;
  /** Actual receipt count. Submitted tasks from before this field used two copies. */
  printedCopies?: 1 | 2;
  /** A scan-time snapshot for one unsubmitted edit; never sent to the helper or stored. */
  quantityEditContext?: {
    readonly rule: QRCodeRule;
    readonly fields: Readonly<Record<string, string>>;
  };
  quantityCorrection?: {
    readonly originalQuantity: number;
    readonly originalTraceNo: string;
  };
}

export class LabelReprintValidationError extends Error {
  constructor(public readonly title: string, message: string) {
    super(message);
    this.name = 'LabelReprintValidationError';
  }
}

/** Keyboard scanner input has no symbology; unmatched single-field scans are ignored. */
export class IgnoredLabelReprintScan extends Error {
  constructor() {
    super('已忽略未匹配标签规则的非结构化条码');
    this.name = 'IgnoredLabelReprintScan';
  }
}

const isSingleFieldPackageBarcode = (raw: string): boolean => {
  const value = raw.trim();
  // Package dimensions can themselves contain '*' or '/'. These are not
  // necessarily QR field separators when the whole scan is one package value.
  if (!/^(?:TSSOP|SSOP|MSOP|QSOP|TSOP|ESOP|SOP|SOIC|LQFP|TQFP|PQFP|QFP|UQFN|VQFN|WQFN|QFN|UDFN|WDFN|DFN|WLCSP|CSP|VFBGA|FBGA|TBGA|BGA|LGA|SOT|SOD|PDIP|DIP|PLCC|TO)(?=[\d (./_-])/i.test(value)) return false;
  if (!/^[\w ().*/-]+$/.test(value)) return false;
  let depth = 0;
  let outsideFieldCount = 1;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth < 0) return false;
    } else if (char === '/' || char === '*') {
      if (depth === 0 && ++outsideFieldCount >= 3) return false;
      if (char === '*' && (
        !/(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.slice(0, index).trimEnd()) ||
        !/^(?:\d+(?:\.\d*)?|\.\d+)/.test(value.slice(index + 1).trimStart())
      )) return false;
    }
  }
  return depth === 0;
};

class LabelReprintSubmissionError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryAllowed = true,
    public readonly resultUnknown = false
  ) {
    super(message);
    this.name = 'LabelReprintSubmissionError';
  }
}

/** These two suppliers share the helper's DEVICE layout and P/N fallback. */
export function getApmLabelTemplate(supplier: string) {
  if (supplier === '珠海极海半导体有限公司') return '极海（带 Logo）';
  if (supplier === '珠海领芯科技有限公司') return '珠海领芯（无 Logo）';
  return undefined;
}

/** Every binding version participates; version never selects a supplier. */
export const resolveLabelReprintSupplier = (
  model: string,
  bindings: readonly InventoryBinding[]
): string => {
  const key = model.trim().toLowerCase();
  const suppliers = new Map<string, string>();
  for (const binding of bindings) {
    if (binding.scan_model.trim().toLowerCase() !== key) continue;
    const supplier = binding.supplier?.trim();
    if (supplier) suppliers.set(supplierNameKey(supplier), supplier);
  }
  if (suppliers.size === 0) {
    throw new LabelReprintValidationError(
      '未找到供应商',
      `型号「${model}」没有对应供应商，本次未打印。请补全现有物料绑定。`
    );
  }
  if (suppliers.size > 1) {
    throw new LabelReprintValidationError(
      '供应商匹配不唯一',
      `型号「${model}」对应多个供应商，本次未打印。请核对物料绑定。`
    );
  }
  return [...suppliers.values()][0];
};

export function createInternalLabelReprintTask(label: InternalLabelPackage, internalAction?: LabelReprintTask['internalAction']): LabelReprintTask {
  const sourceQr = buildInternalLabel(label);
  const now = new Date().toISOString();
  return {
    id: `reprint-${generateId()}`, model: label.inventoryCode, version: '', batch: '', quantity: label.quantity,
    traceNo: '', boxNo: '', supplier: '内部包装标签', sourceQr, createdAt: now, updatedAt: now,
    status: 'pending', lastError: '', lastMessage: '', attemptCount: 0,
    internalPackageId: label.packageId, internalAction,
    record: {
      model: label.inventoryCode, version: '', batch: '', quantity: label.quantity, production_date: '',
      trace_no: '', source_no: '', supplier: '', package: '', source_qr: sourceQr,
      inventory_code: label.inventoryCode, inventory_name: label.inventoryName, specification: label.specification,
    },
  };
}

// Old receipts can report two copies even for a creation. They affect the
// display only, never the action or copy count sent on a retry.
const requestedLabelCopies = (action: LabelReprintTask['internalAction']): 1 | 2 =>
  action === 'create' || action === 'reprint' ? 1 : 2;

/** Receipt-aware count for task cards and retry prompts, including old two-copy jobs. */
export function getLabelPrintCopies(task: Pick<LabelReprintTask, 'internalAction' | 'status' | 'printedCopies'>): 1 | 2 {
  if (task.printedCopies === 1 || task.printedCopies === 2) return task.printedCopies;
  if (task.status === 'submitted') return 2;
  return requestedLabelCopies(task.internalAction);
}

/** Reads the matching label and prepares one print request. */
export const prepareLabelReprint = async (raw: string): Promise<LabelReprintTask> => {
  if (!raw.trim()) {
    throw new LabelReprintValidationError('等待扫码', '请扫描需要补打的标签。');
  }
  if (isInternalLabelInput(raw)) {
    return createInternalLabelReprintTask(await requireActiveInternalLabel(raw, { forReprint: true }));
  }
  const rule = await detectRule(raw);
  if (!rule) {
    // A configured rule always wins. Only unmatched, unstructured input may be
    // a package's 1D model/quantity/batch barcode; unknown structured QR stays an error.
    if (isSingleFieldPackageBarcode(raw) || !isQRCode(raw, await getActiveRules())) {
      throw new IgnoredLabelReprintScan();
    }
    throw new LabelReprintValidationError(
      '无法识别标签',
      '未匹配到二维码解析规则，本次未打印。请核对标签或现有解析规则。'
    );
  }
  const { standardFields: fields } = parseWithRule(raw, rule);
  const model = fields.model?.trim() || '';
  const quantity = parseQuantity(fields.quantity);
  if (!model || quantity === null) {
    throw new LabelReprintValidationError(
      '标签信息不完整',
      '未读到有效的型号或数量，本次未打印。请核对二维码。'
    );
  }
  const bindings = await getInventoryBindingsByModel(model);
  const material = resolveInventoryBindingFromSnapshot(bindings, model, fields.version);
  if (material.isAmbiguous) {
    throw new LabelReprintValidationError(
      '物料绑定冲突',
      `型号「${model}」匹配到多个存货编码，本次未打印。请核对物料绑定后重扫。`
    );
  }
  const supplier = resolveLabelReprintSupplier(model, bindings);
  const inventoryCode = material.inventoryCode || undefined;
  // The Geehy and Leadcore templates use the same P/N fallback for both operations.
  const usesInventoryPartNumber = Boolean(getApmLabelTemplate(supplier));
  const dongweiFieldCount = supplier === DONGWEI_SUPPLIER ? getDongweiRuleFieldCount(rule) : undefined;
  const rongpaiCount = isRongpaiSupplier(supplier) ? getRongpaiFieldCount(getQRCodeRuleSegmentCount(rule), raw) : undefined;
  if (supplier === DONGWEI_SUPPLIER && dongweiFieldCount === undefined) {
    throw new LabelReprintValidationError(
      '东微标签格式不支持',
      '东微补打须使用分号分隔的六段或七段标准字段顺序，请核对解析规则。本次未打印。'
    );
  }
  try {
    await assertRuleSupplierForScan({ rule, materialSupplier: supplier });
  } catch (error) {
    if (error instanceof RuleSupplierValidationError) {
      throw new LabelReprintValidationError(error.title, error.message);
    }
    throw error;
  }
  const record: Readonly<LabelReprintRecord> = Object.freeze({
    model,
    version: fields.version || '',
    batch: fields.batch || '',
    quantity,
    production_date: fields.productionDate || '',
    trace_no: fields.traceNo || '',
    source_no: fields.sourceNo || '',
    supplier,
    package: fields.package || '',
    ...(usesInventoryPartNumber && inventoryCode ? { inventory_code: inventoryCode } : {}),
    // Reprinting preserves the actual scanned QR, including its separator/endings.
    source_qr: raw,
    ...(dongweiFieldCount === undefined ? {} : { qr_field_count: dongweiFieldCount }),
    ...(rongpaiCount ? { qr_field_count: rongpaiCount } : {}),
  });
  const now = new Date().toISOString();
  return {
    id: `reprint-${generateId()}`,
    model,
    version: record.version,
    batch: record.batch,
    quantity,
    traceNo: record.trace_no,
    boxNo: record.source_no,
    supplier,
    sourceQr: raw,
    createdAt: now,
    updatedAt: now,
    status: 'pending',
    lastError: '',
    lastMessage: '',
    attemptCount: 0,
    record,
    inventoryCode,
    quantityEditContext: {
      rule: JSON.parse(JSON.stringify(rule)) as QRCodeRule,
      fields: Object.freeze({ ...fields }),
    },
  };
};

/** Correction input deliberately accepts digits only, not decimals, signs or units. */
export const parseLabelCorrectionQuantity = (input: string): number => {
  const value = input.trim();
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new LabelReprintValidationError('数量无效', '请输入大于 0 的整数，不允许 0、负数或小数。');
  }
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity)) {
    throw new LabelReprintValidationError('数量过大', '数量过大，无法准确打印，请核对输入。');
  }
  return quantity;
};

/** Freeze one corrected payload before submission; retry always uses that same task. */
export const applyLabelQuantityCorrection = async (
  original: LabelReprintTask,
  newQuantity: number,
  managementAccount?: InternalLabelPackage['accountKey'],
): Promise<LabelReprintTask> => {
  if (!Number.isSafeInteger(newQuantity) || newQuantity <= 0) {
    throw new LabelReprintValidationError('数量无效', '请输入大于 0 的整数，不允许 0、负数或小数。');
  }
  if (original.status !== 'pending' || original.attemptCount !== 0 || original.quantityCorrection) {
    throw new LabelReprintValidationError('请重新扫码', '这张标签已处理过，请重新扫码后修改数量。');
  }
  if (newQuantity === original.quantity) return original;
  if (original.internalPackageId) {
    const createCorrection = (label: InternalLabelPackage) => ({
      ...createInternalLabelReprintTask(label, 'correction'),
      quantityCorrection: { originalQuantity: original.quantity, originalTraceNo: '' },
    });
    return stageInternalLabelCorrection(original.sourceQr, newQuantity, createCorrection, managementAccount);
  }
  const context = original.quantityEditContext;
  if (!context) {
    throw new LabelReprintValidationError('请重新扫码', '缺少本次标签的解析规则，请重新扫码后修改数量。');
  }
  const buildCorrectedLabel = async (
    traceNo: string,
    detectCurrentRule: (content: string) => Promise<QRCodeRule | null>,
  ): Promise<LabelReprintTask> => {
    const rewritten = rewriteLabelQrQuantity(original.sourceQr, context.rule, newQuantity, traceNo);
    if (rewritten.traceNo !== traceNo || rewritten.quantity !== newQuantity) {
      throw new Error('新数量或追溯码核对失败，本次未打印。');
    }
    // A settings change or overlapping rule must not produce a label the scanner reads differently.
    const selectedRule = await detectCurrentRule(rewritten.sourceQr);
    if (!selectedRule || selectedRule.id !== context.rule.id) {
      throw new Error('修改后的二维码无法匹配原解析规则，请核对识别条件。本次未打印。');
    }
    const after = parseWithRule(rewritten.sourceQr, selectedRule).standardFields;
    const keys = new Set([...Object.keys(context.fields), ...Object.keys(after)]);
    for (const key of keys) {
      const expected = key === 'traceNo' ? traceNo : context.fields[key];
      const matches = key === 'quantity'
        ? parseQuantity(after[key]) === newQuantity
        : (after[key] || '') === (expected || '');
      if (!matches) throw new Error('修改后的二维码字段核对不一致，请检查解析规则。本次未打印。');
    }
    const record = Object.freeze({
      ...original.record,
      quantity: newQuantity,
      trace_no: traceNo,
      source_qr: rewritten.sourceQr,
    });
    return {
      ...original,
      quantity: newQuantity,
      traceNo,
      sourceQr: rewritten.sourceQr,
      record,
      updatedAt: new Date().toISOString(),
      quantityCorrection: Object.freeze({ originalQuantity: original.quantity, originalTraceNo: original.traceNo }),
    };
  };
  try {
    if (!original.traceNo) return await buildCorrectedLabel('', detectRule);
    const corrected = await reserveLabelCorrectionTraceNo(
      original.traceNo, nextLabelTraceNo(original.traceNo), buildCorrectedLabel,
    );
    if (corrected) return corrected;
    throw new LabelReprintValidationError(
      '此标签已拆包发货',
      '此原标签已拆包发货，修改余料数量请扫拆包生成的剩余标签。'
    );
  } catch (error) {
    if (error instanceof LabelReprintValidationError) throw error;
    throw new LabelReprintValidationError('无法修改数量',
      error instanceof Error ? error.message : '无法准确修改二维码字段，本次未打印，请核对解析规则。');
  }
};

export interface LabelReprintSubmitOptions {
  validatedSession?: string;
  retryConfirmed?: boolean;
  /** Relabel jobs share the reprint endpoint. This hint never controls the printer. */
  notificationAction?: 'relabel';
  signal?: AbortSignal;
  shouldContinue?: () => boolean;
  syncConfig?: SyncConfig;
}

interface ReprintHealth {
  labelReprintPreflight?: boolean;
  code?: string;
  pairingRequired?: boolean;
  pairingAuthenticated?: boolean;
  status?: string;
  serviceId?: string;
  labelReprintApiVersion?: number;
  labelReprintSessionId?: string;
  labelReprintSuppliers?: string[];
  labelReprintInternal?: boolean;
  labelReprintInternalCreateSingle?: boolean;
  labelReprintInternalReprintSingle?: boolean;
}

interface ReprintResponse {
  success?: boolean;
  state?: string;
  jobId?: string;
  copies?: number;
  duplicate?: boolean;
  code?: string;
  message?: string;
  retryAllowed?: boolean;
  resultUnknown?: boolean;
}

const checkActive = (options: LabelReprintSubmitOptions) => {
  if (options.signal?.aborted || options.shouldContinue?.() === false) {
    throw new LabelReprintSubmissionError('已退出标签补打页面', 'CANCELED', false);
  }
};

/** Reads existing connection settings without updating settings/status storage. */
const loadConfig = async (): Promise<SyncConfig> => {
  const saved = await loadStoredSyncConfig();
  if (saved.status === 'ready') return saved.config;
  if (saved.status === 'invalid' && saved.reason !== 'format') {
    throw new LabelReprintSubmissionError(`${saved.message}。本次未提交打印。`, 'NO_SYNC_CONFIG');
  }
  throw new LabelReprintSubmissionError(
    '请先在设置中配置同步助手的电脑地址和端口', 'NO_SYNC_CONFIG'
  );
};

const requestJson = async <T>(
  url: string,
  init: RequestInit,
  timeout: number,
  options: LabelReprintSubmitOptions,
  printing = false
): Promise<{ response: Response; payload: T | null }> => {
  checkActive(options);
  const finishOtaOperation = beginOtaSensitiveOperation();
  try {
    const result = await fetchSyncResponse(url, { ...init, signal: options.signal }, timeout, async response => ({
      response, payload: await response.json().catch(() => null) as T | null,
    }));
    checkActive(options);
    return result;
  } catch (error) {
    if (options.signal?.aborted || options.shouldContinue?.() === false) {
      throw new LabelReprintSubmissionError('已退出标签补打页面', 'CANCELED', false, printing);
    }
    if (error instanceof LabelReprintSubmissionError) throw error;
    throw new LabelReprintSubmissionError(
      printing
        ? '未收到打印结果，请先核对标签是否已出纸，再重试。'
        : '未连接到同步助手，请确认电脑端已开启同步助手及网络连接。',
      printing ? 'RESULT_UNKNOWN' : 'SYNC_UNAVAILABLE',
      true,
      printing
    );
  } finally {
    finishOtaOperation();
  }
};

const activeSubmissions = new Map<string, Promise<LabelReprintTask>>();

/** Validate every physical layout on the same helper before the first sheet is sent. */
export async function preflightRelabel(records: readonly LabelReprintRecord[], options: LabelReprintSubmitOptions, offset = 0) {
  const config = options.syncConfig || await loadConfig();
  const configError = getSyncConfigError(config);
  if (configError) throw new Error(configError);
  const base = getSyncServiceBaseUrl(config);
  const headers = getSyncPairingHeaders(config);
  const health = await requestJson<ReprintHealth>(base + '/health', { method: 'GET', headers }, NETWORK_CONFIG.HEARTBEAT_TIMEOUT, options);
  if (health.response.status === 401 || (health.payload?.pairingRequired && !health.payload.pairingAuthenticated)) {
    throw new Error('同步助手配对失败，请核对配对密钥');
  }
  if (!health.response.ok || health.payload?.serviceId !== 'palm-warehouse-sync' || health.payload.status !== 'ok') {
    throw new Error('未连接到同步助手，请检查连接后重试');
  }
  const session = health.payload.labelReprintSessionId;
  if (!session || !health.payload.labelReprintPreflight) throw new Error('请先更新电脑端同步助手以支持改标打印');
  for (let start = 0; start < records.length; start += 8) {
    const chunk = records.slice(start, start + 8);
    const { response, payload } = await requestJson<{ success: boolean; validated?: number; session?: string; index?: number; message?: string }>(
      base + '/label-reprint-preflight', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ records: chunk }) }, 60_000, options);
    if (!response.ok || !payload?.success) {
      const which = typeof payload?.index === 'number' ? `第 ${offset + start + payload.index + 1} 份：` : '';
      throw new Error(which + (payload?.message || '同步助手未完成标签校验'));
    }
    if (payload.session !== session || payload.validated !== chunk.length) throw new Error('同步助手校验结果不完整，请重新校验');
  }
  return { syncConfig: config, validatedSession: session };
}
export const isLabelReprintInFlight = (taskId: string): boolean => activeSubmissions.has(taskId);
export const snapshotLabelReprintSubmissions = () => new Map(activeSubmissions);

const performSubmission = async (
  original: LabelReprintTask,
  options: LabelReprintSubmitOptions
): Promise<LabelReprintTask> => {
  let task: LabelReprintTask = {
    ...original,
    status: 'submitting',
    lastError: '',
    lastMessage: '',
    errorCode: undefined,
    retryAllowed: undefined,
    resultUnknown: undefined,
    attemptCount: original.attemptCount + 1,
    updatedAt: new Date().toISOString(),
  };
  try {
    checkActive(options);
    if (task.internalPackageId) task = (await checkInternalLabelPrint(task)) ?? task;
    if (task.internalAction) {
      const finished = await storeInternalLabelPrintTask(task);
      if (finished) return finished;
    }
    const config = options.syncConfig || await loadConfig();
    checkActive(options);
    const configError = getSyncConfigError(config);
    if (configError) {
      throw new LabelReprintSubmissionError(`同步助手配置无效：${configError}。请在设置中核对后重试。`, 'NO_SYNC_CONFIG');
    }
    const baseUrl = getSyncServiceBaseUrl(config);
    const health = await requestJson<ReprintHealth>(
      `${baseUrl}/health`, { method: 'GET',
        ...(config.pairingKey?.trim() ? { headers: getSyncPairingHeaders(config) } : {}) }, NETWORK_CONFIG.HEARTBEAT_TIMEOUT, options
    );
    if (!health.response.ok && health.payload?.code === 'SYNC_PAIRING_CONFIG_ERROR') {
      throw new LabelReprintSubmissionError('同步助手无法读取配对配置，请在电脑端检查配对设置。本次未提交打印。', 'SYNC_PAIRING_CONFIG_ERROR');
    }
    if (health.response.status === 401 ||
        (health.payload?.pairingRequired === true && health.payload.pairingAuthenticated !== true)) {
      throw new LabelReprintSubmissionError('同步助手配对失败，请在设置中核对配对密钥。本次未提交打印。', 'SYNC_PAIRING_REQUIRED');
    }
    if (health.response.status === 403) {
      throw new LabelReprintSubmissionError('同步服务拒绝访问，请核对访问权限。本次未提交打印。', 'SYNC_ACCESS_DENIED');
    }
    if (!health.response.ok || health.payload?.status !== 'ok' || health.payload.serviceId !== 'palm-warehouse-sync') {
      throw new LabelReprintSubmissionError('未连接到同步助手，请确认电脑端已开启同步助手及网络连接。', 'SYNC_UNAVAILABLE');
    }
    const sessionId = health.payload.labelReprintSessionId;
    if (options.validatedSession && sessionId !== options.validatedSession) {
      throw new LabelReprintSubmissionError('同步助手已重启，请重新校验剩余标签后继续。', 'SESSION_CHANGED');
    }
    if (
      health.payload.labelReprintApiVersion !== 1 || typeof sessionId !== 'string' || !sessionId.trim() ||
      !Array.isArray(health.payload.labelReprintSuppliers)
    ) {
      throw new LabelReprintSubmissionError(
        '当前同步助手尚不支持标签补打，请使用包含标签补打功能的同步助手。', 'UNSUPPORTED_HELPER'
      );
    }
    if (task.internalPackageId && health.payload.labelReprintInternal !== true) {
      throw new LabelReprintSubmissionError('当前同步助手尚不支持内部包装标签，请更新同步助手。', 'UNSUPPORTED_HELPER');
    }
    const requestedCopies = requestedLabelCopies(task.internalAction);
    if (task.internalAction === 'reprint' && health.payload.labelReprintInternalReprintSingle !== true) {
      throw new LabelReprintSubmissionError(
        '请更新电脑端同步助手，当前版本不支持管理页单张补打。本次未提交打印。', 'UNSUPPORTED_HELPER'
      );
    }
    if (task.internalAction === 'create' && health.payload.labelReprintInternalCreateSingle !== true) {
      throw new LabelReprintSubmissionError(
        '请更新电脑端同步助手，当前版本不支持新建内部标签单张打印。本次未提交打印。', 'UNSUPPORTED_HELPER'
      );
    }
    if (!task.internalPackageId && !health.payload.labelReprintSuppliers.includes(task.supplier)) {
      throw new LabelReprintSubmissionError(
        `供应商「${task.supplier}」没有可用标签模板，本次未打印。`, 'NO_TEMPLATE', false
      );
    }
    if (isRongpaiSupplier(task.supplier) && task.record.qr_field_count === 8) {
      await assertRongpaiEightPrintSupported(config, health.payload);
      checkActive(options);
    }
    if (task.supplier === DONGWEI_SUPPLIER && task.record.qr_field_count === 6) {
      await assertDongweiSixPrintSupported(config, health.payload);
      checkActive(options);
    }
    if (original.reprintSessionId && original.reprintSessionId !== sessionId && !options.retryConfirmed) {
      throw new LabelReprintSubmissionError(
        '同步助手已重新启动，原任务结果无法确认。请先核对标签是否已出纸，再使用核对后重试。',
        'SESSION_CHANGED', true, true
      );
    }
    task = { ...task, reprintSessionId: sessionId };
    const notificationAction = task.internalAction === 'correction' || task.quantityCorrection
      ? 'quantity' : options.notificationAction ?? 'reprint';
    const { response, payload } = await requestJson<ReprintResponse>(
      `${baseUrl}/label-reprint`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getSyncPairingHeaders(config) },
        body: JSON.stringify({
          print_job_id: task.id,
          reprint_session_id: sessionId,
          record: task.record,
          retry_confirmed: options.retryConfirmed === true,
          ...(requestedCopies === 1
            ? { internal_action: task.internalAction }
            : { notification_action: notificationAction }),
        }),
      },
      NETWORK_CONFIG.SYNC_TIMEOUT,
      options,
      true
    );
    if (!response.ok || payload?.success !== true) {
      throw new LabelReprintSubmissionError(
        payload?.message || '未收到有效的打印结果，请先核对标签是否已出纸，再重试。',
        payload?.code || 'RESULT_UNKNOWN',
        payload?.retryAllowed !== false,
        payload?.resultUnknown ?? true
      );
    }
    const legacyCreateReceipt = task.internalAction === 'create' && payload.duplicate === true && payload.copies === 2;
    if (payload.state !== 'submitted' || payload.jobId !== task.id ||
        (payload.copies !== requestedCopies && !legacyCreateReceipt)) {
      throw new LabelReprintSubmissionError(
        '同步助手返回的打印任务结果不一致，请先核对标签是否已出纸，再重试。',
        'INVALID_RESPONSE', true, true
      );
    }
    return {
      ...task,
      status: 'submitted',
      printedCopies: payload.copies as 1 | 2,
      updatedAt: new Date().toISOString(),
      lastMessage: legacyCreateReceipt ? '该旧任务此前已按两张提交，本次未重复打印，请核对已有标签'
        : payload.duplicate === true
        ? '同步助手已识别为同一任务，请核对已有标签'
        : `已提交${requestedCopies === 1 ? '一' : '两'}张标签，实际出纸请核对`,
      retryAllowed: false,
      resultUnknown: false,
    };
  } catch (error) {
    const failure = error instanceof LabelReprintSubmissionError
      ? error
      : error instanceof InternalPrintMismatchError
      ? new LabelReprintSubmissionError(error.message, 'INTERNAL_LABEL_MISMATCH', false)
      : error instanceof DongweiPrintCompatibilityError
      ? new LabelReprintSubmissionError(error.message, error.code)
      : new LabelReprintSubmissionError(task.internalPackageId && error instanceof Error
        ? error.message : '标签补打提交失败，请检查同步助手后重试。', 'SUBMISSION_FAILED');
    return {
      ...task,
      ...(failure.code === 'SESSION_ROLLED' ? { reprintSessionId: undefined } : {}),
      status: 'failed',
      updatedAt: new Date().toISOString(),
      lastError: original.resultUnknown && !failure.resultUnknown
        ? `${failure.message}\n上次提交的出纸结果仍待核对。` : failure.message,
      errorCode: failure.code,
      retryAllowed: task.internalAction && failure.code === 'CANCELED' ? true : failure.retryAllowed,
      resultUnknown: failure.resultUnknown || original.resultUnknown === true,
    };
  }
};

export const submitLabelReprint = (
  task: LabelReprintTask,
  options: LabelReprintSubmitOptions = {}
): Promise<LabelReprintTask> => {
  if (task.status === 'submitted') return Promise.resolve(task);
  const active = activeSubmissions.get(task.id);
  if (active) return active;
  const finishTracking = trackInternalPrint(task);
  const request = Promise.resolve()
    .then(async () => {
      const result = await performSubmission(task, options);
      if (task.internalAction) {
        try {
          const finished = await storeInternalLabelPrintTask(result);
          if (finished) return finished;
        } catch {
          // Native/SQLite errors may embed SQL parameters, including QR content.
          logger.warn('[标签补打] 保存内部标签打印结果失败，请核对打印任务状态');
          if (result.status === 'submitted') {
            // The helper accepted the job. Keep its task and session identifiers for receipt recovery.
            return {
              ...result,
              status: 'failed' as const,
              errorCode: 'PRINT_RECEIPT_NOT_SAVED',
              lastError: '同步助手已接收打印任务，但本机未能保存回执。请先核对出纸，再在打印任务中处理。',
              retryAllowed: true,
              resultUnknown: true,
            };
          }
        }
      }
      return result;
    })
    .finally(() => {
      if (activeSubmissions.get(task.id) === request) activeSubmissions.delete(task.id);
      finishTracking();
    });
  activeSubmissions.set(task.id, request);
  return request;
};
