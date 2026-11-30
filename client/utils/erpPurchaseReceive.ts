import AsyncStorage from '@react-native-async-storage/async-storage';
import { backendJsonRequest, buildErpProxyPath } from '@/utils/backendApi';
import type { InboundDocumentSummary } from '@/utils/database';
import {
  type ErpAccountConfig,
  type ErpAccountKey,
  assertErpResponseAccount,
  getErpAccountByKey,
  requireErpAccountBackend,
} from '@/utils/erpAccounts';
import { safeJsonParseNullable } from '@/utils/json';
import { logger } from '@/utils/logger';
import { formatUserFacingErrorMessage } from '@/utils/userFacingError';

const PURCHASE_RECEIVE_LIST_PATH = buildErpProxyPath(
  '/tplus/api/v2/PurchaseReceiveOpenApi/FindVoucherList'
);
const PURCHASE_RECEIVE_DETAIL_PATH = buildErpProxyPath(
  '/tplus/api/v2/PurchaseReceiveOpenApi/GetVoucherDTO'
);
const PURCHASE_RECEIVE_STATUS_PATH = buildErpProxyPath(
  '/api/erp/tplus/purchase-receive/statuses'
);
const PURCHASE_RECEIVE_CACHE_PREFIX = 'erp_purchase_receive_v2';
const PURCHASE_RECEIVE_STATUS_CACHE_PREFIX = 'erp_purchase_receive_status_v1';
const PURCHASE_RECEIVE_DETAIL_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

type MaybeRecord = Record<string, unknown>;

type ChanjetProxyResponse = {
  data?: unknown;
  details?: unknown;
  message?: string;
  success?: boolean;
};

type PurchaseReceiveCacheEntry<T> = {
  cachedAt: string;
  data: T;
};

export interface PurchaseReceiveListItem {
  accountKey: ErpAccountKey;
  code: string;
  id: string;
  partnerCode: string;
  partnerName: string;
  stateCode: string;
  stateName: string;
  voucherDate: string;
  warehouseCode: string;
  warehouseName: string;
}

export interface PurchaseReceiveListResult {
  items: PurchaseReceiveListItem[];
  pageIndex: number;
  totalCount: number;
  totalPageNum: number;
}

export const getLocalPurchaseReceiveProgress = (
  account: ErpAccountConfig,
  documents: readonly Pick<InboundDocumentSummary, 'inbound_no' | 'warehouse_name' | 'erp_account_key' | 'completion_status'>[],
) => {
  const partial = new Set<string>();
  const completed = new Set<string>();
  for (const document of documents) {
    const belongsToAccount = document.erp_account_key
      ? document.erp_account_key === account.key
      : document.warehouse_name.trim() === account.expectedWarehouseName;
    const code = document.inbound_no.trim().toUpperCase();
    if (belongsToAccount && code) {
      const codes = document.completion_status === 'partial' ? partial : completed;
      codes.add(code);
    }
  }
  return { partial, completed };
};

const pendingListRequests = new Map<string, Promise<PurchaseReceiveListResult>>();
const pendingListSnapshots = new Map<ErpAccountKey, PurchaseReceiveCacheEntry<PurchaseReceiveListResult>>();
const pendingListRevalidations = new Map<ErpAccountKey, Promise<PurchaseReceiveCacheEntry<PurchaseReceiveListResult>>>();
const automaticPendingListRevalidations = new Map<ErpAccountKey, Promise<PurchaseReceiveCacheEntry<PurchaseReceiveListResult>>>();
const purchaseReceiveStatusRequests = new Map<
  ErpAccountKey,
  Promise<PurchaseReceiveVoucherStatus[]>
>();

export interface PurchaseReceiveVoucherStatus {
  eventId: string;
  messageTime: string;
  orgId: string;
  receivedAt: string;
  status: 'audited' | 'unaudited';
  voucherCode: string;
  voucherDate: string;
  voucherId: string;
}

export interface PurchaseReceiveLine {
  id: string;
  inventoryCode: string;
  inventoryName: string;
  purchaseOrderCode: string;
  quantity: number;
  raw: MaybeRecord;
  sourceVoucherCode: string;
  specification: string;
  unitName: string;
}

export interface PurchaseReceiveVoucher {
  accountKey: ErpAccountKey;
  accountName: string;
  code: string;
  id: string;
  lines: PurchaseReceiveLine[];
  partnerCode: string;
  partnerName: string;
  raw: MaybeRecord;
  sourceVoucherCode: string;
  stateCode: string;
  stateName: string;
  voucherDate: string;
  warehouseCode: string;
  warehouseName: string;
}

export const getPurchaseReceiveBindingLines = (
  voucher: Pick<PurchaseReceiveVoucher, 'accountKey' | 'partnerName' | 'lines'>
): PurchaseReceiveLine[] => {
  if (voucher.accountKey !== 'shanghai-chipmunk' || ![
    '珠海极海半导体有限公司',
    '珠海领芯科技有限公司',
  ].includes(voucher.partnerName.trim())) return voucher.lines;

  // 只有匹配副本使用绑定编码，ERP 原明细和缓存单据保持不变。
  return voucher.lines.map(line => ({
    ...line,
    inventoryCode: line.inventoryCode.trim().replace(/^IC\.M(\d{7}\.\d{2})$/i, 'IC.0$1'),
  }));
};

export const isPurchaseReceiveWarehouseAllowed = (
  account: ErpAccountConfig,
  warehouseName: string
): boolean =>
  account.key !== 'shanghai-chipmunk' ||
  warehouseName.trim() === account.expectedWarehouseName.trim();

const isRecord = (value: unknown): value is MaybeRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asRecord = (value: unknown): MaybeRecord => (isRecord(value) ? value : {});

const asText = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

const asNumber = (value: unknown): number => {
  const parsed = Number(asText(value).replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

const formatPayloadPreview = (value: unknown): string => {
  if (typeof value === 'string') {
    return value.replace(/\s+/g, ' ').slice(0, 180);
  }

  try {
    return JSON.stringify(value).slice(0, 260);
  } catch {
    return String(value).slice(0, 180);
  }
};

const extractChanjetPayload = (response: unknown): MaybeRecord => {
  if (!isRecord(response)) {
    throw new Error(`采购入库接口返回结构异常：${formatPayloadPreview(response)}`);
  }

  const proxy = response as ChanjetProxyResponse;
  if (proxy.success === false) {
    throw new Error(
      (asText(proxy.message)
        ? formatUserFacingErrorMessage(proxy.message, '后端ERP代理请求失败')
        : '') || `后端ERP代理请求失败：${formatPayloadPreview(proxy.details || response)}`
    );
  }

  const payload = isRecord(proxy.data) ? proxy.data : response;
  if (asText(payload.code) !== '0') {
    const upstreamMessage = asText(payload.message)
      ? formatUserFacingErrorMessage(payload.message, 'ERP未提供具体错误原因')
      : '';
    throw new Error(`采购入库接口查询失败${upstreamMessage ? `：${upstreamMessage}` : ''}`);
  }

  return payload;
};

const normalizeColumnName = (value: string): string =>
  value.toLowerCase().replace(/^rdrecord/, '').replace(/[^a-z0-9]/g, '');

const readListCell = (row: unknown[], columnIndex: Map<string, number>, columnName: string): string => {
  const index = columnIndex.get(normalizeColumnName(columnName));
  return index === undefined ? '' : asText(row[index]);
};

const mapPurchaseReceiveLine = (value: unknown): PurchaseReceiveLine => {
  const raw = asRecord(value);
  const inventory = asRecord(raw.Inventory);
  const unit = asRecord(raw.Unit);

  return {
    id: asText(raw.ID || raw.Code),
    inventoryCode: asText(inventory.Code),
    inventoryName: asText(inventory.Name),
    purchaseOrderCode: asText(raw.PurchaseOrderCode),
    quantity: asNumber(raw.Quantity),
    raw,
    sourceVoucherCode: asText(raw.SourceVoucherCode),
    specification: asText(inventory.Specification),
    unitName: asText(unit.Name),
  };
};

export const mapPurchaseReceiveVoucher = (
  account: ErpAccountConfig,
  value: MaybeRecord
): PurchaseReceiveVoucher => {
  const partner = asRecord(value.Partner);
  const warehouse = asRecord(value.Warehouse);
  const voucherState = asRecord(value.VoucherState);
  const details = Array.isArray(value.RDRecordDetails) ? value.RDRecordDetails : [];

  return {
    accountKey: account.key,
    accountName: account.name,
    code: asText(value.Code),
    id: asText(value.ID),
    lines: details.map(mapPurchaseReceiveLine),
    partnerCode: asText(partner.Code),
    partnerName: asText(partner.Name),
    raw: value,
    sourceVoucherCode: asText(value.SourceVoucherCode),
    stateCode: asText(voucherState.Code),
    stateName: asText(voucherState.Name),
    voucherDate: asText(value.VoucherDate),
    warehouseCode: asText(warehouse.Code),
    warehouseName: asText(warehouse.Name),
  };
};

const getListCacheKey = (accountKey: ErpAccountKey) =>
  `${PURCHASE_RECEIVE_CACHE_PREFIX}:pending:${accountKey}`;

const getAutomaticListAttemptKey = (accountKey: ErpAccountKey) =>
  `${PURCHASE_RECEIVE_CACHE_PREFIX}:automatic-attempt:${accountKey}`;

const getLocalDateKey = (value: string | number = Date.now()) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
    : '';
};

const getDetailCacheKey = (accountKey: ErpAccountKey, voucherCode: string) =>
  `${PURCHASE_RECEIVE_CACHE_PREFIX}:detail:${accountKey}:${voucherCode.trim().toUpperCase()}`;

const getStatusCacheKey = (accountKey: ErpAccountKey) =>
  `${PURCHASE_RECEIVE_STATUS_CACHE_PREFIX}:${accountKey}`;

const readCache = async <T>(key: string): Promise<PurchaseReceiveCacheEntry<T> | null> => {
  try {
    const text = await AsyncStorage.getItem(key);
    const entry = text ? safeJsonParseNullable<PurchaseReceiveCacheEntry<T>>(text, key) : null;
    const cachedAt = entry && typeof entry.cachedAt === 'string' ? Date.parse(entry.cachedAt) : NaN;
    return cachedAt <= Date.now() ? entry : null;
  } catch (error) {
    logger.warn('[采购入库] 缓存读取失败，将重新查询', error);
    return null;
  }
};

const writeCache = async <T>(key: string, data: T): Promise<PurchaseReceiveCacheEntry<T>> => {
  const entry = { cachedAt: new Date().toISOString(), data };
  try {
    await AsyncStorage.setItem(key, JSON.stringify(entry));
  } catch (error) {
    logger.warn('[采购入库] 缓存写入失败，本次继续使用查询结果', error);
  }
  return entry;
};

export const getPendingPurchaseReceivesSnapshot = (accountKey: ErpAccountKey) =>
  pendingListSnapshots.get(accountKey) || null;

export const loadCachedPendingPurchaseReceives = async (accountKey: ErpAccountKey) => {
  const memory = getPendingPurchaseReceivesSnapshot(accountKey);
  if (memory) return memory;
  const cached = await readCache<PurchaseReceiveListResult>(getListCacheKey(accountKey));
  // A completed network refresh must win over an older disk read.
  const refreshed = getPendingPurchaseReceivesSnapshot(accountKey);
  if (refreshed) return refreshed;
  const account = getErpAccountByKey(accountKey);
  if (!cached || !account || !Array.isArray(cached.data?.items) ||
      !cached.data.items.every(item => item?.accountKey === accountKey &&
        typeof item.code === 'string' && item.code.trim() && typeof item.warehouseName === 'string' &&
        typeof item.partnerName === 'string' && typeof item.voucherDate === 'string')) {
    return null;
  }

  const snapshot = {
    ...cached,
    data: {
      ...cached.data,
      items: cached.data.items.filter((item) =>
        isPurchaseReceiveWarehouseAllowed(account, item.warehouseName)
      ),
    },
  };
  pendingListSnapshots.set(accountKey, snapshot);
  return snapshot;
};

export const savePendingPurchaseReceivesCache = async (
  accountKey: ErpAccountKey,
  data: PurchaseReceiveListResult
) => {
  const snapshot = await writeCache(getListCacheKey(accountKey), data);
  pendingListSnapshots.set(accountKey, snapshot);
  return snapshot;
};

export const loadCachedPurchaseReceiveVoucher = async (
  accountKey: ErpAccountKey,
  voucherCode: string
) => {
  const cacheKey = getDetailCacheKey(accountKey, voucherCode);
  const cached = await readCache<PurchaseReceiveVoucher>(cacheKey);
  if (!cached) {
    return null;
  }

  const cachedAt = Date.parse(cached.cachedAt);
  if (Date.now() - cachedAt > PURCHASE_RECEIVE_DETAIL_CACHE_TTL_MS) {
    // A live lookup replaces this entry. Deleting it here could race a newer write.
    return null;
  }

  const account = getErpAccountByKey(accountKey);
  const voucher = cached.data;
  if (!account || voucher?.accountKey !== accountKey ||
      typeof voucher.code !== 'string' || voucher.code.trim().toUpperCase() !== voucherCode.trim().toUpperCase() ||
      voucher.warehouseName !== account.expectedWarehouseName ||
      voucher.stateCode !== '00' || typeof voucher.partnerName !== 'string' || !Array.isArray(voucher.lines) ||
      !voucher.lines.every(line => line && typeof line.inventoryCode === 'string' &&
        typeof line.inventoryName === 'string' && typeof line.specification === 'string' &&
        Number.isFinite(line.quantity))) {
    return null;
  }

  return cached;
};

export const savePurchaseReceiveVoucherCache = (voucher: PurchaseReceiveVoucher) =>
  writeCache(getDetailCacheKey(voucher.accountKey, voucher.code), voucher);

export const loadCachedPurchaseReceiveVoucherStatuses = async (accountKey: ErpAccountKey) => {
  const cached = await readCache<PurchaseReceiveVoucherStatus[]>(getStatusCacheKey(accountKey));
  return cached && Array.isArray(cached.data) && cached.data.every(item =>
    typeof item?.voucherCode === 'string' && item.voucherCode.trim() &&
    (item.status === 'audited' || item.status === 'unaudited')
  ) ? cached : null;
};

export const savePurchaseReceiveVoucherStatusesCache = (
  accountKey: ErpAccountKey,
  statuses: PurchaseReceiveVoucherStatus[]
) => writeCache(getStatusCacheKey(accountKey), statuses);

export const fetchPurchaseReceiveVoucherStatuses = async (
  account: ErpAccountConfig
): Promise<PurchaseReceiveVoucherStatus[]> => {
  const existingRequest = purchaseReceiveStatusRequests.get(account.key);
  if (existingRequest) {
    return existingRequest;
  }

  const request = (async () => {
    const response = await backendJsonRequest<unknown>(PURCHASE_RECEIVE_STATUS_PATH, {
      baseUrl: requireErpAccountBackend(account),
      body: {},
      erpAccountKey: account.key,
    });
    if (!isRecord(response)) {
      throw new Error(`采购入库审核状态返回异常：${formatPayloadPreview(response)}`);
    }
    if (response.success === false) {
      throw new Error(
        asText(response.message)
          ? formatUserFacingErrorMessage(response.message, '采购入库审核状态读取失败')
          : '采购入库审核状态读取失败'
      );
    }

    assertErpResponseAccount(response, account);
    if (!Array.isArray(response.statuses)) throw new Error('ERP未返回采购入库审核状态列表，请重新查询');
    return response.statuses
      .map((value): PurchaseReceiveVoucherStatus => {
        const status = asRecord(value);
        const voucherCode = asText(status.voucherCode).toUpperCase();
        const statusValue = status.status;
        if (
          !voucherCode ||
          (statusValue !== 'audited' && statusValue !== 'unaudited')
        ) {
          throw new Error('ERP返回的采购入库审核状态缺少单号或有效状态，请重新查询');
        }

        return {
          eventId: asText(status.eventId),
          messageTime: asText(status.messageTime),
          orgId: asText(status.orgId),
          receivedAt: asText(status.receivedAt),
          status: statusValue,
          voucherCode,
          voucherDate: asText(status.voucherDate),
          voucherId: asText(status.voucherId),
        };
      });
  })();

  purchaseReceiveStatusRequests.set(account.key, request);
  try {
    return await request;
  } finally {
    if (purchaseReceiveStatusRequests.get(account.key) === request) {
      purchaseReceiveStatusRequests.delete(account.key);
    }
  }
};

export const fetchPendingPurchaseReceives = async (
  account: ErpAccountConfig,
  pageIndex = 0,
  pageSize = 100,
  options: { bypassCache?: boolean } = {}
): Promise<PurchaseReceiveListResult> => {
  const requestKey = `${account.key}:${pageIndex}:${pageSize}:${
    options.bypassCache ? 'bypass' : 'default'
  }`;
  const existingRequest = pendingListRequests.get(requestKey);
  if (existingRequest) {
    return existingRequest;
  }

  const request = (async (): Promise<PurchaseReceiveListResult> => {
    const response = await backendJsonRequest<unknown>(PURCHASE_RECEIVE_LIST_PATH, {
      baseUrl: requireErpAccountBackend(account),
      body: {
        pageSize,
        pageIndex,
        selectFields: [
          'RDRecord.Code',
          'RDRecord.ID',
          'RDRecord.VoucherDate',
          'RDRecord.Partner.Code',
          'RDRecord.Partner.Name',
          'RDRecord.Warehouse.Code',
          'RDRecord.Warehouse.Name',
          'RDRecord.VoucherState.Code',
          'RDRecord.VoucherState.Name',
        ],
        paramDic: {
          'RDRecord.VoucherState.Code': [
            {
              text: '未审',
              value: '00',
            },
          ],
        },
      },
      erpAccountKey: account.key,
      erpCacheMode: options.bypassCache ? 'bypass' : 'default',
    });
    assertErpResponseAccount(response, account);
    const payload = extractChanjetPayload(response);
    const data = asRecord(payload.data);
    if (!Array.isArray(data.Columns) || !Array.isArray(data.Rows)) {
      throw new Error('ERP未返回完整的采购入库列表，请重新刷新');
    }
    const columns = data.Columns.map(asText);
    const rows = data.Rows;
    const totalCount = asNumber(data.TotalCount);
    const totalPageNum = asNumber(data.TotalPageNum);
    if (!rows.length && (totalCount > pageIndex * pageSize || totalPageNum > pageIndex + 1)) {
      throw new Error('ERP采购入库列表返回空页，与总数不符，请重新刷新');
    }
    if (!columns.length && !rows.length && (data.TotalCount === 0 || data.TotalCount === '0')) {
      return { items: [], pageIndex, totalCount: 0, totalPageNum: 0 };
    }
    const columnIndex = new Map(
      columns.map((column, index) => [normalizeColumnName(column), index])
    );

    const required = account.key === 'shanghai-chipmunk' ? ['code', 'warehousename'] : ['code'];
    if (required.some(key => !columnIndex.has(key)) ||
        (!columnIndex.has('voucherstatecode') && !columnIndex.has('voucherstatename')) ||
        rows.some(row => !Array.isArray(row) || required.some(key => !readListCell(row, columnIndex, key)) ||
          (!readListCell(row, columnIndex, 'voucherstatecode') && !readListCell(row, columnIndex, 'voucherstatename')))) {
      throw new Error('ERP采购入库列表缺少单号、仓库或审核状态，请重新刷新');
    }

    const items = rows
      .map((row) => ({
        accountKey: account.key,
        code: readListCell(row, columnIndex, 'code'),
        id: readListCell(row, columnIndex, 'id'),
        partnerCode: readListCell(row, columnIndex, 'partnercode'),
        partnerName: readListCell(row, columnIndex, 'partnername'),
        stateCode: readListCell(row, columnIndex, 'voucherstatecode'),
        stateName: readListCell(row, columnIndex, 'voucherstatename'),
        voucherDate: readListCell(row, columnIndex, 'voucherdate'),
        warehouseCode: readListCell(row, columnIndex, 'warehousecode'),
        warehouseName: readListCell(row, columnIndex, 'warehousename'),
      }))
      .filter((item) => item.code)
      .filter((item) => item.stateCode === '00' || item.stateName === '未审')
      .filter((item) =>
        isPurchaseReceiveWarehouseAllowed(account, item.warehouseName)
      );

    return {
      items,
      pageIndex,
      totalCount,
      totalPageNum,
    };
  })();

  pendingListRequests.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (pendingListRequests.get(requestKey) === request) {
      pendingListRequests.delete(requestKey);
    }
  }
};

export const fetchAllPendingPurchaseReceives = async (
  account: ErpAccountConfig,
  options: { bypassCache?: boolean } = {}
): Promise<PurchaseReceiveListResult> => {
  const pageSize = 100;
  const first = await fetchPendingPurchaseReceives(account, 0, pageSize, options);
  const items = new Map(first.items.map(item => [item.code.trim().toUpperCase(), item]));
  const pageCount = (result: PurchaseReceiveListResult) =>
    Math.max(1, Math.ceil(result.totalPageNum), Math.ceil(result.totalCount / pageSize));
  let totalPages = pageCount(first);
  for (let page = 1; page < totalPages; page += 1) {
    // 不用筛选后的 items.length 判断末页，其他仓库可能占满前面的页。
    if (!Number.isFinite(totalPages) || totalPages > 100) {
      throw new Error('ERP未审单据超过100页，请缩小ERP未审范围后重试，未更新不完整列表');
    }
    const result = await fetchPendingPurchaseReceives(account, page, pageSize, options);
    result.items.forEach(item => items.set(item.code.trim().toUpperCase(), item));
    totalPages = Math.max(totalPages, pageCount(result));
  }
  return { ...first, items: [...items.values()], totalPageNum: totalPages };
};

const refreshPendingPurchaseReceives = async (
  account: ErpAccountConfig
): Promise<PurchaseReceiveCacheEntry<PurchaseReceiveListResult>> => {
  const existing = pendingListRevalidations.get(account.key);
  if (existing) return existing;
  const request = (async () => {
    // Publish only after every ERP page succeeds. A failed refresh keeps the last snapshot.
    const data = await fetchAllPendingPurchaseReceives(account, { bypassCache: true });
    return savePendingPurchaseReceivesCache(account.key, data);
  })();
  pendingListRevalidations.set(account.key, request);
  try {
    return await request;
  } finally {
    if (pendingListRevalidations.get(account.key) === request) {
      pendingListRevalidations.delete(account.key);
    }
  }
};

export const revalidatePendingPurchaseReceives = async (
  account: ErpAccountConfig,
  options: { forceRefresh?: boolean } = {}
): Promise<PurchaseReceiveCacheEntry<PurchaseReceiveListResult>> => {
  // Manual refresh shares a real network request, but never an automatic cache-only check.
  requireErpAccountBackend(account);
  const existing = pendingListRevalidations.get(account.key);
  if (existing) return existing;
  if (options.forceRefresh) return refreshPendingPurchaseReceives(account);

  const automatic = automaticPendingListRevalidations.get(account.key);
  if (automatic) return automatic;
  const request = (async () => {
    const cached = await loadCachedPendingPurchaseReceives(account.key);
    const today = getLocalDateKey();
    const attemptKey = getAutomaticListAttemptKey(account.key);
    const onAttemptStorageError = (error: unknown) => {
      logger.warn('[采购入库] 无法确认自动加载次数', error);
      const fallback = pendingListRevalidations.get(account.key) || getPendingPurchaseReceivesSnapshot(account.key) || cached;
      if (fallback) return fallback;
      throw new Error('无法确认今天是否已自动加载采购单，请点击刷新手动查询');
    };
    let lastAttemptDay: string | null;
    try {
      lastAttemptDay = await AsyncStorage.getItem(attemptKey);
    } catch (error) {
      return onAttemptStorageError(error);
    }
    const concurrent = pendingListRevalidations.get(account.key);
    if (concurrent) return concurrent;
    const latest = getPendingPurchaseReceivesSnapshot(account.key) || cached;
    // Today's manual refresh or persisted cache also fulfils today's automatic preload.
    if (latest && getLocalDateKey(latest.cachedAt) === today) return latest;
    if (lastAttemptDay === today) {
      if (latest) return latest;
      throw new Error('今天已尝试自动加载采购单，暂无可用列表，请点击刷新重试');
    }

    // Reserve before calling ERP so failures and app restarts cannot repeatedly spend quota.
    try {
      await AsyncStorage.setItem(attemptKey, today);
    } catch (error) {
      return onAttemptStorageError(error);
    }
    const afterReservation = pendingListRevalidations.get(account.key);
    if (afterReservation) return afterReservation;
    const updated = getPendingPurchaseReceivesSnapshot(account.key);
    if (updated && getLocalDateKey(updated.cachedAt) === today) return updated;
    return refreshPendingPurchaseReceives(account);
  })();
  automaticPendingListRevalidations.set(account.key, request);
  try {
    return await request;
  } finally {
    if (automaticPendingListRevalidations.get(account.key) === request) {
      automaticPendingListRevalidations.delete(account.key);
    }
  }
};

export const fetchPurchaseReceiveVoucher = async (
  account: ErpAccountConfig,
  voucherCode: string,
  options: { bypassCache?: boolean } = {}
): Promise<PurchaseReceiveVoucher> => {
  const normalizedCode = voucherCode.trim().toUpperCase();

  if (!normalizedCode) {
    throw new Error('采购入库单号不能为空');
  }

  const response = await backendJsonRequest<unknown>(PURCHASE_RECEIVE_DETAIL_PATH, {
    baseUrl: requireErpAccountBackend(account),
    body: {
      param: {
        voucherCode: normalizedCode,
      },
    },
    erpAccountKey: account.key,
    erpCacheMode: options.bypassCache ? 'bypass' : 'default',
  });
  assertErpResponseAccount(response, account);
  const payload = extractChanjetPayload(response);
  const voucher = mapPurchaseReceiveVoucher(account, asRecord(payload.data));

  if (!voucher.code) {
    throw new Error(`采购入库单查询失败（账套：${account.name}，单号：${normalizedCode}）`);
  }
  if (voucher.code.trim().toUpperCase() !== normalizedCode) {
    throw new Error(
      `ERP返回单号与所选单号不一致：选择 ${normalizedCode}，返回 ${voucher.code}`
    );
  }
  if (voucher.stateCode !== '00') {
    throw new Error(`${voucher.code} 当前状态为${voucher.stateName || voucher.stateCode}，不再允许扫码入库`);
  }
  if (voucher.warehouseName !== account.expectedWarehouseName) {
    throw new Error(
      `${account.name} 单据仓库应为 ${account.expectedWarehouseName}，实际为 ${voucher.warehouseName}`
    );
  }

  return voucher;
};
