import { receiptWarning, recordAcceptedDocument } from '@/utils/documentSyncReceipt';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionChevron } from '@/components/AppMotion';
import { MotionCollapse } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { memo, useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { View, Text, FlatList, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useConfirmedRouteExit } from '@/hooks/useConfirmedRouteExit';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { useTheme } from '@/hooks/useTheme';
import type { Theme } from '@/constants/theme';
import { Screen } from '@/components/Screen';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AggregatedRecordItem } from '@/components/AggregatedRecordItem';
import {
  UiPageHeader,
  UiWorkflowSummary,
} from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { WarehouseWorkActions, WarehouseWorkHeader, WarehouseWorkPanel } from '@/components/WarehouseWorkPanel';
import { WarehouseConnectionStatus } from '@/components/WarehouseConnectionStatus';
import { createStyles } from './styles';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { workDraftStorage as AsyncStorage } from '@/utils/workDraftIsolation';
import { safeJsonParseNullable } from '@/utils/json';
import { getPortableSetting } from '@/utils/portableSettings';
import { logger } from '@/utils/logger';
import {
  Warehouse,
  getAllWarehouses,
  addInboundRecordsBatch,
  type InboundRecord,
  detectRule,
  getActiveRules,
  parseWithRule,
  FIELD_LABELS,
  assertPackageIsNotSplit,
  checkInboundPackageExists,
  checkInboundTraceNoExists,
  matchesLegacyPackage,
  QRCodeRuleConflictError,
  getInventoryCodeByModel,
  generateId,
  updateInboundDocumentSyncStatus,
  getInboundRecordsByNo,
  getInboundArchiveSnapshot,
} from '@/utils/database';
import { isQRCode, recoverConfirmedScannerContent, shouldWaitForQRCodeContinuation } from '@/utils/qrcodeParser';
import { buildPackageKey, packageFieldValue, packageKeysMatch } from '@/utils/packageRecognition';
import { parseQuantity } from '@/utils/quantity';

import { AppIcon } from '@/components/AppIcon';
import {
  feedbackSuccess,
  feedbackError,
  feedbackWarning,
  feedbackDuplicate,
  feedbackInboundComplete,
  feedbackClear,
  feedbackClearFailed,
  feedbackNotBound,
  feedbackNotInOrder,
  feedbackOverQuantity,
  feedbackDeleted,
} from '@/utils/feedback';
import { useToast } from '@/utils/toast';
import { useScannerSession } from '@/hooks/useScannerSession';
import { Str } from '@/resources/strings';
import { formatDate } from '@/utils/time';
import { STORAGE_KEYS } from '@/constants/config';

import { formatSyncErrorMessage, syncExcelToComputer } from '@/utils/excel';
import {
  buildInboundExportFileNameFromNo,
  buildInboundSheets,
  inboundSyncContentVersion,
  type InboundArchive,
  type InboundExportRecord,
} from '@/utils/inboundExport';
import type { SyncConfig } from '@/constants/config';
import {
  hasMatchingTraceNo,
  sanitizeStructuredScannerInput,
} from '@/utils/scannerInput';
import { buildOutboundProgress as buildInboundProgress } from '@/utils/outboundProgress';
import {
  getErpAccountByKey,
  type ErpAccountConfig,
  type ErpAccountKey,
} from '@/utils/erpAccounts';
import {
  fetchPurchaseReceiveVoucherStatuses,
  fetchPurchaseReceiveVoucher,
  getPurchaseReceiveBindingLines,
  loadCachedPurchaseReceiveVoucher,
  loadCachedPurchaseReceiveVoucherStatuses,
  savePurchaseReceiveVoucherCache,
  savePurchaseReceiveVoucherStatusesCache,
  type PurchaseReceiveVoucher,
} from '@/utils/erpPurchaseReceive';
import { formatUserFacingErrorMessage } from '@/utils/userFacingError';
import { buildRuleConflictDiagnostic, formatRuleConflictDiagnostic } from '@/utils/ruleConflictDiagnosis';
import { assertRuleSupplierForScan, RuleSupplierValidationError } from '@/utils/ruleSupplierValidation';
import {
  buildInboundModelKey,
  buildInboundModelVersionKey,
  normalizeInboundModel,
  normalizeInboundVersion,
} from '@/utils/inboundRecords';

// 扫描记录类型
interface ScanRecord {
  id: string;
  model: string;
  batch: string;
  quantity: number;
  scanTime: string;
  rawContent: string;
  inventoryCode?: string;
  supplier?: string;
  ruleId?: string;
  ruleName?: string;
  // 扩展字段
  package?: string;
  version?: string;
  productionDate?: string;
  traceNo?: string;
  sourceNo?: string;
  package_key?: string;
  // 占位字段解析值（仅用于兼容和排查，不展示、不导出）
  customFields?: Record<string, string>;
  // 是否已确认
  confirmed?: boolean;
  saved?: boolean;
}

type PendingInboundScan = {
  code: string;
  confirmedNativePrefix: string | null;
  validatedRecord?: ScanRecord;
};

const savedRecordToScan = (record: InboundRecord): ScanRecord => ({
  id: record.id, model: record.scan_model, inventoryCode: record.inventory_code,
  batch: record.batch || '', quantity: record.quantity, scanTime: record.scanned_at || '',
  rawContent: record.rawContent || '', version: record.version, package: record.package,
  productionDate: record.productionDate, traceNo: record.traceNo, sourceNo: record.sourceNo,
  ruleId: record.rule_id, ruleName: record.rule_name, customFields: record.customFields,
  package_key: record.package_key || undefined, saved: true,
});

type InboundAggregatedRecord = {
  model: string;
  version: string;
  records: ScanRecord[];
  totalQuantity: number;
  count: number;
};

type InboundErpLineProgress = {
  inventoryCode: string;
  key: string;
  remainingQuantity: number;
  requiredQuantity: number;
  scannedRecords: ScanRecord[];
  scannedQuantity: number;
  specification: string;
  status: 'complete' | 'partial' | 'pending' | 'over' | 'unmatched' | 'invalid';
  unitName: string;
};

const normalizeInventoryCode = (value?: string | null) =>
  (value || '').trim();
const getInventoryCodeMatchKey = (value?: string | null) =>
  normalizeInventoryCode(value).toUpperCase();

const normalizeInboundDraftRecords = async (records: readonly ScanRecord[]) => {
  const inventoryCodeRequests = new Map<string, Promise<string | null>>();

  return await Promise.all(
    records.map(async (record) => {
      const model = normalizeInboundModel(record.model);
      const version = normalizeInboundVersion(record.version);
      let inventoryCode = normalizeInventoryCode(record.inventoryCode);

      if (!inventoryCode && model) {
        const key = buildInboundModelVersionKey(model, version);
        let request = inventoryCodeRequests.get(key);
        if (!request) {
          request = getInventoryCodeByModel(model, version);
          inventoryCodeRequests.set(key, request);
        }
        inventoryCode = normalizeInventoryCode(await request);
      }

      return {
        ...record,
        model,
        version: version || undefined,
        inventoryCode: inventoryCode || undefined,
      };
    })
  );
};

const INBOUND_RECORD_SIGNATURE_FIELDS = [
  'id',
  'version',
  'batch',
  'productionDate',
  'quantity',
] as const;

interface InboundErpLineRowProps {
  item: InboundErpLineProgress;
  isExpanded: boolean;
  styles: ReturnType<typeof createStyles>;
  theme: Theme;
  toggleExpand: (key: string) => void;
  handleDeleteRecord: (record: ScanRecord) => void;
}

const InboundErpLineRow = memo(function InboundErpLineRow({
  item, isExpanded, styles, theme, toggleExpand, handleDeleteRecord,
}: InboundErpLineRowProps) {
  const progressRatio =
    item.requiredQuantity > 0
      ? Math.min(1, Math.max(0, item.scannedQuantity / item.requiredQuantity))
      : 0;
  const statusMeta =
    item.status === 'complete'
      ? { label: '完成', color: theme.success }
      : item.status === 'partial'
        ? { label: '进行中', color: theme.primary }
        : item.status === 'pending'
          ? { label: '待扫', color: theme.textMuted }
          : { label: item.status === 'over' ? '超出应入数量' : item.status === 'unmatched' ? '已不在本单' : '数量异常', color: theme.error };

  return (
    <View style={styles.erpLineCard}>
      <TouchableOpacity
        style={styles.erpLineMain}
        activeOpacity={0.86}
        onPress={() => toggleExpand(item.key)}
      >
        <View style={styles.erpLineContent}>
          <Text style={styles.erpLineCode} numberOfLines={2} ellipsizeMode="tail">
            {item.specification || '物料明细'}
          </Text>
          <View style={styles.erpLineProgressTrack}>
            <View
              style={[
                styles.erpLineProgressFill,
                { backgroundColor: statusMeta.color, flex: progressRatio },
              ]}
            />
            <View style={{ flex: 1 - progressRatio }} />
          </View>
          <View style={styles.erpLineMetaRow}>
            <Text style={styles.erpLineMetaText}>
              应入 {item.requiredQuantity.toLocaleString()} / 已扫{' '}
              {item.scannedQuantity.toLocaleString()}
            </Text>
            <Text style={[styles.erpLineMetaText, { color: statusMeta.color }]}>
              剩余 {Math.max(0, item.remainingQuantity).toLocaleString()} · {statusMeta.label}
            </Text>
          </View>
        </View>
        <MotionChevron expanded={Boolean(isExpanded)} collapsed="down" size={17} color={theme.textMuted} />
      </TouchableOpacity>
      {<MotionCollapse open={Boolean(isExpanded)}>{isExpanded ? (
        <View style={styles.erpLineDetails}>
          {item.scannedRecords.length > 0 ? (
            item.scannedRecords.map((record) => (
              <TouchableOpacity
                key={record.id}
                style={styles.erpLineDetailItem}
                activeOpacity={0.86}
                onLongPress={() => handleDeleteRecord(record)}
                delayLongPress={500}
              >
                <Text style={styles.detailText}>
                  {record.model}{record.version ? ` / ${record.version}` : ''} · 数量{' '}
                  {record.quantity.toLocaleString()} · {record.saved ? '已保存' : '本次扫描'}
                </Text>
                <Text style={styles.detailText}>
                  批次: {record.batch || '-'} | 追溯码: {record.traceNo || '-'}
                </Text>
              </TouchableOpacity>
            ))
          ) : (
            <Text style={styles.erpLineEmptyText}>尚未扫描本物料</Text>
          )}
        </View>
      ) : null}</MotionCollapse>}
    </View>
  );
});

export default function InboundScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const alert = useCustomAlert({ persistentErrors: true });
  const { showConfirm } = alert;
  const router = useSafeRouter();
  // 弹窗与路由 Hook 返回对象会随渲染更新；扫码回调通过 Ref 获取最新实例，避免高频扫码链路反复重建。
  const alertRef = useRef(alert);
  const routerRef = useRef(router);
  useEffect(() => {
    alertRef.current = alert;
    routerRef.current = router;
  }, [alert, router]);
  const routeParams = useSafeSearchParams<{ accountKey?: ErpAccountKey; voucherCode?: string }>();
  const selectedVoucherCode = (routeParams.voucherCode || '').trim().toUpperCase();
  const selectedAccountKey = routeParams.accountKey;

  // 输入
  const inputRef = useRef<WarehouseScanInputHandle>(null);
  const processingRef = useRef(false);
  const sessionIdRef = useRef(0);
  const draftReadyRef = useRef(false);
  const [draftReady, setDraftReady] = useState(false);
  const activeRulesRef = useRef<Awaited<ReturnType<typeof getActiveRules>> | null>(null);
  const inventoryBindingsRef = useRef(new Map<string, string>());
  const inboundDraftWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const draftWritesRef = useRef(0);
  const verifyingReceiptRef = useRef(false);
  const receiptWriteRef = useRef<Promise<boolean> | null>(null);
  const postProcessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenActiveRef = useRef(true);
  const isSessionActive = useCallback((id: number) =>
    screenActiveRef.current && sessionIdRef.current === id, []);
  const scannerFocusBlockedRef = useRef(false);
  const scanQueueRef = useRef<PendingInboundScan[]>([]);
  const pausedScanScopeRef = useRef<{
    draftScope: string;
    warehouseId: string;
    reason: 'rule-validation' | 'draft-write';
  } | null>(null);
  const [pausedScanCount, setPausedScanCount] = useState(0);
  const inboundDraftScope = `${selectedAccountKey || ''}:${selectedVoucherCode}`;
  // 仓库
  const [currentWarehouse, setCurrentWarehouse] = useState<Warehouse | null>(null);

  // 当前供应商（从物料管理获取）
  const [currentSupplier, setCurrentSupplier] = useState<string | null>(null);

  // 入库单号
  const [inboundNo, setInboundNo] = useState('');
  const erpVoucherRef = useRef<PurchaseReceiveVoucher | null>(null);
  const [erpVoucher, setErpVoucher] = useState<PurchaseReceiveVoucher | null>(null);
  const [erpVoucherFromCache, setErpVoucherFromCache] = useState(false);
  const [erpVoucherLoading, setErpVoucherLoading] = useState(Boolean(selectedVoucherCode));
  const [checkingVoucherOnSave, setCheckingVoucherOnSave] = useState(false);
  const [erpVoucherError, setErpVoucherError] = useState('');

  const setActiveErpVoucher = useCallback((voucher: PurchaseReceiveVoucher | null, fromCache = false) => {
    erpVoucherRef.current = voucher;
    setErpVoucher(voucher);
    setErpVoucherFromCache(fromCache);
  }, []);

  // AsyncStorage Key
  const INBOUND_SCAN_RECORDS_KEY = 'inbound_scan_records';
  const INBOUND_PENDING_DATA_KEY = 'inbound_pending_data';
  const getLegacyInboundDraftKeys = useCallback(
    (warehouseId?: string | null) => {
      if (!warehouseId) {
        return {
          recordsKey: INBOUND_SCAN_RECORDS_KEY,
          pendingKey: INBOUND_PENDING_DATA_KEY,
        };
      }

      const voucherScope = selectedVoucherCode ? `:${selectedVoucherCode}` : '';
      return {
        recordsKey: `${INBOUND_SCAN_RECORDS_KEY}:${warehouseId}${voucherScope}`,
        pendingKey: `${INBOUND_PENDING_DATA_KEY}:${warehouseId}${voucherScope}`,
      };
    },
    [selectedVoucherCode]
  );
  const getInboundDraftKeys = useCallback(
    (warehouseId?: string | null) => {
      if (!warehouseId) {
        return {
          recordsKey: INBOUND_SCAN_RECORDS_KEY,
          pendingKey: INBOUND_PENDING_DATA_KEY,
        };
      }

      const voucherScope = selectedVoucherCode ? `:${selectedVoucherCode}` : '';
      const accountScope = selectedAccountKey || 'unscoped';
      return {
        recordsKey: `${INBOUND_SCAN_RECORDS_KEY}:${accountScope}:${warehouseId}${voucherScope}`,
        pendingKey: `${INBOUND_PENDING_DATA_KEY}:${accountScope}:${warehouseId}${voucherScope}`,
      };
    },
    [selectedAccountKey, selectedVoucherCode]
  );

  const enqueueInboundDraftWrite = useCallback(
    (operation: () => Promise<void>): Promise<void> => {
      draftWritesRef.current += 1;
      const nextWrite = inboundDraftWriteQueueRef.current
        .catch(() => undefined)
        .then(operation)
        .finally(() => { draftWritesRef.current -= 1; });
      inboundDraftWriteQueueRef.current = nextWrite.then(
        () => undefined,
        () => undefined
      );
      return nextWrite;
    },
    []
  );

  // 扫描记录
  const [scanRecords, setScanRecords] = useState<ScanRecord[]>([]);
  const scanRecordsRef = useRef<ScanRecord[]>([]);
  const [savedInboundRecords, setSavedInboundRecords] = useState<InboundRecord[]>([]);
  const savedInboundRecordsRef = useRef<InboundRecord[]>([]);
  const allScanRecords = useMemo(() => [...savedInboundRecords.map(savedRecordToScan), ...scanRecords], [savedInboundRecords, scanRecords]);
  const visibleDraftScopeRef = useRef('');
  const [saving, setSaving] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [leaveAfterSave, setLeaveAfterSave] = useState(false);
  const saveInProgressRef = useRef(false);
  const { inputValue, liveInputValueRef, resetScannerInput, handleInputChange, handleSubmitEditing } = useScannerSession({
    inputRef,
    getSession: () => screenActiveRef.current ? sessionIdRef.current : null,
    canAccept: () => draftReadyRef.current && !saveInProgressRef.current,
    resolveCode: (raw, previous) => sanitizeStructuredScannerInput(
      recoverConfirmedScannerContent(raw, previous, activeRulesRef.current ?? [])
    ),
    getTiming: (text) => ({
      delay: 150,
      shouldWaitForMore: async (isCurrent) => {
        const rules = activeRulesRef.current ?? await getActiveRules();
        if (!isCurrent()) return false;
        activeRulesRef.current = rules;
        return shouldWaitForQRCodeContinuation(sanitizeStructuredScannerInput(text), rules);
      },
    }),
    onScan: (code, confirmedNativePrefix) => acceptScannerCode(code, confirmedNativePrefix),
  });

  // 已保存入库记录
  // Toast
  const { showToast, ToastContainer } = useToast({ persistentErrors: true });

  useEffect(() => {
    scanRecordsRef.current = scanRecords;
  }, [scanRecords]);

  useEffect(() => {
    scannerFocusBlockedRef.current = saving || erpVoucherLoading || alert.visible;
  }, [alert.visible, erpVoucherLoading, saving]);

  const focusScannerInput = useCallback((delay = 0) => {
    if (screenActiveRef.current && !scannerFocusBlockedRef.current && !pausedScanScopeRef.current) {
      inputRef.current?.focus(delay);
    }
  }, []);

  const clearPendingScans = useCallback(() => {
    scanQueueRef.current = [];
    pausedScanScopeRef.current = null;
    setPausedScanCount(0);
    setScanBusy(false);
  }, []);

  const clearPausedScansOutsideScope = useCallback((warehouseId?: string) => {
    const pausedScope = pausedScanScopeRef.current;
    if (!pausedScope || (pausedScope.draftScope === inboundDraftScope &&
      (warehouseId === undefined || warehouseId === pausedScope.warehouseId))) return;
    const count = scanQueueRef.current.length;
    clearPendingScans();
    showToast(`入库作业已变更，原单有 ${count} 条待处理扫码未计入，请核对后重扫`, 'warning');
    void feedbackWarning('notReceived');
  }, [clearPendingScans, inboundDraftScope, showToast]);

  useEffect(
    () => () => {
      if (postProcessTimerRef.current) {
        clearTimeout(postProcessTimerRef.current);
      }
    },
    []
  );

  useEffect(() => {
    if (!saving && !erpVoucherLoading) {
      focusScannerInput(80);
    }
  }, [erpVoucherLoading, focusScannerInput, saving]);

  // 展开状态管理（用 ref 同步，避免 renderAggregatedRecord 频繁重建）
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const expandedGroupsRef = useRef<Set<string>>(new Set());

  // 确认状态管理
  const [confirmedGroups, setConfirmedGroups] = useState<Set<string>>(new Set());
  const confirmedGroupsRef = useRef<Set<string>>(new Set());

  // 加载扫描记录。ERP 上下文显式传入，避免页面状态变化时重建聚焦初始化回调。
  const loadScanRecords = useCallback(
    async (
      warehouse: Warehouse | null,
      expectedVoucherCode: string,
      fallbackSupplier?: string | null
    ): Promise<string | null> => {
      const sessionId = sessionIdRef.current;
      try {
        await inboundDraftWriteQueueRef.current;
        const currentWarehouseId = warehouse?.id;
        if (!currentWarehouseId) {
          logger.log('[loadScanRecords] 当前仓库未加载，跳过恢复');
          return null;
        }

        const paused = pausedScanScopeRef.current;
        if (paused?.reason === 'draft-write' && paused.draftScope === inboundDraftScope &&
          paused.warehouseId === currentWarehouseId) {
          // 上次写入可能只落下部分内容，等待同一记录重试成功再更新已扫数量。
          return null;
        }

        const normalizedExpectedVoucherCode = expectedVoucherCode.trim().toUpperCase();
        const draftKeys = getInboundDraftKeys(currentWarehouseId);
        const legacyScopedDraftKeys = getLegacyInboundDraftKeys(currentWarehouseId);
        let savedRecords = await AsyncStorage.getItem(draftKeys.recordsKey);
        let pendingData = await AsyncStorage.getItem(draftKeys.pendingKey);
        let shouldMigrateLegacyDraft = false;
        let legacyDraftKeysToRemove: string[] = [];

        // 兼容旧版按仓库/单据隔离但未包含账套的草稿。
        if (!savedRecords) {
          savedRecords = await AsyncStorage.getItem(legacyScopedDraftKeys.recordsKey);
          pendingData = await AsyncStorage.getItem(legacyScopedDraftKeys.pendingKey);
          shouldMigrateLegacyDraft = Boolean(savedRecords);
          legacyDraftKeysToRemove = [
            legacyScopedDraftKeys.recordsKey,
            legacyScopedDraftKeys.pendingKey,
          ];
        }

        // 再兼容更早版本的单槽草稿，核对成功后迁移到按账套隔离的新 key。
        if (!savedRecords) {
          savedRecords = await AsyncStorage.getItem(INBOUND_SCAN_RECORDS_KEY);
          pendingData = await AsyncStorage.getItem(INBOUND_PENDING_DATA_KEY);
          shouldMigrateLegacyDraft = Boolean(savedRecords);
          legacyDraftKeysToRemove = [INBOUND_SCAN_RECORDS_KEY, INBOUND_PENDING_DATA_KEY];
        }

        if (savedRecords) {
          if (shouldMigrateLegacyDraft && normalizedExpectedVoucherCode && !pendingData) {
            logger.warn('[loadScanRecords] 旧版草稿缺少单号，跳过自动迁移以避免串单');
            return null;
          }

          const restoredRecords = safeJsonParseNullable<ScanRecord[]>(
            savedRecords,
            'inbound.scanRecords'
          );
          const parsedRecords = Array.isArray(restoredRecords)
            ? restoredRecords.filter(record => !record || !savedInboundRecordsRef.current.some(saved => saved.id === record.id))
            : null;
          if (!parsedRecords) {
            throw new Error('本单入库草稿损坏，请先备份并检查，未覆盖原草稿');
          }
          if (!Array.isArray(parsedRecords) || parsedRecords.some(record =>
            !record || !record.id || !record.model || !Number.isSafeInteger(record.quantity) || record.quantity <= 0
          )) throw new Error('入库草稿格式异常，未覆盖原草稿');
          if (!isSessionActive(sessionId)) return null;
          let restoredInboundNo: string | null = null;

          // 恢复供应商和入库单号，同时检查仓库是否匹配
          if (pendingData) {
            const data = safeJsonParseNullable<{
              supplier?: string | null;
               inboundNo?: string;
               warehouseId?: string;
               warehouseName?: string;
               accountKey?: ErpAccountKey;
             }>(pendingData, 'inbound.pendingData');
            if (!data) {
              throw new Error('本单草稿信息损坏，未覆盖原草稿');
            }

            const savedInboundNo = (data.inboundNo || '').trim().toUpperCase();
            if (shouldMigrateLegacyDraft && normalizedExpectedVoucherCode && !savedInboundNo) {
              logger.warn('[loadScanRecords] 旧版草稿没有可核对的单号，跳过自动迁移');
              return null;
            }
            if (
              normalizedExpectedVoucherCode &&
              savedInboundNo &&
              savedInboundNo !== normalizedExpectedVoucherCode
            ) {
              if (!shouldMigrateLegacyDraft) throw new Error('本单草稿单号不匹配，未覆盖原草稿');
              logger.warn('[loadScanRecords] 草稿单号与当前ERP单据不一致，跳过恢复:', {
                currentVoucherCode: normalizedExpectedVoucherCode,
                savedInboundNo,
              });
              return null;
            }
            if (
              data.accountKey &&
              selectedAccountKey &&
              data.accountKey !== selectedAccountKey
            ) {
              if (!shouldMigrateLegacyDraft) throw new Error('本单草稿账套不匹配，未覆盖原草稿');
              logger.warn('[loadScanRecords] 草稿账套与当前ERP账套不一致，跳过恢复:', {
                savedAccountKey: data.accountKey,
                currentAccountKey: selectedAccountKey,
              });
              return null;
            }

            // 验证保存时的仓库是否与当前仓库匹配
            if (data.warehouseId && data.warehouseId !== currentWarehouseId) {
              if (!shouldMigrateLegacyDraft) throw new Error('本单草稿仓库不匹配，未覆盖原草稿');
              logger.log('[loadScanRecords] 仓库不匹配，跳过恢复:', {
                savedWarehouseId: data.warehouseId,
                currentWarehouseId,
              });
              return null;
            }

            setCurrentSupplier(data.supplier || null);
            setInboundNo(data.inboundNo || '');
            restoredInboundNo = data.inboundNo || null;
          }

          // 草稿已通过单号、账套和仓库核对，先显示原始草稿。数据库查询临时失败时
          // 保留可核对的扫码内容，同时由调用方保持扫码和提交禁用。
          scanRecordsRef.current = parsedRecords;
          setScanRecords(parsedRecords);
          const records = await normalizeInboundDraftRecords(parsedRecords);
          if (!isSessionActive(sessionId)) return null;
          const normalizedSavedRecords = JSON.stringify(records);
          scanRecordsRef.current = records;
          setScanRecords(records);

          if (records.length > 0) {
            showToast(`已恢复 ${records.length} 条入库暂存`, 'success');
          }

          if (shouldMigrateLegacyDraft) {
            await enqueueInboundDraftWrite(async () => {
              await AsyncStorage.multiSet([
                [draftKeys.recordsKey, normalizedSavedRecords],
                [draftKeys.pendingKey, pendingData || JSON.stringify({
                  supplier: fallbackSupplier || null,
                  inboundNo: restoredInboundNo || normalizedExpectedVoucherCode,
                  warehouseId: currentWarehouseId,
                  warehouseName: warehouse?.name,
                  accountKey: selectedAccountKey,
                })],
              ]);
              await AsyncStorage.multiRemove(legacyDraftKeysToRemove);
            });
          } else if (normalizedSavedRecords !== savedRecords) {
            await enqueueInboundDraftWrite(() => AsyncStorage.setItem(draftKeys.recordsKey, normalizedSavedRecords));
          }

          return restoredInboundNo;
        }
        if (isSessionActive(sessionId)) {
          scanRecordsRef.current = [];
          setScanRecords([]);
        }
      } catch (error) {
        logger.error('加载扫描记录失败:', error);
        throw error;
      }

      return null;
    },
    [enqueueInboundDraftWrite, getInboundDraftKeys, getLegacyInboundDraftKeys, inboundDraftScope, isSessionActive, selectedAccountKey, showToast]
  );

  // 保存扫描记录
  const saveScanRecords = useCallback(
    async (records: ScanRecord[], supplier?: string | null): Promise<boolean> => {
      try {
        const draftKeys = getInboundDraftKeys(currentWarehouse?.id);
        const pendingData = {
          supplier: supplier || currentSupplier,
          inboundNo,
          warehouseId: currentWarehouse?.id,
          warehouseName: currentWarehouse?.name,
          accountKey: selectedAccountKey,
        };
        await enqueueInboundDraftWrite(() =>
          AsyncStorage.multiSet([
            [draftKeys.recordsKey, JSON.stringify(records)],
            [draftKeys.pendingKey, JSON.stringify(pendingData)],
          ])
        );
        return true;
      } catch (error) {
        logger.error('保存扫描记录失败:', error);
        return false;
      }
    },
    [
      currentSupplier,
      currentWarehouse,
      enqueueInboundDraftWrite,
      getInboundDraftKeys,
      inboundNo,
      selectedAccountKey,
    ]
  );

  // 清空扫描记录
  const clearScanRecords = async () => {
    const draftKeys = getInboundDraftKeys(currentWarehouse?.id);
    await enqueueInboundDraftWrite(() =>
      AsyncStorage.multiRemove([
        draftKeys.recordsKey,
        draftKeys.pendingKey,
      ])
    );
  };

  const requestExit = useCallback((proceed: () => void) => {
    const sessionId = sessionIdRef.current;
    const writing = () => {
      if (receiptWriteRef.current) {
        showToast('入库单正在保存，请等本机写入完成后返回', 'warning');
        return true;
      }
      if (draftWritesRef.current > 0) {
        showToast('正在写入入库草稿，请等写入完成后返回', 'warning');
        return true;
      }
      return false;
    };
    if (writing()) return;

    const count = scanQueueRef.current.length;
    const verifying = verifyingReceiptRef.current;
    if (!processingRef.current && !count && !liveInputValueRef.current.trim() && !verifying) {
      proceed();
      return;
    }
    const uncertain = pausedScanScopeRef.current?.reason === 'draft-write';
    const message = uncertain ? '上一笔暂存结果未确认，请重新进入后先核对草稿再重扫。'
      : verifying ? '本次入库仍在核验 ERP，已保存的扫码草稿保留。'
      : count ? `有 ${count} 条扫码排队。已经写入的草稿保留，其余扫码离开后需要重扫。`
      : '已经写入的草稿保留，其余扫码离开后需要重扫。';
    alertRef.current.showConfirm('确认离开入库？', message, () => {
      if (!isSessionActive(sessionId) || writing()) return;
      if (processingRef.current || verifyingReceiptRef.current) {
        // 解析和核验都在写入前校验会话。即使上级导航保留本页，也可马上重新扫码。
        sessionIdRef.current += 1;
        processingRef.current = false;
        if (verifyingReceiptRef.current) {
          verifyingReceiptRef.current = false;
          saveInProgressRef.current = false;
          setSaving(false);
          setCheckingVoucherOnSave(false);
        }
      }
      if (pausedScanScopeRef.current?.reason === 'draft-write') {
        // 存储报错也可能已经落盘。若导航被上级拦下，先重新读取再允许扫码。
        draftReadyRef.current = false;
        setDraftReady(false);
        setErpVoucherError('暂存结果待核对，请刷新本单草稿');
      }
      if (postProcessTimerRef.current) clearTimeout(postProcessTimerRef.current);
      postProcessTimerRef.current = null;
      clearPendingScans();
      resetScannerInput({ clearNative: true });
      proceed();
    }, true, '离开入库');
  }, [clearPendingScans, isSessionActive, liveInputValueRef, resetScannerInput, showToast]);
  const requestBack = useConfirmedRouteExit(
    !draftReady || saving || scanBusy || pausedScanCount > 0 || Boolean(inputValue.trim()), requestExit
  );
  useHardwareBack(() => { requestBack(); return true; });

  useEffect(() => {
    if (leaveAfterSave && !saving && !scanBusy && !alert.visible) {
      setLeaveAfterSave(false);
      try {
        requestBack();
      } catch (error) {
        logger.error('[入库] 保存后返回失败:', error);
        showToast('入库已保存，但界面返回失败，请手动返回', 'warning');
      }
    }
  }, [alert.visible, leaveAfterSave, saving, scanBusy, requestBack, showToast]);

  const assertPurchaseReceiveUnaudited = useCallback(
    async (account: ErpAccountConfig, voucherCode: string, forceRefresh = false) => {
      const cachedStatuses = await loadCachedPurchaseReceiveVoucherStatuses(account.key);
      let purchaseReceiveStatuses = cachedStatuses?.data || [];
      const cachedStatusTime = cachedStatuses ? Date.parse(cachedStatuses.cachedAt) : NaN;
      const statusCacheFresh =
        Number.isFinite(cachedStatusTime) && Date.now() - cachedStatusTime < 30_000;

      if (forceRefresh || !statusCacheFresh) {
        purchaseReceiveStatuses = await fetchPurchaseReceiveVoucherStatuses(account);
        await savePurchaseReceiveVoucherStatusesCache(account.key, purchaseReceiveStatuses);
      }

      const normalizedVoucherCode = voucherCode.trim().toUpperCase();
      const audited = purchaseReceiveStatuses.some(
        (status) =>
          status.status === 'audited' &&
          status.voucherCode.trim().toUpperCase() === normalizedVoucherCode
      );
      if (audited) {
        throw new Error(`${voucherCode} 已在ERP审核，不再允许扫码入库`);
      }
    },
    []
  );

  const loadSelectedErpVoucher = useCallback(async (
    options: { forceRefresh?: boolean } = {}
  ): Promise<PurchaseReceiveVoucher> => {
    const sessionId = sessionIdRef.current;
    if (!selectedVoucherCode || !selectedAccountKey) {
      setActiveErpVoucher(null);
      setErpVoucherLoading(false);
      const message = '请先从采购入库列表选择ERP单据';
      setErpVoucherError(message);
      throw new Error(message);
    }

    const account = getErpAccountByKey(selectedAccountKey);
    if (!account) {
      throw new Error('未找到采购入库单所属账套');
    }

    setErpVoucherLoading(true);
    setErpVoucherError('');
    try {
      const [existingRecords, cached] = await Promise.all([
        getInboundRecordsByNo(selectedVoucherCode),
        options.forceRefresh ? null : loadCachedPurchaseReceiveVoucher(account.key, selectedVoucherCode),
        assertPurchaseReceiveUnaudited(account, selectedVoucherCode, options.forceRefresh),
      ]);
      const scopedSavedRecords = existingRecords.filter(record => record.erp_account_key
        ? record.erp_account_key === account.key
        : (record.warehouse_name || '').trim() === account.expectedWarehouseName);
      const alreadyCompleted = scopedSavedRecords.some(record => record.completion_status !== 'partial');
      if (alreadyCompleted) {
        throw new Error(
          `${selectedVoucherCode} 已在本机完成入库，请到单据管理查看，不能重复扫码`
        );
      }
      if (scopedSavedRecords.some(record => !record.erp_account_key?.trim())) {
        throw new Error('本单有未标记账套的历史入库记录，请先核对历史明细和实物，避免重复收货');
      }

      const cachedAt = cached ? Date.parse(cached.cachedAt) : NaN;
      const cacheIsFresh = Number.isFinite(cachedAt) && Date.now() >= cachedAt && Date.now() - cachedAt < 5 * 60_000;
      const cachedVoucher = cacheIsFresh ? cached?.data : null;
      const voucher =
        cachedVoucher ||
        (await fetchPurchaseReceiveVoucher(account, selectedVoucherCode, {
          bypassCache: true,
        }));
      if (!cacheIsFresh) {
        await savePurchaseReceiveVoucherCache(voucher);
      }
      if (!isSessionActive(sessionId)) throw new Error('已离开当前入库作业');
      savedInboundRecordsRef.current = scopedSavedRecords;
      setSavedInboundRecords(scopedSavedRecords);
      setActiveErpVoucher(voucher, Boolean(cachedVoucher));
      return voucher;
    } catch (error) {
      if (isSessionActive(sessionId)) {
        setActiveErpVoucher(null);
        setErpVoucherError(formatUserFacingErrorMessage(error, '采购入库单加载失败，请稍后重试'));
      }
      throw error;
    } finally {
      if (isSessionActive(sessionId)) setErpVoucherLoading(false);
    }
  }, [
    assertPurchaseReceiveUnaudited,
    isSessionActive,
    selectedAccountKey,
    selectedVoucherCode,
    setActiveErpVoucher,
  ]);

  const handleRefreshErpVoucher = useCallback(async () => {
    if (!selectedVoucherCode || !selectedAccountKey || erpVoucherLoading || saveInProgressRef.current ||
        (draftReadyRef.current && pausedScanScopeRef.current?.reason === 'draft-write') ||
        processingRef.current || (!pausedScanScopeRef.current && scanQueueRef.current.length > 0) ||
        liveInputValueRef.current.trim()) {
      focusScannerInput(0);
      return;
    }

    const sessionId = sessionIdRef.current;
    saveInProgressRef.current = true;
    setSaving(true);
    draftReadyRef.current = false;
    setDraftReady(false);
    try {
      const voucher = await loadSelectedErpVoucher({ forceRefresh: true });
      if (!isSessionActive(sessionId)) return;
      if (
        currentWarehouse &&
        voucher.warehouseName.trim() !== currentWarehouse.name.trim()
      ) {
        const message = `ERP仓库已变更为 ${voucher.warehouseName || '-'}，请返回列表后重新进入单据`;
        setActiveErpVoucher(null);
        setErpVoucherError(message);
        throw new Error(message);
      }
      const warehouse = currentWarehouse || (await getAllWarehouses()).find(item => item.name === voucher.warehouseName);
      if (!warehouse) throw new Error('本地未找到ERP仓库，请检查仓库设置');
      if (!isSessionActive(sessionId)) return;
      clearPausedScansOutsideScope(warehouse.id);
      setCurrentWarehouse(warehouse);
      await loadScanRecords(warehouse, voucher.code, voucher.partnerName);
      if (!isSessionActive(sessionId)) return;
      setCurrentSupplier(voucher.partnerName || null);
      setInboundNo(voucher.code);
      draftReadyRef.current = true;
      setDraftReady(true);
      showToast('ERP采购入库单已刷新', 'success');
    } catch (error) {
      if (isSessionActive(sessionId)) {
        const message = formatUserFacingErrorMessage(error, 'ERP或草稿恢复失败，请稍后重试');
        setErpVoucherError(message);
        showToast(message, 'warning');
      }
    } finally {
      if (isSessionActive(sessionId)) {
        saveInProgressRef.current = false;
        setSaving(false);
        focusScannerInput(100);
      }
    }
  }, [
    clearPausedScansOutsideScope,
    currentWarehouse,
    erpVoucherLoading,
    focusScannerInput,
    isSessionActive,
    liveInputValueRef,
    loadScanRecords,
    loadSelectedErpVoucher,
    selectedAccountKey,
    selectedVoucherCode,
    setActiveErpVoucher,
    showToast,
  ]);

  // 页面聚焦时初始化和恢复数据
  useFocusEffect(
    useCallback(() => {
      screenActiveRef.current = true;
      const sessionId = ++sessionIdRef.current;
      clearPausedScansOutsideScope();
      if (pausedScanScopeRef.current?.reason === 'draft-write') setScanBusy(false);
      if (visibleDraftScopeRef.current !== inboundDraftScope) {
        visibleDraftScopeRef.current = inboundDraftScope;
        scanRecordsRef.current = [];
        setScanRecords([]);
      }
      draftReadyRef.current = false;
      setDraftReady(false);
      setActiveErpVoucher(null);
      verifyingReceiptRef.current = false;
      setCheckingVoucherOnSave(false);
      activeRulesRef.current = null;
      inventoryBindingsRef.current.clear();
      resetScannerInput();
      setSaving(false);
      let isActive = true;
      const init = async () => {
        try {
          // 其它页面可通过 push 让本页短暂失焦；恢复前等待原单写入和草稿清理。
          if (receiptWriteRef.current) {
            await receiptWriteRef.current.catch(() => undefined);
            if (!isSessionActive(sessionId)) return;
          }
          // 数据库已经初始化，这里读取可用仓库。
          const list = await getAllWarehouses();
          if (!isSessionActive(sessionId)) return;

          const selectedVoucher = await loadSelectedErpVoucher();
          if (!isSessionActive(sessionId)) return;

          // ERP 单据中的仓库必须能匹配本地仓库档案。
          const warehouse =
            list.find((item) => item.name === selectedVoucher.warehouseName) || null;
          if (!warehouse) {
            throw new Error(`本地仓库中未找到ERP仓库：${selectedVoucher.warehouseName || '-'}`);
          }
          clearPausedScansOutsideScope(warehouse.id);
          setInboundNo(selectedVoucher.code);
          setCurrentSupplier(selectedVoucher.partnerName || null);

          setCurrentWarehouse(warehouse);

          // 直接传入仓库，避免读到上一次渲染保存的旧状态。
          const restoredInboundNo = await loadScanRecords(
            warehouse,
            selectedVoucher.code,
            selectedVoucher.partnerName
          );
          if (!isSessionActive(sessionId)) return;
          draftReadyRef.current = true;
          setDraftReady(true);

          setInboundNo(restoredInboundNo || selectedVoucher.code);
          setCurrentSupplier(selectedVoucher.partnerName || null);

          if (isActive) {
            focusScannerInput(100);
          }
        } catch (error) {
          logger.error('[扫码入库] 初始化失败:', error);
          if (isActive) {
            setErpVoucherError(formatUserFacingErrorMessage(error, 'ERP或草稿恢复失败，请点击刷新'));
            showToast(
              formatUserFacingErrorMessage(error, '入库页面初始化失败，请稍后重试'),
              'error'
            );
            focusScannerInput(300);
          }
        }
      };
      void init();

      return () => {
        isActive = false;
        screenActiveRef.current = false;
        sessionIdRef.current += 1;
        draftReadyRef.current = false;
        // Push 到规则设置会失焦。仅保留有单据和仓库归属的暂停队列。
        if (!pausedScanScopeRef.current) clearPendingScans();
        processingRef.current = false;
        saveInProgressRef.current = false;
        resetScannerInput({ keepValue: true });
        if (postProcessTimerRef.current) {
          clearTimeout(postProcessTimerRef.current);
          postProcessTimerRef.current = null;
        }
      };
    }, [clearPausedScansOutsideScope, clearPendingScans, focusScannerInput, inboundDraftScope, isSessionActive,
      loadScanRecords, loadSelectedErpVoucher, resetScannerInput, setActiveErpVoucher, showToast])
  );

  // 处理扫描（带参数版本，供自动触发调用）
  const persistScannedRecord = useCallback(async (record: ScanRecord, sessionId: number) => {
    if (!currentWarehouse || !isSessionActive(sessionId)) return;

    const retrying = scanQueueRef.current[0]?.validatedRecord === record;
    const nextRecords = [record, ...scanRecordsRef.current];
    const written = await saveScanRecords(nextRecords, record.supplier);
    if (!isSessionActive(sessionId)) return;
    if (!written) {
      pausedScanScopeRef.current = {
        draftScope: inboundDraftScope,
        warehouseId: currentWarehouse.id,
        reason: 'draft-write',
      };
      if (!retrying) {
        scanQueueRef.current.unshift({ code: record.rawContent, confirmedNativePrefix: null, validatedRecord: record });
      }
      const count = scanQueueRef.current.length;
      setPausedScanCount(count);
      showToast(`扫码暂存失败，${count} 条待保存。请点扫码框右侧重试`, 'error');
      void feedbackError('draftUnconfirmed');
      return;
    }

    if (retrying) {
      scanQueueRef.current.shift();
      pausedScanScopeRef.current = null;
      setPausedScanCount(0);
    }
    scanRecordsRef.current = nextRecords;
    setScanRecords(nextRecords);
    showToast(`已扫码：${record.model}`, 'success');
    feedbackSuccess();
  }, [currentWarehouse, inboundDraftScope, isSessionActive, saveScanRecords, showToast]);

  const processScan = useCallback(
    async ({ code: rawCode, confirmedNativePrefix, validatedRecord }: PendingInboundScan) => {
      let code = rawCode;
      if (!code || processingRef.current) return;
      const sessionId = sessionIdRef.current;

      const activeErpVoucher = erpVoucherRef.current;

      processingRef.current = true;
      setScanBusy(true);
      let selectedRule: Awaited<ReturnType<typeof detectRule>> = null;
      let parsed: {
        model: string;
        batch: string;
        quantity: string;
        package?: string;
        version?: string;
        productionDate?: string;
        traceNo?: string;
        sourceNo?: string;
  package_key?: string;
        customFields?: Record<string, string>;
        ruleId?: string;
        ruleName?: string;
      } | null = null;

      try {
        if (validatedRecord) {
          // 重试原记录，保留 ID 和原始数据，避免一次已落盘但未确认的写入变成两条记录。
          await persistScannedRecord(validatedRecord, sessionId);
          return;
        }
        // 解析二维码
        try {
          const rules = activeRulesRef.current ?? await getActiveRules();
          if (!isSessionActive(sessionId)) return;
          activeRulesRef.current = rules;
          code = recoverConfirmedScannerContent(code, confirmedNativePrefix, rules);
          if (!isQRCode(code, rules)) return;
          if (!draftReadyRef.current || saveInProgressRef.current) {
            showToast('入库作业尚未就绪或正在保存，请稍后重新扫描', 'warning');
            void feedbackWarning('notReceived');
            return;
          }
          if (!activeErpVoucher) {
            showToast('请先从采购入库列表选择ERP单据', 'warning');
            void feedbackWarning('orderUnavailable');
            return;
          }
          if (!currentWarehouse) {
            showToast('请先选择仓库', 'error');
            void feedbackError('chooseWarehouse');
            return;
          }
          const rule = await detectRule(code, activeRulesRef.current);
          selectedRule = rule;
          if (!isSessionActive(sessionId)) return;
          logger.log('[扫码入库] 检测到规则:', {
            ruleName: rule?.name,
            ruleSeparator: rule?.separator,
            codeLength: code.length,
          });
          if (rule) {
            const { standardFields, customFields } = parseWithRule(code, rule);
            logger.log('[扫码入库] 解析结果:', {
              standardFieldsCount: Object.keys(standardFields).length,
              customFieldsCount: Object.keys(customFields || {}).length,
            });
            parsed = {
              model: standardFields.model || '',
              batch: standardFields.batch || '',
              quantity: standardFields.quantity || '',
              package: standardFields.package || '',
              version: standardFields.version || '',
              productionDate: standardFields.productionDate || '',
              traceNo: packageFieldValue(standardFields.traceNo),
              package_key: buildPackageKey(rule, standardFields, FIELD_LABELS),
              sourceNo: standardFields.sourceNo || '',
              customFields: customFields || {},
              ruleId: rule.id,
              ruleName: rule.name,
            };
          } else {
            logger.warn('[扫码入库] 未检测到匹配的解析规则');
            showToast('没有匹配的二维码解析规则，请先在设置中配置', 'error');
            void feedbackError('scanInvalid');
            return;
          }
        } catch (e) {
          if (e instanceof QRCodeRuleConflictError && currentWarehouse) {
            if (!isSessionActive(sessionId)) return;
            pausedScanScopeRef.current = {
              draftScope: inboundDraftScope,
              warehouseId: currentWarehouse.id,
              reason: 'rule-validation',
            };
            // 这条已经恢复出实际标签内容，重新解析时不再剥离上一包的前缀。
            scanQueueRef.current.unshift({ code, confirmedNativePrefix: null });
            setPausedScanCount(scanQueueRef.current.length);
            const activeRules = activeRulesRef.current ?? [];
            const voucherInventoryCodes = new Set(
              (activeErpVoucher ? getPurchaseReceiveBindingLines(activeErpVoucher) : [])
                .map((line) => getInventoryCodeMatchKey(line.inventoryCode))
                .filter(Boolean)
            );
            const diagnostic = await buildRuleConflictDiagnostic(code, activeRules, {
              normalizeModel: normalizeInboundModel,
              normalizeVersion: normalizeInboundVersion,
              isInventoryCodeInCurrentDocument: (inventoryCode) =>
                voucherInventoryCodes.has(getInventoryCodeMatchKey(inventoryCode)),
            }).catch((error) => {
              logger.warn('[扫码入库] 无法读取规则冲突诊断:', error);
              return null;
            });
            if (!isSessionActive(sessionId)) return;
            const message = diagnostic ? formatRuleConflictDiagnostic(diagnostic, '当前入库单')
              : '多条解析规则同时匹配，请核对适用规则。';
            scannerFocusBlockedRef.current = true;
            alertRef.current.showAlert(
              '解析规则冲突',
              `${message}\n待处理 ${scanQueueRef.current.length} 条已暂停，修正规则后可继续。`,
              [
                { text: '知道了', style: 'cancel' },
                { text: '去配置规则', onPress: () => {
                  if (isSessionActive(sessionId)) routerRef.current.push('/rules');
                } },
              ],
              'warning'
            );
            void feedbackWarning('ruleConflict');
            return;
          }
          throw e;
        }

        if (!parsed || !parsed.model) {
          showToast(
            `未识别到物料信息\n内容: ${code.substring(0, 20)}${code.length > 20 ? '...' : ''}`,
            'error'
          );
          void feedbackError('scanInvalid');
          logger.error('[扫码入库] 无法识别物料信息', { codeLength: code.length });
          return;
        }

        const parsedRecord = parsed;
        const normalizedModel = normalizeInboundModel(parsedRecord.model);
        const normalizedVersion = normalizeInboundVersion(parsedRecord.version);
        if (!normalizedModel) {
          showToast('未识别到型号信息', 'error');
          void feedbackError('modelMissing');
          return;
        }
        const quantity = parseQuantity(parsedRecord.quantity, { min: 1 });

        if (quantity === null) {
          logger.warn('[扫码入库] 要求正整数数量', { codeLength: code.length });
          showToast('二维码数量无效，请重新扫描', 'error');
          void feedbackError('quantityInvalid');
          return;
        }

        // ERP 单据是入库供应商的唯一来源；物料绑定只负责型号到存货编码的映射。
        const bindingKey = buildInboundModelVersionKey(normalizedModel, normalizedVersion);
        const inventoryCode = inventoryBindingsRef.current.get(bindingKey) ||
          await getInventoryCodeByModel(normalizedModel, normalizedVersion);
        if (!isSessionActive(sessionId)) return;
        if (inventoryCode) inventoryBindingsRef.current.set(bindingKey, inventoryCode);
        const normalizedInventoryCode = normalizeInventoryCode(inventoryCode);
        const inventoryCodeMatchKey = getInventoryCodeMatchKey(inventoryCode);
        await assertRuleSupplierForScan({ rule: selectedRule, inventoryCode });
        if (!isSessionActive(sessionId)) return;

        logger.log('[扫码入库] 查询结果:', {
          model: normalizedModel,
          inventoryCode,
          currentSupplier,
        });

        if (activeErpVoucher) {
          if (!inventoryCodeMatchKey) {
            showToast(
              `未绑定存货编码：${normalizedModel}${normalizedVersion ? ` / ${normalizedVersion}` : ''}`,
              'error'
            );
            feedbackNotBound();
            return;
          }

          const progress = buildInboundProgress(getPurchaseReceiveBindingLines(activeErpVoucher), [...savedInboundRecordsRef.current.map(savedRecordToScan), ...scanRecordsRef.current]);
          const matchedLine = progress.find(line => line.inventoryCode === inventoryCodeMatchKey && line.sourceLineCount > 0);
          const requiredQuantity = matchedLine?.requiredQuantity || 0;

          if (!matchedLine || requiredQuantity <= 0) {
            inputRef.current?.showRejection();
            showToast(
              `不在ERP采购入库单：${normalizedModel}${normalizedVersion ? ` / ${normalizedVersion}` : ''}`,
              'error'
            );
            feedbackNotInOrder();
            return;
          }

          if (progress.some(line => ['unmatched', 'invalid', 'over'].includes(line.status))) {
            throw new Error('本单存在不匹配或超量的记录，请先核对异常明细');
          }
          const scannedQuantity = matchedLine.scannedQuantity;
          if (scannedQuantity + quantity > requiredQuantity) {
            const remainingQuantity = Math.max(0, requiredQuantity - scannedQuantity);
            inputRef.current?.showRejection();
            showToast(
              remainingQuantity > 0
                ? `超出本单数量：最多还可入 ${remainingQuantity.toLocaleString()}`
                : `本物料已扫够：${matchedLine.specification || normalizedModel}`,
              'warning'
            );
            feedbackOverQuantity();
            return;
          }
        }

        const traceNo = parsedRecord.traceNo?.trim() || '';
        const packageKey = parsedRecord.package_key;
        const currentRecords = [...savedInboundRecordsRef.current, ...scanRecordsRef.current];
        if (packageKey) await assertPackageIsNotSplit(packageKey);
        const duplicatePackage = packageKey && (currentRecords.some(record => packageKeysMatch(record.package_key, packageKey) ||
            (!record.package_key && selectedRule && 'ruleId' in record && record.ruleId === selectedRule.id &&
              matchesLegacyPackage(packageKey, selectedRule, record.rawContent))) || await checkInboundPackageExists(packageKey));
        const duplicateTrace = !duplicatePackage && traceNo &&
          (hasMatchingTraceNo(currentRecords, traceNo) || await checkInboundTraceNoExists(traceNo));
        if (!isSessionActive(sessionId)) return;

        if (duplicatePackage || duplicateTrace) {
          inputRef.current?.showRejection();
          showToast(duplicatePackage ? '此包装已入库或已扫过' : '已扫过此追溯码', 'warning');
          feedbackDuplicate();
          return;
        }

        // 每包只保存一次草稿，成功后再更新数量和播放确认语音。
        const newRecord: ScanRecord = {
          id: generateId(),
          model: normalizedModel,
          batch: parsedRecord.batch,
          quantity,
          scanTime: new Date().toISOString(),
          rawContent: code,
          inventoryCode: normalizedInventoryCode || undefined,
          supplier: activeErpVoucher.partnerName || undefined,
          ruleId: parsedRecord.ruleId,
          ruleName: parsedRecord.ruleName,
          // 扩展字段
          package: parsedRecord.package || undefined,
          version: normalizedVersion || undefined,
          productionDate: parsedRecord.productionDate || undefined,
          traceNo: traceNo || undefined,
          package_key: packageKey,
          sourceNo: parsedRecord.sourceNo || undefined,
          // 占位字段解析值
          customFields: parsedRecord.customFields,
        };
        if (!isSessionActive(sessionId) || erpVoucherRef.current !== activeErpVoucher) return;
        await persistScannedRecord(newRecord, sessionId);
      } catch (e) {
        if (!isSessionActive(sessionId)) return;
        if (e instanceof RuleSupplierValidationError) {
          scannerFocusBlockedRef.current = true;
          const waiting = scanQueueRef.current.length;
          if (waiting && currentWarehouse) {
            pausedScanScopeRef.current = {
              draftScope: inboundDraftScope, warehouseId: currentWarehouse.id, reason: 'rule-validation',
            };
            setPausedScanCount(waiting);
          }
          const message = waiting
            ? `${e.message}\n当前包请核对后重扫。后续 ${waiting} 条已暂停，可继续处理。`
            : e.message;
          alertRef.current.showAlert(e.title, message, [
            { text: '知道了', style: 'cancel' },
            { text: '解析诊断', onPress: () => routerRef.current.push('/rule-diagnostics', { expectedRuleId: e.ruleId }) },
          ], 'warning');
          void feedbackWarning('supplierInvalid');
          return;
        }
        const errorMessage = formatUserFacingErrorMessage(e, '二维码解析失败，请检查标签内容');
        logger.error('[扫码入库] 错误详情:', {
          codeLength: code.length,
          processingRef: processingRef.current,
          scanQueueLength: scanQueueRef.current.length,
        });
        showToast(`录入失败：${errorMessage}`, 'error');
        void feedbackError('scanFailed');
      } finally {
        // 处理完成后，检查队列是否有待处理的扫码
        // 注意：使用 setTimeout 让 React 有机会更新状态，避免重复检测失败
        if (isSessionActive(sessionId) && pausedScanScopeRef.current) {
          processingRef.current = false;
          if (pausedScanScopeRef.current.reason === 'draft-write') setScanBusy(false);
        } else if (isSessionActive(sessionId)) {
          if (postProcessTimerRef.current) {
            clearTimeout(postProcessTimerRef.current);
          }
          postProcessTimerRef.current = setTimeout(() => {
            postProcessTimerRef.current = null;
            if (!isSessionActive(sessionId)) return;
            processingRef.current = false;
            setScanBusy(scanQueueRef.current.length > 0);
            if (scanQueueRef.current.length > 0) {
              const nextCode = scanQueueRef.current.shift();
              if (nextCode) void processScanRef.current(nextCode);
            } else {
              focusScannerInput(50);
            }
          }, 0);
        }
      }
    },
    [
      currentSupplier,
      currentWarehouse,
      inboundDraftScope,
      isSessionActive,
      focusScannerInput,
      persistScannedRecord,
      showToast,
    ]
  );

  const processScanRef = useRef(processScan);
  useEffect(() => {
    processScanRef.current = processScan;
  }, [processScan]);

  const resumePausedScans = useCallback(() => {
    const pausedScope = pausedScanScopeRef.current;
    if (!pausedScope || processingRef.current || !draftReadyRef.current ||
      saveInProgressRef.current || !erpVoucherRef.current || !screenActiveRef.current ||
      pausedScope.draftScope !== inboundDraftScope || pausedScope.warehouseId !== currentWarehouse?.id) return;
    const nextScan = scanQueueRef.current[0];
    if (!nextScan) {
      clearPendingScans();
      return;
    }
    if (pausedScope.reason === 'rule-validation') {
      scanQueueRef.current.shift();
      pausedScanScopeRef.current = null;
      setPausedScanCount(0);
      activeRulesRef.current = null;
      inventoryBindingsRef.current.clear();
    }
    void processScanRef.current(nextScan);
  }, [clearPendingScans, currentWarehouse?.id, inboundDraftScope]);

  const acceptScannerCode = (code: string, confirmedNativePrefix: string | null) => {
    if (processingRef.current || pausedScanScopeRef.current) {
      if (scanQueueRef.current.length >= 100) {
        showToast('扫码队列已满，本次未接收，请处理后重扫', 'error');
        void feedbackError('notReceived');
        return;
      }
      scanQueueRef.current.push({ code, confirmedNativePrefix });
      if (pausedScanScopeRef.current) setPausedScanCount(scanQueueRef.current.length);
      return;
    }
    void processScan({ code, confirmedNativePrefix });
  };

  const syncInboundSnapshot = async (
    records: InboundExportRecord[],
    warehouse: Pick<Warehouse, 'id' | 'name'>,
    inboundNo: string,
    sharedFileName: boolean,
    syncConfig: SyncConfig,
    archive: InboundArchive,
  ) => {
    const fileName = buildInboundExportFileNameFromNo(warehouse.name, inboundNo,
      sharedFileName ? selectedAccountKey || '历史账套' : undefined);
    const result = await syncExcelToComputer(
      buildInboundSheets(records),
      '/inbound',
      syncConfig,
      undefined,
      undefined,
      undefined,
      fileName,
      { warehouse, accountKey: selectedAccountKey || undefined, ...archive },
    );

    return {
      success: result.success,
      skipped: false,
      fileName: result.fileName || fileName,
      message: result.message,
    };
  };

  const beginDraftMutation = useCallback(() => {
    if (saveInProgressRef.current) return false;
    if (pausedScanScopeRef.current?.reason === 'draft-write') {
      showToast('扫码暂存尚未确认，请先点扫码框右侧重试', 'warning');
      return false;
    }
    if (!draftReadyRef.current || !erpVoucherRef.current) {
      showToast('本单草稿或ERP未验证，请点击刷新后重试', 'warning');
      return false;
    }
    if (processingRef.current || scanQueueRef.current.length > 0 || liveInputValueRef.current.trim()) {
      showToast('还有扫码内容正在处理，请处理完成后重试', 'warning');
      return false;
    }
    saveInProgressRef.current = true;
    setSaving(true);
    return true;
  }, [liveInputValueRef, showToast]);

  // 确认入库
  const handleSaveInbound = async (allowPartial = false) => {
    if (!currentWarehouse) {
      showToast('请先选择仓库', 'warning');
      void feedbackWarning('chooseWarehouse');
      return;
    }

    if (!beginDraftMutation()) return;
    const sessionId = sessionIdRef.current;
    try {
      const recordsSnapshot = scanRecordsRef.current;
      if (recordsSnapshot.length === 0) {
        showToast('暂无扫描记录', 'warning');
        void feedbackWarning('busy');
        return;
      }

      let fullyComplete = false;
      const activeErpVoucher = erpVoucherRef.current;
      if (!activeErpVoucher || activeErpVoucher.accountKey !== selectedAccountKey ||
          activeErpVoucher.code.trim().toUpperCase() !== selectedVoucherCode ||
          inboundNo.trim().toUpperCase() !== selectedVoucherCode) {
        throw new Error('当前ERP单据未验证或与入库作业不一致，已阻止保存');
      }
      if (activeErpVoucher) {
        const account = selectedAccountKey ? getErpAccountByKey(selectedAccountKey) : null;
        if (!account) {
          showToast('未找到采购入库单所属账套', 'error');
          void feedbackError('orderAccountMissing');
          return;
        }

        let verifiedErpVoucher = activeErpVoucher;
        verifyingReceiptRef.current = true;
        setCheckingVoucherOnSave(true);
        try {
          [verifiedErpVoucher] = await Promise.all([
            fetchPurchaseReceiveVoucher(account, activeErpVoucher.code, { bypassCache: true }),
            assertPurchaseReceiveUnaudited(account, activeErpVoucher.code, true),
          ]);
          if (!isSessionActive(sessionId)) return;
          if (verifiedErpVoucher.warehouseName.trim() !== currentWarehouse.name.trim()) {
            const message = `ERP仓库已变更为 ${verifiedErpVoucher.warehouseName || '-'}，请返回列表后重新进入单据`;
            setActiveErpVoucher(null);
            setErpVoucherError(message);
            throw new Error(message);
          }
          await savePurchaseReceiveVoucherCache(verifiedErpVoucher);
          if (!isSessionActive(sessionId)) return;
          setActiveErpVoucher(verifiedErpVoucher);
        } catch (error) {
          if (!isSessionActive(sessionId)) return;
          setActiveErpVoucher(null);
          draftReadyRef.current = false;
          setDraftReady(false);
          setErpVoucherError(formatUserFacingErrorMessage(error, 'ERP核验失败，请点击刷新'));
          showToast(
            formatUserFacingErrorMessage(
              error,
              '无法确认ERP单据最新状态，请稍后重试'
            ),
            'warning'
          );
          void feedbackWarning('verificationFailed');
          return;
        } finally {
          if (isSessionActive(sessionId)) setCheckingVoucherOnSave(false);
        }

        const progress = buildInboundProgress(getPurchaseReceiveBindingLines(verifiedErpVoucher),
          [...savedInboundRecordsRef.current.map(savedRecordToScan), ...recordsSnapshot]);
        if (!progress.length || progress.some(line => ['over', 'invalid', 'unmatched'].includes(line.status))) {
          throw new Error('本单有超量、数量异常或不在ERP单内的物料，请核对后再保存');
        }
        fullyComplete = progress.every(line => line.status === 'complete');
        if (!fullyComplete && !allowPartial) {
          alert.showAlert('本单尚未扫齐', 'ERP最新明细仍有物料未扫齐，是否保存本次已扫记录？保存后可以继续扫码。',
            [{ text: '继续扫码', style: 'cancel' }, { text: '保存本次入库', onPress: () => handleSaveInbound(true) }], 'warning');
          return;
        }
      }

      // 批次内和历史追溯码判重由 addInboundRecordsBatch 在同一事务中执行。
      if (!isSessionActive(sessionId)) return;

      const today = formatDate(new Date().toISOString());

      const recordsToSave: Parameters<typeof addInboundRecordsBatch>[0] = [];
      for (const record of recordsSnapshot) {
        const base = {
          id: record.id,
          inbound_no: inboundNo,
          scanned_at: record.scanTime || null,
          warehouse_id: currentWarehouse.id,
          warehouse_name: currentWarehouse.name,
          erp_account_key: selectedAccountKey,
          inventory_code: record.inventoryCode || '',
          scan_model: record.model,
          batch: record.batch || '',
          quantity: record.quantity,
          in_date: today,
          notes: '',
          rawContent: record.rawContent || '',
          package: record.package || '',
          version: record.version || '',
          productionDate: record.productionDate || '',
          traceNo: record.traceNo || '',
          package_key: record.package_key,
          sourceNo: record.sourceNo || '',
          customFields: record.customFields,
          rule_id: record.ruleId,
          rule_name: record.ruleName,
        };
        recordsToSave.push(base);
      }
      const savedCount = recordsToSave.length;
      const syncedRecordIds = [...savedInboundRecordsRef.current, ...recordsSnapshot].map(record => record.id);

      logger.log('[handleSaveInbound] 开始批量保存入库记录:', {
        count: savedCount,
        inboundNo,
        warehouseId: currentWarehouse.id,
      });

      verifyingReceiptRef.current = false;
      const write = (async () => {
        await addInboundRecordsBatch(recordsToSave, {
          completionStatus: fullyComplete ? 'complete' : 'partial',
          expectedSavedIds: savedInboundRecordsRef.current.map(record => record.id),
        });
        if (isSessionActive(sessionId)) {
          draftReadyRef.current = false;
          setDraftReady(false);
          scanRecordsRef.current = [];
          setScanRecords([]);
        }
        try {
          await clearScanRecords();
          return true;
        } catch (draftError) {
          logger.warn('[handleSaveInbound] 入库已保存，但草稿清理失败:', draftError);
          return false;
        }
      })();
      receiptWriteRef.current = write;
      let draftCleared: boolean;
      try {
        draftCleared = await write;
      } finally {
        if (receiptWriteRef.current === write) receiptWriteRef.current = null;
      }

      let syncResult: { success: boolean; skipped: boolean; fileName?: string; message?: string } = { success: false, skipped: true };
      let contentVersion: string | undefined;
      try {
        const savedSyncConfig = await getPortableSetting(STORAGE_KEYS.SYNC_CONFIG);
        const syncConfig = savedSyncConfig ? safeJsonParseNullable<SyncConfig>(savedSyncConfig, 'inbound.syncConfig') : null;
        if (syncConfig?.ip) {
          const snapshot = await getInboundArchiveSnapshot(inboundNo, currentWarehouse.id, selectedAccountKey || '');
          const expectedIds = new Set(syncedRecordIds);
          if (!snapshot || snapshot.records.length !== expectedIds.size || snapshot.records.some(record => !expectedIds.has(record.id))) {
            throw new Error('本机入库单明细已有变化，请在入库记录中核对并同步');
          }
          contentVersion = inboundSyncContentVersion(snapshot.records, snapshot.archive);
          syncResult = await syncInboundSnapshot(snapshot.records, currentWarehouse, inboundNo,
            snapshot.sharedFileName, syncConfig, snapshot.archive);
        }
      } catch (syncError) {
        logger.warn('[handleSaveInbound] 入库已保存，但同步流程异常:', syncError);
        syncResult = {
          success: false,
          skipped: false,
          message: syncError instanceof Error ? syncError.message : String(syncError),
        };
      }
      const receipt = syncResult.success
        ? await recordAcceptedDocument({ type: 'inbound' as const, no: inboundNo, warehouseId: currentWarehouse.id, accountKey: selectedAccountKey },
          syncedRecordIds, syncResult.fileName, contentVersion)
        : null;
      if (!syncResult.success && !syncResult.skipped && contentVersion) {
        try {
          await updateInboundDocumentSyncStatus(
            inboundNo,
            currentWarehouse.id,
            'failed',
            syncResult.fileName,
            syncResult.message,
            selectedAccountKey,
            syncedRecordIds,
            contentVersion,
          );
        } catch (statusError) {
          logger.warn('[handleSaveInbound] 入库单同步状态更新失败:', statusError);
        }
      }

      if (!isSessionActive(sessionId)) return;
      setCurrentSupplier(null);
      expandedGroupsRef.current = new Set();
      confirmedGroupsRef.current = new Set();
      setExpandedGroups(new Set());
      setConfirmedGroups(new Set());

      const statusWarning = receipt && receipt !== 'saved' ? receiptWarning(receipt) : '';
      if (statusWarning) {
        alert.showAlert('入库已保存', [statusWarning, draftCleared ? '' : '本机草稿未能清理，请勿重复提交本单。'].filter(Boolean).join('\n'),
          [{ text: '知道了' }], 'warning');
      } else if (syncResult.success) {
        showToast(
          syncResult.fileName
            ? `入库已保存并同步\n${syncResult.fileName}`
            : `入库已保存并同步，共 ${savedCount} 条`,
          'success'
        );
      } else if (!syncResult.skipped) {
        showToast(
          `入库已保存，稍后可在入库记录重新同步\n${formatSyncErrorMessage(syncResult.message)}`,
          'warning'
        );
      } else {
        showToast(`入库已保存，共 ${savedCount} 条`, 'success');
      }
      if (!draftCleared && !statusWarning) {
        showToast('入库已保存，但本机草稿未能清理；请勿重复提交本单', 'warning');
      }
      if (!syncResult.success && !syncResult.skipped) {
        void feedbackWarning(fullyComplete ? 'savedPendingSync' : 'inboundPartialPendingSync');
      } else if (!draftCleared || statusWarning) {
        void feedbackWarning('savedNeedsReview');
      } else {
        void feedbackInboundComplete(fullyComplete);
      }

      setLeaveAfterSave(true);
    } catch (error) {
      if (!isSessionActive(sessionId)) return;
      logger.error('[handleSaveInbound] 保存失败:', error);
      const errorMessage = formatUserFacingErrorMessage(error, '入库保存失败，请稍后重试');
      showToast(`保存失败: ${errorMessage}`, 'error');
      void feedbackError('saveFailed');
    } finally {
      if (isSessionActive(sessionId)) {
        verifyingReceiptRef.current = false;
        scannerFocusBlockedRef.current = false;
        saveInProgressRef.current = false;
        setSaving(false);
        focusScannerInput(120);
      }
    }
  };

  // 清空记录
  const clearCurrentScanRecords = async () => {
    if (scanRecordsRef.current.length === 0 || !beginDraftMutation()) return;
    const sessionId = sessionIdRef.current;
    try {
      await clearScanRecords();
      if (!isSessionActive(sessionId)) return;
      scanRecordsRef.current = [];
      setScanRecords([]);
      confirmedGroupsRef.current = new Set();
      expandedGroupsRef.current = new Set();
      setConfirmedGroups(new Set());
      setExpandedGroups(new Set());
      setCurrentSupplier(erpVoucherRef.current?.partnerName || null);
      showToast('本单扫码记录已清空', 'warning');
      feedbackClear();
    } catch (error) {
      if (!isSessionActive(sessionId)) return;
      logger.error('清空扫描记录失败:', error);
      draftReadyRef.current = false;
      setDraftReady(false);
      showToast('清空失败，请点击刷新恢复并核对草稿', 'error');
      void feedbackClearFailed();
    } finally {
      if (isSessionActive(sessionId)) {
        saveInProgressRef.current = false;
        setSaving(false);
        focusScannerInput(100);
      }
    }
  };

  const handleClearRecords = () => {
    if (saving || scanRecords.length === 0) return;

    alert.showConfirm(
      '清空本单扫码记录',
      '只会清空本机尚未保存的扫码记录，不会修改 ERP 采购入库单。确定继续吗？',
      () => {
        void clearCurrentScanRecords();
      },
      true
    );
  };

  // 切换展开/折叠
  const toggleExpand = useCallback((key: string) => {
    const next = new Set(expandedGroupsRef.current);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    expandedGroupsRef.current = next;
    setExpandedGroups(next);
  }, []);

  // 切换确认状态
  const toggleConfirm = useCallback((key: string) => {
    const next = new Set(confirmedGroupsRef.current);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    confirmedGroupsRef.current = next;
    setConfirmedGroups(next);
  }, []);

  // 删除单条记录
  const handleDeleteRecord = useCallback(
    (record: ScanRecord) => {
      if (record.saved) {
        showToast('这是之前已保存的入库记录，不能从当前扫码草稿删除', 'warning');
        return;
      }
      showConfirm(
        '确认删除',
        '确定要删除这条记录吗？',
        () => {
          void (async () => {
            if (!beginDraftMutation()) return;
            const sessionId = sessionIdRef.current;
            try {
              const updated = scanRecordsRef.current.filter((r) => r.id !== record.id);
              if (!(await saveScanRecords(updated))) {
                if (!isSessionActive(sessionId)) return;
                draftReadyRef.current = false;
                setDraftReady(false);
                showToast('删除失败，请点击刷新恢复并核对草稿', 'error');
                void feedbackError('deleteFailed');
                return;
              }
              if (!isSessionActive(sessionId)) return;
              scanRecordsRef.current = updated;
              setScanRecords(updated);
              showToast('记录已删除', 'success');
              void feedbackDeleted();
            } finally {
              if (isSessionActive(sessionId)) {
                saveInProgressRef.current = false;
                setSaving(false);
              }
            }
          })();
        },
        true
      );
    },
    [showConfirm, beginDraftMutation, isSessionActive, saveScanRecords, showToast]
  );

  // 计算总数量
  const totalQuantity = scanRecords.reduce((sum, r) => sum + r.quantity, 0);

  // 计算已确认数量
  const confirmedCount = confirmedGroups.size;
  const currentInboundStep = scanRecords.length === 0 ? 'scan' : 'review';
  const hasPausedScans = pausedScanCount > 0;
  const draftWritePaused = hasPausedScans && pausedScanScopeRef.current?.reason === 'draft-write';
  const currentInboundPlaceholder = draftWritePaused
    ? `待保存 ${pausedScanCount} 条，点右侧重试`
    : hasPausedScans
      ? `待处理 ${pausedScanCount} 条，点右侧继续`
      : erpVoucherLoading
        ? '正在读取ERP采购入库单...'
        : erpVoucherError
          ? 'ERP采购入库单加载失败'
          : currentInboundStep === 'scan'
            ? '持续扫描物料二维码'
            : '继续扫描或确认保存';

  // 入库作业按型号聚合；不同版本保留在展开明细中，不重复计算型号数。
  const aggregatedRecords = useMemo(() => {
    const map = new Map<
      string,
      { model: string; records: ScanRecord[]; totalQuantity: number }
    >();

    scanRecords.forEach((record) => {
      const model = normalizeInboundModel(record.model);
      const key = buildInboundModelKey(model);
      if (!map.has(key)) {
        map.set(key, { model, records: [], totalQuantity: 0 });
      }
      const group = map.get(key)!;
      group.records.push(record);
      group.totalQuantity += record.quantity;
    });

    return Array.from(map.values())
      .map((group) => {
        const records = group.records.slice().sort((a, b) => b.id.localeCompare(a.id));
        return {
          model: group.model,
          version: '',
          records,
          totalQuantity: group.totalQuantity,
          count: group.records.length,
        };
      })
      .sort((a, b) => (b.records[0]?.id || '').localeCompare(a.records[0]?.id || ''));
  }, [scanRecords]) as InboundAggregatedRecord[];

  const erpLineProgressItems = useMemo<InboundErpLineProgress[]>(() => {
    if (!erpVoucher) {
      return [];
    }

    return buildInboundProgress(getPurchaseReceiveBindingLines(erpVoucher), allScanRecords).map(({ scannedItems, ...line }) => ({
      ...line,
      scannedRecords: scannedItems,
    }));
  }, [erpVoucher, allScanRecords]);

  const erpCompletedLineCount = useMemo(
    () => erpLineProgressItems.filter((line) => line.status === 'complete').length,
    [erpLineProgressItems]
  );
  const incompleteErpLineCount = erpVoucher
    ? Math.max(0, erpLineProgressItems.length - erpCompletedLineCount)
    : 0;
  const hasMatchingErpVoucher = draftReady && erpVoucher?.accountKey === selectedAccountKey &&
    erpVoucher?.code.trim().toUpperCase() === selectedVoucherCode &&
    inboundNo.trim().toUpperCase() === selectedVoucherCode &&
    Boolean(currentWarehouse && erpVoucher?.warehouseName.trim() === currentWarehouse.name.trim());
  const erpStatus = !selectedAccountKey || !selectedVoucherCode ? 'waiting'
    : erpVoucherError ? 'failed'
    : erpVoucherLoading || checkingVoucherOnSave ? 'checking'
    : hasMatchingErpVoucher ? (erpVoucherFromCache ? 'cached' : 'verified')
    : 'pending';
  const inboundReadyToSave = !hasPausedScans && draftReady && Boolean(erpVoucher) && scanRecords.length > 0 &&
    erpLineProgressItems.length > 0 && !erpLineProgressItems.some(line => ['over', 'invalid', 'unmatched'].includes(line.status));
  const inboundSaveLabel = !draftReady || !erpVoucher ? '请刷新核验'
    : incompleteErpLineCount === 0 ? '完成入库' : '保存本次入库';
  const requestSaveInbound = () => {
    if (!inboundReadyToSave || saving) return;
    if (incompleteErpLineCount === 0) return handleSaveInbound();
    alert.showAlert('本单尚未扫齐', `还有 ${incompleteErpLineCount} 项物料未扫齐。保存本次已扫记录并同步到电脑后，仍可打开本单继续扫描。`,
      [{ text: '继续扫码', style: 'cancel' }, { text: '保存本次入库', onPress: () => handleSaveInbound(true) }], 'warning');
  };

  const inboundListState = useMemo(
    () => `${[...expandedGroups].join('|')}::${[...confirmedGroups].join('|')}`,
    [expandedGroups, confirmedGroups]
  );

  const workflowSummaryItems = useMemo(
    () =>
      erpVoucher
        ? [
            {
              key: 'account',
              label: '账套',
              value: erpVoucher.accountName,
              icon: 'layers' as const,
              color: theme.success,
            },
            {
              key: 'inboundNo',
              label: '入库单号',
              value: inboundNo || erpVoucher.code,
              icon: 'file-text' as const,
              color: theme.success,
            },
            {
              key: 'supplier',
              label: '供应商',
              value: currentSupplier || erpVoucher.partnerName || 'ERP未返回',
              icon: 'truck' as const,
              color: currentSupplier || erpVoucher.partnerName ? theme.success : theme.warning,
            },
          ]
        : [
            {
              key: 'warehouse',
              label: '仓库',
              value: currentWarehouse?.name || Str.labelSelectWarehouse,
              icon: 'archive' as const,
              color: theme.primary,
            },
            {
              key: 'inboundNo',
              label: '入库单号',
              value: inboundNo || '首扫后生成',
              icon: 'file-text' as const,
              color: inboundNo ? theme.success : theme.textMuted,
            },
            {
              key: 'supplier',
              label: '供应商',
              value: currentSupplier || '待识别',
              icon: 'truck' as const,
              color: currentSupplier ? theme.success : theme.warning,
            },
          ],
    [
      currentSupplier,
      currentWarehouse?.name,
      erpVoucher,
      inboundNo,
      theme.primary,
      theme.success,
      theme.textMuted,
      theme.warning,
    ]
  );

  const renderInboundLeading = useCallback(
    (key: string) => {
      const isConfirmed = confirmedGroupsRef.current.has(key);

      return (
        <TouchableOpacity
          style={styles.checkbox}
          accessibilityRole="checkbox"
          accessibilityLabel={`确认入库 ${key.replace('|', ' ').trim()}`}
          accessibilityState={{ checked: isConfirmed }}
          activeOpacity={0.86}
          onPress={() => toggleConfirm(key)}
        >
          <AppIcon
            name={isConfirmed ? 'check-square' : 'square'}
            size={18}
            color={isConfirmed ? theme.success : theme.textMuted}
          />
        </TouchableOpacity>
      );
    },
    [styles.checkbox, theme.success, theme.textMuted, toggleConfirm]
  );

  const renderInboundDetail = useCallback(
    (record: ScanRecord) => (
      <TouchableOpacity
        key={record.id}
        style={styles.detailItem}
        onLongPress={() => handleDeleteRecord(record)}
        delayLongPress={500}
      >
        <Text style={styles.detailText}>
          版本: {record.version || '-'} | 批次: {record.batch || '-'} | 生产日期:{' '}
          {record.productionDate || '-'} | 数量: {record.quantity}
        </Text>
      </TouchableOpacity>
    ),
    [handleDeleteRecord, styles.detailItem, styles.detailText]
  );

  const renderAggregatedRecord = useCallback(
    ({ item }: { item: InboundAggregatedRecord }) => {
      const key = `${item.model}|${item.version}`;
      const isExpanded = expandedGroupsRef.current.has(key);
      const isConfirmed = confirmedGroupsRef.current.has(key);

      return (
        <AggregatedRecordItem
          groupKey={key}
          model={item.model}
          version={item.version}
          totalQuantity={item.totalQuantity}
          records={item.records}
          isExpanded={isExpanded}
          onToggle={toggleExpand}
          recordSignatureFields={INBOUND_RECORD_SIGNATURE_FIELDS}
          compareValues={[item.count, isConfirmed]}
          containerStyle={styles.itemContainer}
          rowStyle={[styles.itemRow, isConfirmed && styles.itemConfirmed]}
          contentStyle={styles.modelContent}
          titleStyle={[styles.itemModel, isConfirmed && styles.itemModelConfirmed]}
          subtitleStyle={[styles.itemBatch, isConfirmed && styles.itemModelConfirmed]}
          quantityStyle={[styles.itemQty, isConfirmed && styles.itemQtyConfirmed]}
          detailsContainerStyle={styles.detailsContainer}
          chevronColor={isConfirmed ? theme.success : theme.textPrimary}
          toggleOnRowPress={false}
          renderLeading={renderInboundLeading}
          renderDetail={renderInboundDetail}
        />
      );
    },
    [
      renderInboundDetail,
      renderInboundLeading,
      styles,
      theme.success,
      theme.textPrimary,
      toggleExpand,
    ]
  );

  const renderErpLineProgress = useCallback(
    ({ item }: { item: InboundErpLineProgress }) => (
      <InboundErpLineRow
        item={item}
        isExpanded={expandedGroupsRef.current.has(item.key)}
        styles={styles}
        theme={theme}
        toggleExpand={toggleExpand}
        handleDeleteRecord={handleDeleteRecord}
      />
    ),
    [handleDeleteRecord, styles, theme, toggleExpand]
  );

  const aggregatedRecordKeyExtractor = useCallback(
    (item: InboundAggregatedRecord) => `${item.model}|${item.version}`,
    []
  );

  const erpLineKeyExtractor = useCallback((item: InboundErpLineProgress) => item.key, []);

  const erpListEmpty = useMemo(() => (
    <AppEmptyState
      icon="package"
      title="ERP单据无明细"
      description="请返回待入库单刷新后重试"
      compact
      style={styles.empty}
    />
  ), [styles.empty]);
  const recordListEmpty = useMemo(() => (
    <AppEmptyState
      icon="package"
      title={erpVoucherError ? 'ERP单据加载失败' : '暂无扫描记录'}
      description={erpVoucherError || '扫码后的待入库记录会显示在这里'}
      compact
      style={styles.empty}
    />
  ), [erpVoucherError, styles.empty]);

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']}
    >
      <View style={styles.container}>
        <WarehouseWorkHeader>
          <UiPageHeader
            title="入库扫描"
            onBack={requestBack}
            backLabel="返回采购入库单列表"
            rightIcon="refresh-cw"
            rightLabel="刷新ERP采购入库单与草稿"
            rightDisabled={erpVoucherLoading || saving || (draftWritePaused && draftReady)}
            onRightPress={() => {
              void handleRefreshErpVoucher();
            }}
          />

          <UiWorkflowSummary items={workflowSummaryItems} />
          <WarehouseConnectionStatus erpStatus={erpStatus} />
        </WarehouseWorkHeader>

        {/* 扫码输入 */}
        <WarehouseScanInput
          inputRef={inputRef}
          rejectionScope={`${inboundDraftScope}:${currentWarehouse?.id ?? ''}`}
          active={inputValue.length > 0}
          processing={erpVoucherLoading || saving}
          statusLabel={
            draftWritePaused
              ? `暂存失败 · 待保存 ${pausedScanCount} 条`
              : hasPausedScans
                ? `待处理 ${pausedScanCount} 条已暂停`
                : erpVoucherLoading
                  ? '正在读取ERP采购入库单'
                  : erpVoucher
                    ? '采购入库扫码核对'
                    : currentInboundStep === 'scan'
                      ? '入库扫码录入'
                      : '继续扫码或确认保存'
          }
          value={inputValue}
          onChangeText={handleInputChange}
          onSubmitEditing={handleSubmitEditing}
          placeholder={currentInboundPlaceholder}
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          autoFocus={!alert.visible}
          editable={draftReady && !saving && !erpVoucherLoading && Boolean(erpVoucher)}
          showSoftInputOnFocus={false}
          actionIcon={draftWritePaused ? 'rotate-cw' : hasPausedScans ? 'play' : undefined}
          actionLabel={draftWritePaused ? '重试保存扫码' : hasPausedScans ? '继续处理待扫码队列' : '提交入库扫码内容'}
          actionDisabled={!draftReady || !erpVoucher || saving || (draftWritePaused && scanBusy)}
          actionLoading={erpVoucherLoading || (draftWritePaused && scanBusy)}
          onActionPress={() => {
            if (hasPausedScans) {
              resumePausedScans();
              return;
            }
            if (inputValue.trim()) {
              handleSubmitEditing();
              return;
            }
            focusScannerInput(0);
          }}
        />

        {/* 物料列表 */}
        <WarehouseWorkPanel
          title={erpVoucher ? '本单物料' : '待入库记录'}
          count={erpVoucher
            ? `${erpCompletedLineCount}/${erpLineProgressItems.length} 完成`
            : `${aggregatedRecords.length} 型号 / ${totalQuantity} PCS${
                confirmedCount > 0 ? ` / 已确认 ${confirmedCount}` : ''
              }`}
        >
          {erpVoucher ? (
            <FlatList
              style={styles.list}
              contentContainerStyle={
                erpLineProgressItems.length === 0 ? styles.listEmptyContent : styles.listContent
              }
              data={erpLineProgressItems}
              renderItem={renderErpLineProgress}
              keyExtractor={erpLineKeyExtractor}
              extraData={inboundListState}
              keyboardShouldPersistTaps="handled"
              removeClippedSubviews={Platform.OS === 'android'}
              ListEmptyComponent={erpListEmpty}
            />
          ) : (
            <FlatList
              style={styles.list}
              contentContainerStyle={
                aggregatedRecords.length === 0 ? styles.listEmptyContent : styles.listContent
              }
              data={aggregatedRecords}
              renderItem={renderAggregatedRecord}
              keyExtractor={aggregatedRecordKeyExtractor}
              extraData={inboundListState}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={12}
              maxToRenderPerBatch={16}
              windowSize={7}
              removeClippedSubviews={Platform.OS === 'android'}
              ListEmptyComponent={recordListEmpty}
            />
          )}

          {/* 操作按钮 */}
          {scanRecords.length > 0 && (
            <WarehouseWorkActions
              wideSubmit
              clear={{
                label: Str.btnClear,
                icon: 'trash-2',
                variant: 'secondary',
                disabled: saving || !draftReady || hasPausedScans,
                onPress: handleClearRecords,
              }}
              submit={{
                label: inboundSaveLabel,
                icon: 'check-circle',
                variant: 'success',
                color: theme.success,
                onPress: requestSaveInbound,
                disabled: saving || !inboundReadyToSave,
                loading: saving,
              }}
            />
          )}
        </WarehouseWorkPanel>

        {alert.AlertComponent}
        <ToastContainer />
      </View>
    </Screen>
  );
}
