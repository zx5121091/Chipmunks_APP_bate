import { receiptWarning, recordAcceptedDocument } from '@/utils/documentSyncReceipt';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import { View, Text, Platform, FlatList, type TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useConfirmedRouteExit } from '@/hooks/useConfirmedRouteExit';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Spacing, Typography, type Theme } from '@/constants/theme';
import { Screen } from '@/components/Screen';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppFormField } from '@/components/AppFormField';
import { IntegerInput } from '@/components/IntegerInput';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AggregatedRecordItem } from '@/components/AggregatedRecordItem';
import {
  UiPageHeader,
  UiSafeBottomBar,
  UiToolbarButton,
  UiWorkflowSummary,
} from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { useCustomAlert } from '@/components/CustomAlert';
import { createStyles } from './styles';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { useScannerSession } from '@/hooks/useScannerSession';
import { logger } from '@/utils/logger';
import {
  Warehouse,
  getActiveRules,
  detectRule,
  QRCodeRuleConflictError,
  parseWithRule,
  FIELD_LABELS,
  assertPackageIsNotSplit,
  matchesLegacyPackage,
  requireActiveInternalLabel,
  getInternalLabelSpecifications,
  getInventoryCodeByModel,
  getExistingInventoryCheckRecordIds,
  addInventoryCheckRecordsBatch,
  generateCheckNo,
  getInventoryCheckArchiveSnapshot,
  generateId,
  updateInventoryCheckDocumentSyncStatus,
} from '@/utils/database';
import { isQRCode, recoverConfirmedScannerContent, shouldWaitForQRCodeContinuation } from '@/utils/qrcodeParser';
import { buildPackageKey, packageFieldValue, packageKeysMatch } from '@/utils/packageRecognition';
import { assertRuleSupplierForScan } from '@/utils/ruleSupplierValidation';
import { fetchCurrentStockByInventoryCode } from '@/utils/erpCurrentStock';
import { assertInternalLabelStockMatches, internalLabelPackageKey, INTERNAL_LABEL_RULE_ID, INTERNAL_LABEL_RULE_NAME, isInternalLabelInput, isInternalLabelPackageKey } from '@/utils/internalLabelCode';
import { parseQuantity } from '@/utils/quantity';
import { buildInboundModelKey, buildInboundModelVersionKey } from '@/utils/inboundRecords';
import {
  feedbackSuccess,
  feedbackError,
  feedbackWarning,
  feedbackClear,
  feedbackClearFailed,
  feedbackDuplicate,
  feedbackConfirm,
  feedbackInventoryComplete,
  feedbackNotBound,
  feedbackDeleted,
  useFeedbackCleanup,
} from '@/utils/feedback';
import { useToast } from '@/utils/toast';
import { workDraftStorage as AsyncStorage } from '@/utils/workDraftIsolation';
import { safeJsonParseNullable } from '@/utils/json';
import { getPortableSetting } from '@/utils/portableSettings';
import { formatDate, getISODateTime } from '@/utils/time';
import { STORAGE_KEYS, SyncConfig } from '@/constants/config';
import { formatSyncErrorMessage, syncExcelToComputer } from '@/utils/excel';
import {
  buildInventoryExportFileNameFromNo,
  buildInventorySheets,
  InventoryExportMode,
  InventoryExportRecord,
} from '@/utils/inventoryExport';
import { hasMatchingTraceNo, sanitizeStructuredScannerInput } from '@/utils/scannerInput';
import {
  ERP_ACCOUNTS,
  isErpAccountAvailable,
  type ErpAccountConfig,
  type ErpAccountKey,
} from '@/utils/erpAccounts';
import {
  getInventoryCodeLookupKey,
  reconcileInventoryRecords,
} from '@/utils/inventoryReconciliation';

// 扫描记录（每条独立）
interface ScanRecord {
  id: string;
  traceCode: string; // 追溯码（二维码原始内容）
  model: string;
  batch: string;
  quantity: number;
  actualQuantity?: number;
  inventoryCode?: string;
  internalSpecification?: string;
  scanTime: string;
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
}

type InventoryScanInput = { code: string; previousNativeText: string | null };
type InventoryScanDraft = { record: ScanRecord; successMessage: string };

type InventoryAggregatedRecord = {
  key: string;
  model: string;
  internalSpecification?: string;
  version: string;
  records: ScanRecord[];
  totalQuantity: number;
  actualTotalQuantity: number;
  count: number;
};

const INVENTORY_RECORD_SIGNATURE_FIELDS = [
  'id',
  'version',
  'batch',
  'sourceNo',
  'package',
  'productionDate',
  'quantity',
  'actualQuantity',
  'internalSpecification',
] as const;

const buildInventoryGroupKey = (record: ScanRecord) =>
  JSON.stringify(isInternalLabelPackageKey(record.package_key)
    ? [INTERNAL_LABEL_RULE_ID, record.inventoryCode?.trim().toUpperCase() || '', record.version || '']
    : [record.model || '', record.version || '']);

const INVENTORY_CHECK_RECORDS_KEY = 'inventory_check_records_by_erp_account_v1';
type InventoryDraftStore = Record<string, ScanRecord[]>;

const getInventoryWarehouseForAccount = (account: ErpAccountConfig): Warehouse => ({
  id: `erp-account:${account.key}`,
  name: account.expectedWarehouseName.trim() || account.name,
  description: `${account.name} ERP盘点仓库`,
});

const getDraftScopeKey = (accountKey: ErpAccountKey, warehouseId: string): string =>
  `${accountKey}::${warehouseId}`;

const createQuantityModalStyles = (theme: Theme) => ({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    paddingHorizontal: Spacing.md,
  },
  editOverlay: {
    paddingVertical: Spacing.md,
  },
  quantityField: {
    marginBottom: 0,
  },
  quantityActions: {
    marginTop: 0,
  },
  quantityInput: { minHeight: 44 },
  quantityError: { ...Typography.formHint, color: theme.error, marginTop: Spacing.xs },
});

export default function InventoryScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const quantityModalStyles = useResponsiveStyles(theme, createQuantityModalStyles);
  const router = useSafeRouter();
  const { showToast, ToastContainer } = useToast({ persistentErrors: true });
  const alert = useCustomAlert({ persistentErrors: true });
  const { showConfirm } = alert;

  const [selectedAccount, setSelectedAccount] = useState<ErpAccountConfig>(ERP_ACCOUNTS[0]);
  const selectedAccountRef = useRef<ErpAccountConfig>(ERP_ACCOUNTS[0]);
  const selectedAccountAvailable = isErpAccountAvailable(selectedAccount);

  // 输入
  const inputRef = useRef<WarehouseScanInputHandle>(null);
  const activeRulesRef = useRef<Awaited<ReturnType<typeof getActiveRules>> | null>(null);
  const processingRef = useRef(false);
  const scanGenerationRef = useRef(0);
  const postProcessTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenActiveRef = useRef(true);
  const inventorySessionRef = useRef(0);
  const draftReadyRef = useRef(false);
  const [draftReady, setDraftReady] = useState(false);
  const scannerFocusBlockedRef = useRef(false);
  // 扫码队列 - 暂存处理中的新扫码
  const scanQueueRef = useRef<InventoryScanInput[]>([]);
  const processScanRef = useRef<(scan: InventoryScanInput | InventoryScanDraft) => void>(() => undefined);
  const pendingScanDraftRef = useRef<InventoryScanDraft | null>(null);
  const conflictScanRef = useRef<InventoryScanInput | null>(null);
  const [ruleConflictPaused, setRuleConflictPaused] = useState(false);
  const scanDraftWriteRef = useRef<Promise<void> | null>(null);
  const [pausedScanCount, setPausedScanCount] = useState(0);

  // 盘点仓库由账套固定映射，不允许再手动组合账套与仓库。
  const [currentWarehouse, setCurrentWarehouse] = useState<Warehouse>(() =>
    getInventoryWarehouseForAccount(ERP_ACCOUNTS[0])
  );
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const accountSwitchInProgressRef = useRef<'reading' | 'writing' | null>(null);

  // 扫描记录
  const [scanRecords, setScanRecords] = useState<ScanRecord[]>([]);
  const scanRecordsRef = useRef<ScanRecord[]>([]);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const expandedGroupsRef = useRef<Set<string>>(new Set());
  const replaceScanRecords = useCallback((records: ScanRecord[]) => {
    scanRecordsRef.current = records;
    setScanRecords(records);
  }, []);

  const draftMutationQueueRef = useRef<Promise<void>>(Promise.resolve());
  const draftStoreSnapshotRef = useRef<{ raw: string; store: InventoryDraftStore } | null>(null);
  const cleaningDraftRef = useRef(false);
  const [cleaningDraft, setCleaningDraft] = useState(false);

  const enqueueDraftMutation = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const queuedTask = draftMutationQueueRef.current.then(task, task);
    draftMutationQueueRef.current = queuedTask.then(
      () => undefined,
      () => undefined
    );
    return queuedTask;
  }, []);

  const readCheckDraftStore = useCallback(async (): Promise<InventoryDraftStore> => {
    const savedRecords = await AsyncStorage.getItem(INVENTORY_CHECK_RECORDS_KEY);
    if (!savedRecords) {
      draftStoreSnapshotRef.current = null;
      return {};
    }
    const cached = draftStoreSnapshotRef.current;
    if (cached?.raw === savedRecords) return cached.store;

    const parsed = safeJsonParseNullable<unknown>(savedRecords, 'inventory.scanRecords');
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
      throw new Error('盘点草稿格式异常，未覆盖原草稿');
    }

    const store = parsed as InventoryDraftStore;
    draftStoreSnapshotRef.current = { raw: savedRecords, store };
    return store;
  }, []);

  const writeCheckDraftStore = useCallback(async (store: InventoryDraftStore) => {
    const raw = JSON.stringify(store);
    await AsyncStorage.setItem(INVENTORY_CHECK_RECORDS_KEY, raw);
    draftStoreSnapshotRef.current = { raw, store };
  }, []);

  const getDraftRecords = useCallback(
    async (
      warehouse: Warehouse | null | undefined,
      accountKey: ErpAccountKey,
      isCurrent: () => boolean
    ): Promise<ScanRecord[]> => {
      if (!warehouse) {
        return [];
      }

      const records = await enqueueDraftMutation(async () => {
        const store = await readCheckDraftStore();
        const scope = getDraftScopeKey(accountKey, warehouse.id);
        const savedRecords = store[scope];
        if (savedRecords !== undefined && !Array.isArray(savedRecords)) {
          throw new Error('本账套盘点草稿格式异常，未覆盖原草稿');
        }
        if (!savedRecords?.length) return [];

        // SQLite is committed before draft cleanup. An interrupted cleanup can
        // leave a mixture of committed records and genuinely pending scans.
        const committed = await getExistingInventoryCheckRecordIds(savedRecords.map(record => record.id));
        if (!committed.size) return savedRecords;
        const pending = savedRecords.filter(record => !committed.has(record.id.trim()));
        if (!isCurrent()) return pending;
        const nextStore = { ...store };
        if (pending.length) nextStore[scope] = pending;
        else delete nextStore[scope];
        cleaningDraftRef.current = true;
        setCleaningDraft(true);
        try {
          await writeCheckDraftStore(nextStore);
        } catch (error) {
          logger.warn('[盘点] 清理已保存草稿失败，仍只恢复未落库记录:', error);
        } finally {
          cleaningDraftRef.current = false;
          if (screenActiveRef.current) setCleaningDraft(false);
        }
        return pending;
      });

      // Older drafts contain only the package key. Recover the display value locally.
      const missingSpecifications = records.filter(record =>
        record.internalSpecification === undefined && isInternalLabelPackageKey(record.package_key)
      );
      if (!missingSpecifications.length) return records;

      const specifications = await getInternalLabelSpecifications(missingSpecifications.map(record => record.package_key))
        .catch(() => new Map<string, string>());
      return records.map(record => {
        if (record.internalSpecification !== undefined || !record.package_key) return record;
        const specification = specifications.get(record.package_key);
        return specification ? { ...record, internalSpecification: specification } : record;
      });
    },
    [enqueueDraftMutation, readCheckDraftStore, writeCheckDraftStore]
  );

  // 每个 ERP 账套拥有独立盘点草稿；仓库由账套固定映射。
  const loadCheckRecords = useCallback(
    async (warehouse: Warehouse | null | undefined, account: ErpAccountConfig, session: number) => {
      try {
        if (!warehouse) {
          logger.log('[盘点] 当前仓库未加载，跳过恢复');
          return;
        }

        const draftRecords = await getDraftRecords(warehouse, account.key,
          () => screenActiveRef.current && inventorySessionRef.current === session);
        if (!screenActiveRef.current || session !== inventorySessionRef.current) return;
        const pendingRecordId = pendingScanDraftRef.current?.record.id;
        // A rejected storage call may already have written its data. Publish the
        // pending scan only after the retry confirms the write.
        const records = pendingRecordId
          ? draftRecords.filter(record => record.id !== pendingRecordId)
          : draftRecords;
        replaceScanRecords(records);

        if (records.length > 0) {
          showToast(`已恢复 ${account.name} 的 ${records.length} 条盘点暂存`, 'success');
        }
      } catch (error) {
        logger.error('[盘点] 加载记录失败:', error);
        throw error;
      }
    },
    [getDraftRecords, replaceScanRecords, showToast]
  );

  // 保存当前账套的盘点草稿。
  const saveCheckRecords = useCallback(
    async (
      records: ScanRecord[],
      warehouse: Warehouse | null | undefined,
      accountKey: ErpAccountKey,
      beginWrite?: () => boolean
    ): Promise<boolean> => {
      return enqueueDraftMutation(async () => {
        try {
          if (!warehouse) {
            return false;
          }

          const store = { ...await readCheckDraftStore() };
          const scopeKey = getDraftScopeKey(accountKey, warehouse.id);

          if (records.length > 0) {
            store[scopeKey] = records;
          } else {
            delete store[scopeKey];
          }

          if (beginWrite && !beginWrite()) return false;
          await writeCheckDraftStore(store);
          return true;
        } catch (error) {
          logger.error('[盘点] 保存记录失败:', error);
          return false;
        }
      });
    },
    [enqueueDraftMutation, readCheckDraftStore, writeCheckDraftStore]
  );

  const saveScannedDraft = useCallback(async (draft: InventoryScanDraft, isCurrent: () => boolean) => {
    const nextRecords = [draft.record, ...scanRecordsRef.current];
    // Reading the draft (including a database reopen) can still be abandoned.
    // Register the operation immediately before handing the new snapshot to storage.
    const write: Promise<void> = saveCheckRecords(nextRecords, currentWarehouse, selectedAccount.key, () => {
      if (!isCurrent()) return false;
      scanDraftWriteRef.current = write;
      return true;
    }).then(saved => {
      if (!isCurrent() && scanDraftWriteRef.current !== write) return;
      pendingScanDraftRef.current = saved ? null : draft;
      if (!isCurrent()) return;
      setPausedScanCount(saved ? 0 : scanQueueRef.current.length + 1);
      if (!saved) {
        showToast('盘点暂存结果未确认，请重试保存，或返回后核对草稿', 'error');
        feedbackError();
        return;
      }
      replaceScanRecords(nextRecords);
      showToast(draft.successMessage, 'success');
      feedbackSuccess();
    });
    try {
      await write;
    } finally {
      if (scanDraftWriteRef.current === write) scanDraftWriteRef.current = null;
    }
  }, [currentWarehouse, replaceScanRecords, saveCheckRecords, selectedAccount.key, showToast]);

  // 清空指定账套和仓库的盘点草稿。
  const clearCheckRecords = useCallback(
    async (warehouse: Warehouse | null | undefined, accountKey: ErpAccountKey) => {
      return enqueueDraftMutation(async () => {
        try {
          if (!warehouse) {
            return false;
          }

          const store = { ...await readCheckDraftStore() };
          delete store[getDraftScopeKey(accountKey, warehouse.id)];

          await writeCheckDraftStore(store);
          return true;
        } catch (error) {
          logger.error('[盘点] 清空记录失败:', error);
          return false;
        }
      });
    },
    [enqueueDraftMutation, readCheckDraftStore, writeCheckDraftStore]
  );

  // 任意盘点明细都可修正实盘数量，扫描时默认使用标签数量。
  const [quantityModalVisible, setQuantityModalVisible] = useState(false);
  const quantityModalVisibleRef = useRef(false);
  const [editingRecord, setEditingRecord] = useState<ScanRecord | null>(null);
  const [quantityInput, setQuantityInput] = useState('');
  const [quantityError, setQuantityError] = useState('');
  const quantityInputRef = useRef<TextInput>(null);

  // 保存状态
  const [saving, setSaving] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [saveConfirmVisible, setSaveConfirmVisible] = useState(false);
  const saveConfirmRef = useRef(false);
  const [reconciliationProgress, setReconciliationProgress] = useState('');
  const saveInProgressRef = useRef(false);
  const saveOperationRef = useRef<{ settled: Promise<void>; finish: () => void; verifying: boolean } | null>(null);
  const beginSaveOperation = useCallback((verifying = false) => {
    let finish!: () => void;
    const settled = new Promise<void>(resolve => { finish = resolve; });
    const operation = { settled, finish, verifying };
    saveOperationRef.current = operation;
    return operation;
  }, []);
  const finishSaveOperation = useCallback((operation: { settled: Promise<void>; finish: () => void }, session: number) => {
    if (saveOperationRef.current === operation) {
      saveOperationRef.current = null;
      saveInProgressRef.current = false;
      if (screenActiveRef.current && session === inventorySessionRef.current) {
        setSaving(false);
        setReconciliationProgress('');
      }
    }
    operation.finish();
  }, []);

  const {
    inputValue, liveInputValueRef, submitTimerRef, handleInputChange, handleSubmitEditing, resetScannerInput,
  } = useScannerSession({
    inputRef,
    nativeMode: 'recent',
    getSession: () => screenActiveRef.current ? inventorySessionRef.current : null,
    canAccept: () => draftReadyRef.current && !quantityModalVisibleRef.current && !saveConfirmRef.current &&
      !saveInProgressRef.current && !accountSwitchInProgressRef.current &&
      selectedAccountRef.current.key === selectedAccount.key,
    resolveCode: (raw, previousNativeText) =>
      recoverConfirmedScannerContent(raw, previousNativeText, activeRulesRef.current ?? []),
    getTiming: (text) => ({
      delay: 150,
      shouldWaitForMore: async (isCurrent) => {
        const rules = activeRulesRef.current ?? await getActiveRules();
        if (!isCurrent()) return false;
        activeRulesRef.current = rules;
        return shouldWaitForQRCodeContinuation(sanitizeStructuredScannerInput(text), rules);
      },
    }),
    onScan: (code, previousNativeText) => acceptInventoryScan(code, previousNativeText),
  });

  const blockWhileScanPaused = useCallback(() => {
    if (conflictScanRef.current) {
      showToast('解析规则冲突，请先修正规则并继续处理待盘扫码', 'warning');
      return true;
    }
    if (pendingScanDraftRef.current) {
      showToast('请先重试保存待处理扫码', 'warning');
      return true;
    }
    return false;
  }, [showToast]);

  const hasAbandonableWork = () => Boolean(saveOperationRef.current?.verifying || accountSwitchInProgressRef.current || processingRef.current || conflictScanRef.current ||
    pendingScanDraftRef.current || scanQueueRef.current.length || liveInputValueRef.current.trim());
  const protectedWork = () => {
    if (saveInProgressRef.current && !saveOperationRef.current?.verifying) return '正在完成盘点，请稍候';
    if (scanDraftWriteRef.current) return '正在保存本次扫码，保存完成后可返回';
    if (cleaningDraftRef.current) return '正在整理已提交的盘点草稿，请稍候再返回';
    if (accountSwitchInProgressRef.current === 'writing') return '正在保存当前账套盘点草稿，保存完成后可返回';
    return '';
  };
  const requestBack = useConfirmedRouteExit(
    saving || switchingAccount || cleaningDraft || scanBusy || pausedScanCount > 0 || Boolean(inputValue.trim()),
    proceed => {
      const message = protectedWork();
      if (message) {
        showToast(message, 'warning');
        return;
      }
      if (!hasAbandonableWork()) {
        proceed();
        return;
      }
      const session = inventorySessionRef.current;
      const generation = scanGenerationRef.current;
      const exitMessage = saveOperationRef.current?.verifying ? '正在核对 ERP 库存。离开将停止本次盘点提交，扫码草稿会保留。'
        : accountSwitchInProgressRef.current ? '正在切换账套。离开将停止读取，已暂存的记录会保留。'
        : pendingScanDraftRef.current
        ? '上次扫码的暂存结果未确认。离开后请先核对草稿，再重扫缺少的包装。其余待处理扫码将放弃。'
        : '已暂存的记录会保留。重新进入后请核对草稿，重扫尚未暂存的包装。';
      showConfirm('离开盘点？', exitMessage, () => {
        if (!screenActiveRef.current || session !== inventorySessionRef.current ||
            generation !== scanGenerationRef.current) return;
        const currentWork = protectedWork();
        if (currentWork) {
          showToast(currentWork, 'warning');
          return;
        }
        const operation = saveOperationRef.current;
        if (operation?.verifying) finishSaveOperation(operation, session);
        scanGenerationRef.current += 1;
        accountSwitchInProgressRef.current = null;
        setSwitchingAccount(false);
        processingRef.current = false;
        scanQueueRef.current = [];
        conflictScanRef.current = null;
        setRuleConflictPaused(false);
        // A failed acknowledgment may have reached storage. Keep its retry entry
        // available if a parent guard leaves this screen mounted and focused.
        setPausedScanCount(pendingScanDraftRef.current ? 1 : 0);
        setScanBusy(false);
        if (postProcessTimerRef.current) clearTimeout(postProcessTimerRef.current);
        postProcessTimerRef.current = null;
        resetScannerInput({ clearNative: true });
        proceed();
      }, false, '离开盘点');
    }
  );
  useHardwareBack(() => {
    if (!protectedWork() && !hasAbandonableWork()) return false;
    requestBack();
    return true;
  });

  const focusScannerInput = useCallback((delay = 0) => {
    if (screenActiveRef.current && !scannerFocusBlockedRef.current) inputRef.current?.focus(delay);
  }, []);

  const resumeQueuedScans = useCallback(() => {
    if (!screenActiveRef.current || processingRef.current || conflictScanRef.current || pendingScanDraftRef.current || quantityModalVisibleRef.current || saveConfirmRef.current ||
      saveInProgressRef.current || accountSwitchInProgressRef.current) {
      return;
    }

    const nextCode = scanQueueRef.current.shift();
    if (nextCode) {
      processScanRef.current(nextCode);
      return;
    }

    focusScannerInput(0);
  }, [focusScannerInput]);

  useEffect(
    () => () => {
      if (postProcessTimerRef.current) {
        clearTimeout(postProcessTimerRef.current);
      }
    },
    []
  );

  useEffect(() => {
    const scannerFocusBlocked = quantityModalVisible || saveConfirmVisible || saving || alert.visible;
    scannerFocusBlockedRef.current = scannerFocusBlocked;
    if (!scannerFocusBlocked) focusScannerInput(80);
  }, [focusScannerInput, alert.visible, quantityModalVisible, saveConfirmVisible, saving]);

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

  // 删除单条记录
  const handleDeleteRecord = useCallback(
    (record: ScanRecord) => {
      if (saveInProgressRef.current || accountSwitchInProgressRef.current) return;
      showConfirm(
        '确认删除',
        '确定要删除这条记录吗？',
        () => {
          if (saveInProgressRef.current || accountSwitchInProgressRef.current ||
            selectedAccountRef.current.key !== selectedAccount.key) return;
          if (blockWhileScanPaused()) return;
          if (processingRef.current || scanQueueRef.current.length > 0 || submitTimerRef.current) {
            showToast('请等待当前扫码处理完成后再删除记录', 'warning');
            return;
          }
          saveInProgressRef.current = true;
          setSaving(true);
          setReconciliationProgress('正在删除盘点暂存');
          const session = inventorySessionRef.current;
          const operation = beginSaveOperation();
          void (async () => {
            try {
              const updated = scanRecordsRef.current.filter((r) => r.id !== record.id);
              const saved = await saveCheckRecords(updated, currentWarehouse, selectedAccount.key);
              if (!screenActiveRef.current || session !== inventorySessionRef.current) return;
              if (!saved) {
                showToast('删除暂存失败，请重试', 'error');
                feedbackError();
                return;
              }
              replaceScanRecords(updated);
              showToast('记录已删除', 'success');
              void feedbackDeleted();
            } finally {
              finishSaveOperation(operation, session);
            }
          })();
        },
        true
      );
    },
    [showConfirm, beginSaveOperation, blockWhileScanPaused, currentWarehouse, finishSaveOperation, replaceScanRecords, saveCheckRecords, selectedAccount.key, showToast, submitTimerRef]
  );

  // 自动清理震动和提示音
  useFeedbackCleanup();

  // 页面聚焦时初始化和恢复数据
  useFocusEffect(
    useCallback(() => {
      screenActiveRef.current = true;
      setCleaningDraft(cleaningDraftRef.current);
      setSwitchingAccount(Boolean(accountSwitchInProgressRef.current));
      activeRulesRef.current = null;
      const session = ++inventorySessionRef.current;
      draftReadyRef.current = false;
      setDraftReady(false);
      processingRef.current = false;
      setScanBusy(Boolean(scanDraftWriteRef.current) ||
        (!conflictScanRef.current && !pendingScanDraftRef.current && scanQueueRef.current.length > 0));
      let isActive = true;
      const init = async () => {
        try {
          // 上一次进入可能正在提交；等其落盘后再恢复，不能把旧内存当成新草稿。
          await saveOperationRef.current?.settled;
          await scanDraftWriteRef.current;
          if (!isActive || session !== inventorySessionRef.current) return;
          setSaving(false);
          setReconciliationProgress('');
          const account = selectedAccountRef.current;
          const warehouse = getInventoryWarehouseForAccount(account);
          setCurrentWarehouse(warehouse);
          await loadCheckRecords(warehouse, account, session);

          if (isActive && session === inventorySessionRef.current) {
            draftReadyRef.current = true;
            setDraftReady(true);
            const pendingCount = pendingScanDraftRef.current || conflictScanRef.current ? scanQueueRef.current.length + 1 : 0;
            setPausedScanCount(pendingCount);
            setScanBusy(pendingCount === 0 && scanQueueRef.current.length > 0);
            if (pendingCount === 0 && scanQueueRef.current.length > 0) resumeQueuedScans();
            else focusScannerInput(100);
          }
        } catch (error) {
          logger.error('[扫码盘点] 初始化失败:', error);
          if (isActive) {
            showToast('盘点暂存读取失败，请重新进入页面重试，原草稿未覆盖', 'error');
          }
        }
      };

      void init();

      return () => {
        isActive = false;
        draftStoreSnapshotRef.current = null;
        inventorySessionRef.current += 1;
        draftReadyRef.current = false;
        screenActiveRef.current = false;
        const verification = saveOperationRef.current;
        if (verification?.verifying) finishSaveOperation(verification, session);
        if (!conflictScanRef.current && !pendingScanDraftRef.current && !scanDraftWriteRef.current) scanQueueRef.current = [];
        resetScannerInput();
        saveConfirmRef.current = false;
        setSaveConfirmVisible(false);
        if (postProcessTimerRef.current) {
          clearTimeout(postProcessTimerRef.current);
          postProcessTimerRef.current = null;
        }
      };
    }, [finishSaveOperation, focusScannerInput, loadCheckRecords, resetScannerInput, resumeQueuedScans, showToast])
  );

  const handleAccountChange = useCallback(
    async (nextAccount: ErpAccountConfig) => {
      if (
        nextAccount.key === selectedAccount.key ||
        !draftReadyRef.current ||
        saveInProgressRef.current ||
        accountSwitchInProgressRef.current
      ) {
        return;
      }

      if (blockWhileScanPaused()) return;
      if (processingRef.current || scanQueueRef.current.length > 0 || submitTimerRef.current || liveInputValueRef.current.trim()) {
        showToast('请等待当前扫码处理完成后再切换账套', 'warning');
        return;
      }

      const session = inventorySessionRef.current;
      const generation = scanGenerationRef.current;
      const isCurrent = () => screenActiveRef.current && session === inventorySessionRef.current &&
        generation === scanGenerationRef.current;
      accountSwitchInProgressRef.current = 'reading';
      setSwitchingAccount(true);
      try {
        const currentRecords = [...scanRecordsRef.current];
        if (currentRecords.length > 0) {
          const saved = await saveCheckRecords(
            currentRecords,
            currentWarehouse,
            selectedAccount.key,
            () => {
              if (!isCurrent()) return false;
              accountSwitchInProgressRef.current = 'writing';
              return true;
            }
          );
          if (!isCurrent()) return;
          accountSwitchInProgressRef.current = 'reading';
          if (!saved) {
            showToast('当前盘点暂存失败，已取消切换账套', 'error');
            feedbackError();
            return;
          }
        }

        const nextWarehouse = getInventoryWarehouseForAccount(nextAccount);
        const nextRecords = await getDraftRecords(nextWarehouse, nextAccount.key, isCurrent);
        if (!isCurrent()) return;

        selectedAccountRef.current = nextAccount;
        setSelectedAccount(nextAccount);
        setCurrentWarehouse(nextWarehouse);
        replaceScanRecords(nextRecords);
        expandedGroupsRef.current = new Set();
        setExpandedGroups(new Set());
        setEditingRecord(null);
        quantityModalVisibleRef.current = false;
        setQuantityModalVisible(false);
        scanQueueRef.current = [];

        if (!isErpAccountAvailable(nextAccount)) {
          showToast(`${nextAccount.name}账套暂未开放`, 'warning');
        } else if (nextRecords.length > 0) {
          showToast(`已切换到 ${nextAccount.name}，恢复 ${nextRecords.length} 条暂存`, 'success');
        } else {
          showToast(`已切换到 ${nextAccount.name}`, 'success');
        }
      } catch (error) {
        if (!isCurrent()) return;
        logger.error('[盘点] 切换账套失败:', error);
        showToast('切换账套失败，当前盘点暂存未改变', 'error');
        feedbackError();
      } finally {
        // Keep native focus while switching, then discard any text and Enter events received under the lock.
        if (generation === scanGenerationRef.current) {
          accountSwitchInProgressRef.current = null;
          if (screenActiveRef.current) setSwitchingAccount(false);
        }
        if (isCurrent()) {
          resetScannerInput({ clearNative: true });
          if (selectedAccountRef.current.key === nextAccount.key && isErpAccountAvailable(nextAccount)) {
            focusScannerInput(120);
          }
        }
      }
    },
    [
      blockWhileScanPaused,
      currentWarehouse,
      focusScannerInput,
      liveInputValueRef,
      replaceScanRecords,
      resetScannerInput,
      getDraftRecords,
      saveCheckRecords,
      selectedAccount.key,
      showToast,
      submitTimerRef,
    ]
  );

  // 处理扫描（带参数版本）
  const processScan = useCallback(
    async (scan: InventoryScanInput | InventoryScanDraft) => {
      if (!draftReadyRef.current || processingRef.current || saveInProgressRef.current || saveConfirmRef.current) return;

      processingRef.current = true;
      setScanBusy(true);
      const session = inventorySessionRef.current;
      const generation = scanGenerationRef.current;
      const isCurrent = () => screenActiveRef.current && session === inventorySessionRef.current &&
        generation === scanGenerationRef.current;

      let code = 'code' in scan ? scan.code : scan.record.traceCode;
      try {
        if ('record' in scan) {
          await saveScannedDraft(scan, isCurrent);
          return;
        }

        const rules = activeRulesRef.current ?? await getActiveRules();
        if (!isCurrent()) return;
        activeRulesRef.current = rules;
        code = recoverConfirmedScannerContent(code, scan.previousNativeText, rules);
        if (!isQRCode(code, rules)) {
          if (scan === conflictScanRef.current) showToast('仍未匹配到解析规则，待盘扫码已保留', 'warning');
          return;
        }
        if (accountSwitchInProgressRef.current || switchingAccount) {
          showToast('正在切换账套，请稍候', 'warning');
          return;
        }
        if (!selectedAccountAvailable) {
          showToast(`${selectedAccount.name}账套暂未开放，不能开始盘点`, 'warning');
          feedbackWarning();
          return;
        }
        // 解析二维码
        const internal = isInternalLabelInput(code) ? await requireActiveInternalLabel(code) : null;
        const rule = internal ? null : await detectRule(code, rules);
        if (!isCurrent()) return;
        if (!rule && !internal) {
          showToast('没有匹配的二维码解析规则，请先在设置中配置', 'error');
          logger.error('[盘点] 无法识别二维码格式', { codeLength: code.length });
          feedbackError();
          return;
        }

        if (conflictScanRef.current === scan) {
          conflictScanRef.current = null;
          setRuleConflictPaused(false);
          setPausedScanCount(0);
        }
        const { standardFields, customFields } = rule ? parseWithRule(code, rule) : { standardFields: {}, customFields: {} };
        const packageKey = internal ? internalLabelPackageKey(internal.packageId)
          : rule ? buildPackageKey(rule, standardFields, FIELD_LABELS) : undefined;
        const traceNo = packageFieldValue(standardFields.traceNo);
        const model = internal?.inventoryName || standardFields.model || '';
        const batch = standardFields.batch || '';
        const quantity = internal?.quantity ?? parseQuantity(standardFields.quantity, { min: 1 });
        const version = standardFields.version || '';

        if (!model) {
          showToast('未识别到型号信息', 'error');
          feedbackError();
          logger.error('[盘点] 无法识别型号信息');
          return;
        }

        if (quantity === null) {
          logger.warn('[盘点] 要求正整数数量', { codeLength: code.length });
          showToast('二维码数量无效，请重新扫描', 'error');
          feedbackError();
          return;
        }

        // 盘点必须按“型号 + 可选版本号”匹配，保持与出入库一致。
        const inventoryCode = internal?.inventoryCode ?? await getInventoryCodeByModel(model, version);
        if (!isCurrent()) return;
        if (!inventoryCode) {
          showToast(`未绑定存货编码：${model}${version ? ` / ${version}` : ''}`, 'error');
          feedbackNotBound();
          return;
        }

        // 与出入库保持一致：只校验规则显式关联的供应商，内部标签使用独立登记校验。
        if (!internal) await assertRuleSupplierForScan({ rule, inventoryCode });
        if (!isCurrent()) return;

        if (internal && internal.accountKey !== selectedAccount.key) {
          const result = await fetchCurrentStockByInventoryCode(selectedAccount, internal.inventoryCode);
          assertInternalLabelStockMatches(internal, result.rows);
        }
        if (packageKey && !internal) await assertPackageIsNotSplit(packageKey);
        if (!isCurrent()) return;
        if (hasMatchingTraceNo(scanRecordsRef.current, traceNo) ||
            (packageKey && scanRecordsRef.current.some(record => packageKeysMatch(record.package_key, packageKey) ||
              (rule && !record.package_key && record.ruleId === rule.id && matchesLegacyPackage(packageKey, rule, record.traceCode))))) {
          inputRef.current?.showRejection();
          showToast(packageKey ? '本盘点单已扫过此包装' : '已扫过此追溯码', 'warning');
          feedbackDuplicate();
          return;
        }

        // 新增记录
        const newRecord: ScanRecord = {
          id: generateId(),
          traceCode: code, // 追溯码
          model,
          batch,
          quantity,
          actualQuantity: quantity,
          inventoryCode: inventoryCode || undefined,
          internalSpecification: internal?.specification.trim(),
          scanTime: new Date().toISOString(),
          ruleId: rule?.id ?? INTERNAL_LABEL_RULE_ID,
          ruleName: rule?.name ?? INTERNAL_LABEL_RULE_NAME,
          // 扩展字段
          package: standardFields.package || undefined,
          version: version || undefined,
          productionDate: standardFields.productionDate || undefined,
          traceNo: traceNo || undefined,
          package_key: packageKey,
          sourceNo: standardFields.sourceNo || undefined,
          // 占位字段解析值
          customFields: customFields || {},
        };

        const displayModel = internal ? newRecord.internalSpecification || internal.inventoryCode : model;
        const successMessage = internal && displayModel.length > 22 ? '已扫码' : `已扫码：${displayModel}`;
        await saveScannedDraft({ record: newRecord, successMessage }, isCurrent);
      } catch (e) {
        if (!isCurrent()) return;
        if (e instanceof QRCodeRuleConflictError && 'code' in scan) {
          conflictScanRef.current = scan;
          setRuleConflictPaused(true);
          const count = scanQueueRef.current.length + 1;
          setPausedScanCount(count);
          inputRef.current?.showRejection();
          alert.showAlert('解析规则冲突', `${e.message}\n含当前包共 ${count} 条已暂停。修正规则后，点扫码框右侧继续。`,
            [{ text: '知道了' }, { text: '去配置规则', onPress: () => router.push('/rules') }], 'warning');
          feedbackWarning();
          return;
        }
        logger.error('[盘点] 处理失败', { codeLength: code.length });
        showToast(e instanceof Error && e.message ? e.message : '处理失败，请重新扫描', 'error');
        feedbackError();
      } finally {
        if (isCurrent()) {
          processingRef.current = false;
          setScanBusy(!conflictScanRef.current && !pendingScanDraftRef.current && scanQueueRef.current.length > 0);
          // 当前会话处理完成后再接收下一条；旧页面不得解除新页面的扫码锁。
          if (postProcessTimerRef.current) {
            clearTimeout(postProcessTimerRef.current);
          }
          postProcessTimerRef.current = setTimeout(() => {
            postProcessTimerRef.current = null;
            if (isCurrent()) resumeQueuedScans();
          }, 0);
        }
      }
    },
    [
      resumeQueuedScans,
      alert, router,
      saveScannedDraft,
      selectedAccount,
      selectedAccountAvailable,
      showToast,
      switchingAccount,
    ]
  );
  useEffect(() => {
    processScanRef.current = processScan;
  }, [processScan]);

  const acceptInventoryScan = (code: string, previousNativeText: string | null) => {
    if (processingRef.current || pendingScanDraftRef.current || conflictScanRef.current || scanQueueRef.current.length > 0) {
      if (scanQueueRef.current.length >= 100) {
        showToast('已有 100 条扫码待处理，本次未接收，请等待后重扫', 'error');
        feedbackError();
        return;
      }
      scanQueueRef.current.push({ code, previousNativeText });
      if (pendingScanDraftRef.current || conflictScanRef.current) setPausedScanCount(scanQueueRef.current.length + 1);
      return;
    }
    processScan({ code, previousNativeText });
  };

  // 打开数量修改弹窗
  const openQuantityModal = useCallback((record: ScanRecord) => {
    if (!draftReadyRef.current || saveInProgressRef.current || accountSwitchInProgressRef.current) return;
    if (blockWhileScanPaused()) return;
    if (processingRef.current || scanQueueRef.current.length > 0 || submitTimerRef.current) {
      showToast('请等待当前扫码处理完成后再修改数量', 'warning');
      return;
    }
    scannerFocusBlockedRef.current = true;
    quantityModalVisibleRef.current = true;
    setEditingRecord(record);
    setQuantityInput(record.actualQuantity?.toString() || record.quantity.toString());
    setQuantityError('');
    setQuantityModalVisible(true);
  }, [blockWhileScanPaused, showToast, submitTimerRef]);

  // 确认修改数量（支持回车和按钮）
  const handleConfirmQuantity = async () => {
    if (!editingRecord || saveInProgressRef.current || accountSwitchInProgressRef.current) return;

    const qty = parseQuantity(quantityInput, { min: 0 });
    if (qty === null) {
      setQuantityError('请输入大于或等于 0 的整数');
      return;
    }

    saveInProgressRef.current = true;
    setSaving(true);
    setReconciliationProgress('正在保存实盘数量');
    const session = inventorySessionRef.current;
    const operation = beginSaveOperation();
    try {
      const nextRecords = scanRecordsRef.current.map((r) =>
        r.id === editingRecord.id ? { ...r, actualQuantity: qty } : r);
      const saved = await saveCheckRecords(nextRecords, currentWarehouse, selectedAccount.key);
      if (!screenActiveRef.current || session !== inventorySessionRef.current) return;
      if (!saved) {
        setQuantityError('实盘数量保存失败，原数量未修改，请重试');
        feedbackError();
        return;
      }
      replaceScanRecords(nextRecords);
      scannerFocusBlockedRef.current = false;
      quantityModalVisibleRef.current = false;
      setQuantityModalVisible(false);
      setEditingRecord(null);
      showToast(`实盘数量已改为 ${qty}`, 'success');
      feedbackConfirm();
    } finally {
      finishSaveOperation(operation, session);
      if (screenActiveRef.current && session === inventorySessionRef.current) setTimeout(resumeQueuedScans, 0);
    }
  };

  const handleCancelQuantity = () => {
    if (saveInProgressRef.current) return;
    scannerFocusBlockedRef.current = false;
    quantityModalVisibleRef.current = false;
    setQuantityModalVisible(false);
    setEditingRecord(null);
    setTimeout(resumeQueuedScans, 0);
  };

  const syncInventorySnapshot = async (
    records: InventoryExportRecord[],
    mode: InventoryExportMode,
    warehouse: Pick<Warehouse, 'id' | 'name'>,
    checkNo: string,
    recordIds: readonly string[],
  ): Promise<{ success: boolean; skipped: boolean; fileName?: string; message?: string }> => {
    const savedSyncConfig = await getPortableSetting(STORAGE_KEYS.SYNC_CONFIG);
    const syncConfig = savedSyncConfig
      ? safeJsonParseNullable<SyncConfig>(savedSyncConfig, 'inventory.syncConfig')
      : null;

    if (!syncConfig?.ip) {
      return { success: false, skipped: true };
    }

    const fileName = buildInventoryExportFileNameFromNo(warehouse.name, mode, checkNo);
    const archive = await getInventoryCheckArchiveSnapshot(checkNo, warehouse.id, recordIds);
    const result = await syncExcelToComputer(
      buildInventorySheets(records),
      '/inventory',
      syncConfig,
      undefined,
      undefined,
      undefined,
      fileName,
      { warehouse, accountKey: selectedAccount.key, ...archive },
    );

    return {
      success: result.success,
      skipped: false,
      fileName: result.fileName || fileName,
      message: result.message,
    };
  };

  const performSaveInventory = async () => {
    if (saveInProgressRef.current || accountSwitchInProgressRef.current) {
      return;
    }
    if (selectedAccountRef.current.key !== selectedAccount.key) {
      showToast('账套已切换，请重新确认完成盘点', 'warning');
      return;
    }
    if (blockWhileScanPaused()) return;
    if (processingRef.current || scanQueueRef.current.length > 0 ||
      submitTimerRef.current || quantityModalVisibleRef.current) {
      showToast('请等待扫码和数量调整完成后再完成盘点', 'warning');
      return;
    }
    if (!selectedAccountAvailable) {
      showToast(`${selectedAccount.name}账套暂未开放，无法核对ERP库存`, 'warning');
      feedbackWarning();
      return;
    }
    saveInProgressRef.current = true;
    setSaving(true);
    const session = inventorySessionRef.current;
    const operation = beginSaveOperation(true);
    const isCurrent = () => screenActiveRef.current && session === inventorySessionRef.current &&
      saveOperationRef.current === operation;
    try {
      const allDraftRecords = [...scanRecordsRef.current];
      if (allDraftRecords.length === 0) {
        showToast('暂无扫描记录', 'warning');
        feedbackWarning();
        return;
      }

      showToast(`正在核对 ${selectedAccount.name} ERP库存…`, 'success');
      const reconciliation = await reconcileInventoryRecords(selectedAccount, allDraftRecords, {
        onProgress: (completed, total) => {
          if (isCurrent()) setReconciliationProgress(`核对库存 ${completed}/${total}`);
        },
      });
      if (!isCurrent()) return;
      // The number reservation inserts the document row, before the detail batch.
      operation.verifying = false;
      setReconciliationProgress('正在保存盘点…');
      logger.log('[库存盘点] ERP库存核对完成', {
        account: selectedAccount.key,
        queryCount: reconciliation.queryCount,
        batchCount: reconciliation.batchCount,
      });

      logger.log('[库存盘点] 开始保存盘点记录，共', allDraftRecords.length, '条');
      let checkNo = await generateCheckNo(currentWarehouse.id);
      const today = formatDate(new Date().toISOString());
      const createdAt = getISODateTime();
      logger.log('[库存盘点] 盘点单号:', checkNo);

      const recordsToSave: Parameters<typeof addInventoryCheckRecordsBatch>[0] = [];
      const exportRecords: InventoryExportRecord[] = [];
      for (const record of allDraftRecords) {
        const inventoryCode = record.inventoryCode || '';
        const erpQuantity = reconciliation.erpQuantityByInventoryCode.get(
          getInventoryCodeLookupKey(inventoryCode)
        );
        if (erpQuantity === undefined) {
          throw new Error(`${inventoryCode || record.model} 缺少ERP库存核对结果`);
        }

        const base = {
          id: record.id,
          check_no: checkNo,
          scanned_at: record.scanTime || null,
          warehouse_id: currentWarehouse.id,
          warehouse_name: currentWarehouse.name,
          inventory_code: inventoryCode,
          scan_model: record.model,
          batch: record.batch,
          quantity: record.quantity,
          check_type: 'whole' as const,
          actual_quantity: record.actualQuantity ?? record.quantity,
          check_date: today,
          notes: '',
          package: record.package,
          version: record.version,
          productionDate: record.productionDate,
          traceNo: record.traceNo,
          package_key: record.package_key,
          sourceNo: record.sourceNo,
          customFields: record.customFields,
          rule_id: record.ruleId,
          rule_name: record.ruleName,
          erp_account_key: selectedAccount.key,
          erp_account_name: selectedAccount.name,
          erp_quantity: erpQuantity,
        };
        recordsToSave.push(isInternalLabelInput(record.traceCode) ? { ...base, internalLabelQr: record.traceCode } : base);
        exportRecords.push({
          ...base,
          internalSpecification: record.internalSpecification,
          account_name: selectedAccount.name,
          created_at: createdAt,
        });
      }
      const exportMode: InventoryExportMode = 'complete';
      const savedCount = recordsToSave.length;

      const batchSaveResult = await addInventoryCheckRecordsBatch(recordsToSave);
      checkNo = batchSaveResult.checkNo || checkNo;
      if (batchSaveResult.reusedExisting) {
        exportRecords.forEach((record) => {
          record.check_no = checkNo;
        });
        logger.warn('[库存盘点] 检测到已保存草稿，沿用原盘点单继续清理和同步:', checkNo);
      }
      const draftsCleared = await clearCheckRecords(currentWarehouse, selectedAccount.key);
      const cleanupWarning = draftsCleared ? '' : '本地草稿未清理，请重新进入页面确认';
      if (!draftsCleared) {
        logger.error('[库存盘点] 盘点已保存，但本地草稿清理失败');
      }
      const emptyDraft: ScanRecord[] = [];
      if (isCurrent()) {
        replaceScanRecords(emptyDraft);
        expandedGroupsRef.current = new Set();
        setExpandedGroups(new Set());
        if (cleanupWarning) {
          draftReadyRef.current = false;
          setDraftReady(false);
          showToast(`盘点已保存，但${cleanupWarning}`, 'warning');
        }
      }
      // The rows and draft now have a definite result. The receipt belongs to this
      // document and can finish independently of the next scan or visit.
      finishSaveOperation(operation, session);
      let syncResult: Awaited<ReturnType<typeof syncInventorySnapshot>> = {
        success: false,
        skipped: false,
        message: '电脑同步失败，请稍后重试',
      };
      try {
        syncResult = await syncInventorySnapshot(
          exportRecords,
          exportMode,
          currentWarehouse,
          checkNo,
          batchSaveResult.ids,
        );
      } catch (syncError) {
        logger.warn('[库存盘点] 盘点已保存，但同步流程异常:', syncError);
        syncResult = {
          success: false,
          skipped: false,
          message: syncError instanceof Error ? syncError.message : String(syncError),
        };
      }
      const receipt = syncResult.success
        ? await recordAcceptedDocument({ type: 'inventory' as const, no: checkNo, warehouseId: currentWarehouse.id },
          batchSaveResult.ids, syncResult.fileName)
        : null;
      if (!syncResult.success) {
        try {
          await updateInventoryCheckDocumentSyncStatus(
            checkNo,
            currentWarehouse.id,
            syncResult.skipped ? 'pending' : 'failed',
            syncResult.fileName,
            syncResult.message,
            batchSaveResult.ids,
          );
        } catch (statusError) {
          logger.warn('[库存盘点] 盘点单同步状态更新失败:', statusError);
        }
      }

      logger.log('[库存盘点] 保存成功');
      if (!screenActiveRef.current || session !== inventorySessionRef.current ||
          selectedAccountRef.current.key !== selectedAccount.key || scanRecordsRef.current !== emptyDraft ||
          saveOperationRef.current || processingRef.current) return;
      const statusWarning = receipt && receipt !== 'saved' ? receiptWarning(receipt) : '';
      const syncFailed = !syncResult.success && !syncResult.skipped;
      let resultMessage = `盘点已保存，共 ${savedCount} 条`;
      if (statusWarning) {
        resultMessage = statusWarning;
      } else if (syncResult.success) {
        resultMessage = syncResult.fileName
          ? `盘点已保存并同步\n${syncResult.fileName}`
          : `盘点已保存并同步，共 ${savedCount} 条`;
      } else if (syncFailed) {
        resultMessage = `盘点已保存，稍后可在盘点记录重新同步\n${formatSyncErrorMessage(syncResult.message)}`;
      }
      showToast(cleanupWarning ? `${resultMessage}\n${cleanupWarning}` : resultMessage,
        cleanupWarning || statusWarning || syncFailed ? 'warning' : 'success');
      feedbackInventoryComplete();
    } catch (error) {
      if (!isCurrent()) return;
      logger.error('[库存盘点] 保存失败:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      showToast(`盘点未完成：${errorMessage}\n扫描暂存已保留`, 'error');
      feedbackError();
    } finally {
      finishSaveOperation(operation, session);
    }
  };

  // 完成后才查询ERP；重复扫描的存货编码会合并后分批核对。
  const handleSaveInventory = () => {
    if (saveInProgressRef.current || saving || switchingAccount) {
      return;
    }
    if (blockWhileScanPaused()) return;
    if (scanRecords.length === 0) {
      showToast('暂无扫描记录', 'warning');
      feedbackWarning();
      return;
    }
    if (!selectedAccountAvailable) {
      showToast(`${selectedAccount.name}账套暂未开放，无法完成盘点`, 'warning');
      feedbackWarning();
      return;
    }

    if (processingRef.current || scanQueueRef.current.length || submitTimerRef.current || quantityModalVisibleRef.current) {
      showToast('请等待扫码处理完成后再完成盘点', 'warning');
      return;
    }
    saveConfirmRef.current = true;
    scannerFocusBlockedRef.current = true;
    setSaveConfirmVisible(true);
  };
  const closeSaveConfirmation = () => {
    saveConfirmRef.current = false;
    setSaveConfirmVisible(false);
  };

  // 清空记录
  const handleClearRecords = () => {
    if (scanRecords.length === 0 || switchingAccount || saveInProgressRef.current || blockWhileScanPaused()) return;
    const session = inventorySessionRef.current;
    alert.showConfirm(
      '清空盘点记录',
      `将清空「${selectedAccount.name}」账套「${currentWarehouse.name}」仓库的 ${scanRecords.length} 条盘点暂存，确定继续吗？`,
      () => {
        if (!screenActiveRef.current || session !== inventorySessionRef.current ||
          saveInProgressRef.current || accountSwitchInProgressRef.current ||
          selectedAccountRef.current.key !== selectedAccount.key) return;
        if (scanRecordsRef.current !== scanRecords) {
          showToast('盘点暂存已变化，请重新核对后清空', 'warning');
          return;
        }
        if (blockWhileScanPaused()) return;
        if (processingRef.current || scanQueueRef.current.length > 0 || submitTimerRef.current) {
          showToast('正在处理扫码，请稍后清空', 'warning');
          return;
        }
        saveInProgressRef.current = true;
        setReconciliationProgress('正在清空盘点记录');
        setSaving(true);
        const operation = beginSaveOperation();
        void (async () => {
          try {
            const cleared = await clearCheckRecords(currentWarehouse, selectedAccount.key);
            if (!screenActiveRef.current || session !== inventorySessionRef.current) return;
            if (!cleared) {
              showToast('清空失败，请重试', 'error');
              void feedbackClearFailed();
              return;
            }
            replaceScanRecords([]);
            showToast('盘点记录已清空', 'success');
            void feedbackClear();
          } finally {
            finishSaveOperation(operation, session);
          }
        })();
      },
      true
    );
  };

  const totalDraftCount = scanRecords.length;
  const currentInventoryStep =
    scanRecords.length === 0
      ? 'scan'
      : quantityModalVisible
        ? 'adjust'
        : 'review';
  const currentInventoryPlaceholder =
    pausedScanCount > 0
      ? ruleConflictPaused ? `规则冲突，待处理 ${pausedScanCount} 条` : `待保存 ${pausedScanCount} 条，点右侧重试`
      : saving
      ? reconciliationProgress || '正在准备库存核对…'
      : !selectedAccountAvailable
      ? `${selectedAccount.name}账套暂未开放`
      : currentInventoryStep === 'scan'
      ? '持续扫描盘点二维码'
      : currentInventoryStep === 'adjust'
        ? '调整实际数量'
        : '继续扫码或完成盘点';

  // 普通标签按型号和版本汇总，内部标签按存货编码区分同名物料。
  const aggregatedRecords = useMemo<InventoryAggregatedRecord[]>(() => {
    const map = new Map<
      string,
      { records: ScanRecord[]; totalQuantity: number; actualTotalQuantity: number }
    >();

    scanRecords.forEach((record) => {
      const key = buildInventoryGroupKey(record);
      if (!map.has(key)) {
        map.set(key, { records: [], totalQuantity: 0, actualTotalQuantity: 0 });
      }
      const group = map.get(key)!;
      group.records.push(record);
      group.totalQuantity += record.quantity;
      group.actualTotalQuantity +=
        record.actualQuantity !== undefined ? record.actualQuantity : record.quantity;
    });

    return Array.from(map.entries())
      .map(([key, group]) => {
        const records = group.records.slice().sort((a, b) => b.id.localeCompare(a.id));
        const firstRecord = records[0];
        const internalSpecification = records.find(record => record.internalSpecification)?.internalSpecification;
        return {
          key,
          model: internalSpecification || firstRecord?.model || firstRecord?.inventoryCode || '',
          internalSpecification,
          version: firstRecord?.version || '',
          batch: firstRecord?.batch || '',
          sourceNo: firstRecord?.sourceNo || '',
          package: firstRecord?.package || '',
          records,
          totalQuantity: group.totalQuantity,
          actualTotalQuantity: group.actualTotalQuantity,
          count: group.records.length,
        };
      })
      .sort((a, b) => (b.records[0]?.id || '').localeCompare(a.records[0]?.id || ''));
  }, [scanRecords]);

  // 盘点以存货编码区分物料。旧草稿缺少编码时，使用当时保存的型号和版本。
  const modelCount = useMemo(() => {
    const inventoryCodes = new Set<string>();
    const legacyModels = new Set<string>();
    for (const record of scanRecords) {
      const code = getInventoryCodeLookupKey(record.inventoryCode || '');
      if (code) {
        inventoryCodes.add(code);
      } else {
        const model = record.internalSpecification || record.model;
        if (buildInboundModelKey(model)) {
          legacyModels.add(buildInboundModelVersionKey(model, record.version));
        }
      }
    }
    return inventoryCodes.size + legacyModels.size;
  }, [scanRecords]);
  const modelCountLabel = `${modelCount} 个型号`;

  const inventoryListState = useMemo(
    () => `${[...expandedGroups].join('|')}::${selectedAccount.key}`,
    [expandedGroups, selectedAccount.key]
  );
  const workflowSummaryItems = useMemo(
    () => [
      {
        key: 'drafts',
        label: '本次盘点',
        value: modelCountLabel,
        icon: 'layers' as const,
        color: totalDraftCount > 0 ? theme.success : theme.textMuted,
      },
      {
        key: 'warehouse',
        label: 'ERP仓库',
        value: currentWarehouse.name,
        icon: 'archive' as const,
        color: theme.primary,
      },
    ],
    [
      currentWarehouse.name,
      modelCountLabel,
      theme.primary,
      theme.success,
      theme.textMuted,
      totalDraftCount,
    ]
  );

  const renderInventoryRight = useCallback(
    (item: InventoryAggregatedRecord) => (
      <View style={styles.itemRight}>
        {item.actualTotalQuantity !== item.totalQuantity ? (
          <React.Fragment>
            <View style={styles.quantityRow}>
              <Text style={styles.itemQtyLabel}>标签:</Text>
              <Text style={styles.itemQty}>{item.totalQuantity.toLocaleString()}</Text>
            </View>
            <View style={styles.actualRow}>
              <Text style={styles.actualLabel}>实际:</Text>
              <Text style={styles.actualQty}>{item.actualTotalQuantity.toLocaleString()}</Text>
            </View>
          </React.Fragment>
        ) : (
          <Text style={styles.itemQty}>{item.actualTotalQuantity.toLocaleString()}</Text>
        )}
      </View>
    ),
    [
      styles.actualLabel,
      styles.actualQty,
      styles.actualRow,
      styles.itemQty,
      styles.itemQtyLabel,
      styles.itemRight,
      styles.quantityRow,
    ]
  );

  const renderInventoryDetail = useCallback(
    (record: ScanRecord) => {
      const actualQuantity =
        record.actualQuantity !== undefined && record.actualQuantity !== null
          ? record.actualQuantity
          : record.quantity;
      const isAdjusted =
        record.actualQuantity !== undefined &&
        record.actualQuantity !== null &&
        record.actualQuantity !== record.quantity;

      return (
        <TouchableOpacity
          key={record.id}
          style={styles.detailItem}
          activeOpacity={0.86}
          onPress={() => openQuantityModal(record)}
          onLongPress={() => handleDeleteRecord(record)}
          delayLongPress={500}
        >
          {record.internalSpecification ? (
            <Text style={styles.detailText}>规格型号: {record.internalSpecification}</Text>
          ) : null}
          <Text style={styles.detailText}>
            批次: {record.batch || '-'} | 生产日期: {record.productionDate || '-'} | 标签:{' '}
            {record.quantity}
          </Text>
          <View style={styles.detailActualRow}>
            <Text style={styles.detailText}>
              实际: {actualQuantity}
              {isAdjusted ? ' (已调整)' : ''}
            </Text>
            <Feather name="edit-3" size={12} color={theme.accent} />
          </View>
        </TouchableOpacity>
      );
    },
    [
      handleDeleteRecord,
      openQuantityModal,
      styles.detailActualRow,
      styles.detailItem,
      styles.detailText,
      theme.accent,
    ]
  );

  const renderAggregatedRecord = useCallback(
    ({ item }: { item: InventoryAggregatedRecord }) => {
      const key = item.key;
      const isExpanded = expandedGroupsRef.current.has(key);

      return (
        <AggregatedRecordItem
          groupKey={key}
          model={item.model}
          titleNumberOfLines={item.internalSpecification ? 2 : undefined}
          version={item.version}
          totalQuantity={item.totalQuantity}
          records={item.records}
          isExpanded={isExpanded}
          onToggle={toggleExpand}
          recordSignatureFields={INVENTORY_RECORD_SIGNATURE_FIELDS}
          compareValues={[item.actualTotalQuantity, item.count, selectedAccount.key]}
          containerStyle={styles.itemContainer}
          rowStyle={styles.itemRow}
          contentStyle={styles.itemLeft}
          titleStyle={styles.itemModel}
          subtitleStyle={styles.itemBatch}
          detailsContainerStyle={styles.detailsContainer}
          chevronColor={theme.textPrimary}
          renderRight={() => renderInventoryRight(item)}
          renderDetail={renderInventoryDetail}
        />
      );
    },
    [
      renderInventoryDetail,
      renderInventoryRight,
      selectedAccount.key,
      styles,
      theme.textPrimary,
      toggleExpand,
    ]
  );

  const aggregatedRecordKeyExtractor = useCallback(
    (item: InventoryAggregatedRecord) => item.key,
    []
  );

  const recordListEmpty = useMemo(() => (
    <AppEmptyState
      icon="package"
      title="暂无扫描记录"
      description="盘点扫码后的记录会在这里显示"
      compact
      style={styles.empty}
    />
  ), [styles.empty]);

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']}
    >
      <View style={styles.container}>
        <View style={styles.topPanel}>
          <UiPageHeader
            title="库存盘点"
            onBack={requestBack}
            rightIcon="crosshair"
            rightLabel="聚焦扫码输入框"
            onRightPress={() => focusScannerInput(0)}
          />

          <UiWorkflowSummary items={workflowSummaryItems} />
        </View>

        <View style={styles.accountPanel}>
          {ERP_ACCOUNTS.map((account) => {
            const active = selectedAccount.key === account.key;
            const available = isErpAccountAvailable(account);
            const disabled = !draftReady || saving || switchingAccount;

            return (
              <TouchableOpacity
                key={account.key}
                style={[styles.accountButton, active && styles.accountButtonActive]}
                activeOpacity={0.86}
                accessibilityRole="button"
                accessibilityState={{ selected: active, disabled }}
                disabled={disabled}
                onPress={() => {
                  void handleAccountChange(account);
                }}
              >
                <Text
                  style={[styles.accountButtonText, active && styles.accountButtonTextActive]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {account.name}{available ? '' : '（未开放）'}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* 扫码输入 */}
        <WarehouseScanInput
          inputRef={inputRef}
          rejectionScope={`${selectedAccount.key}:${currentWarehouse.id}`}
          active={inputValue.length > 0}
          statusLabel={
            pausedScanCount > 0
              ? currentInventoryPlaceholder
              : saving
              ? reconciliationProgress || '正在核对ERP库存'
              : !selectedAccountAvailable
              ? '当前账套暂未开放'
              : currentInventoryStep === 'scan'
              ? '盘点扫码录入'
              : currentInventoryStep === 'adjust'
                ? '调整实际数量'
                : '继续扫码或确认盘点'
          }
          value={inputValue}
          editable={draftReady && selectedAccountAvailable && !saving && !saveConfirmVisible}
          onChangeText={handleInputChange}
          onSubmitEditing={handleSubmitEditing}
          placeholder={currentInventoryPlaceholder}
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          autoFocus={!quantityModalVisible && !saveConfirmVisible && !alert.visible}
          showSoftInputOnFocus={false}
          actionIcon={pausedScanCount > 0 ? 'rotate-cw' : undefined}
          actionLabel={ruleConflictPaused ? '继续处理待盘扫码' : pausedScanCount > 0 ? '重试保存扫码' : '提交盘点扫码内容'}
          actionDisabled={!draftReady || !selectedAccountAvailable || saving || (pausedScanCount > 0 && scanBusy)}
          actionLoading={saving || (pausedScanCount > 0 && scanBusy)}
          onActionPress={() => {
            if (accountSwitchInProgressRef.current || selectedAccountRef.current.key !== selectedAccount.key) return;
            const conflict = conflictScanRef.current;
            if (conflict && draftReadyRef.current && !processingRef.current && !saveInProgressRef.current && !saveConfirmRef.current) {
              activeRulesRef.current = null;
              void processScan(conflict);
              return;
            }
            const pendingDraft = pendingScanDraftRef.current;
            if (pendingDraft) {
              void processScan(pendingDraft);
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
        <View style={styles.listSection}>
          <View style={styles.listHeader}>
            <Text style={styles.listTitle}>扫描记录</Text>
            <Text style={styles.listCount}>{modelCountLabel}</Text>
          </View>
          <FlatList
            style={styles.list}
            contentContainerStyle={
              aggregatedRecords.length === 0 ? styles.listEmptyContent : styles.listContent
            }
            data={aggregatedRecords}
            renderItem={renderAggregatedRecord}
            keyExtractor={aggregatedRecordKeyExtractor}
            extraData={inventoryListState}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={12}
            maxToRenderPerBatch={16}
            windowSize={7}
            removeClippedSubviews={Platform.OS === 'android'}
            ListEmptyComponent={recordListEmpty}
          />

          {/* 操作按钮 */}
          {totalDraftCount > 0 && (
            <UiSafeBottomBar style={styles.actionBar}>
              <View style={styles.clearBtn}>
                <UiToolbarButton
                  label="清空盘点"
                  icon="trash-2"
                  variant="secondary"
                  disabled={saving || switchingAccount || scanRecords.length === 0}
                  onPress={handleClearRecords}
                  style={styles.actionButton}
                />
              </View>
              <View style={styles.submitBtn}>
                <UiToolbarButton
                  label="完成盘点"
                  icon="check-circle"
                  variant="primary"
                  loading={saving}
                  onPress={handleSaveInventory}
                  disabled={saving || switchingAccount}
                  style={styles.actionButton}
                />
              </View>
            </UiSafeBottomBar>
          )}
        </View>

        {/* 实盘数量修改弹窗 */}
        <Modal
          visible={quantityModalVisible}
          transparent
          animationType="fade"
          initialFocusRef={quantityInputRef}
          onRequestClose={handleCancelQuantity}
        >
          <AppModalViewport style={[quantityModalStyles.modalOverlay, quantityModalStyles.editOverlay]}>
            <AppModalCard
              title="修改实盘数量"
              subtitle={editingRecord ? `用于修正 ${editingRecord.model} 的实际数量` : undefined}
              onClose={handleCancelQuantity}
              size="auto"
              footer={
                <AppModalActions
                  secondaryLabel="取消"
                  onSecondaryPress={handleCancelQuantity}
                  primaryLabel="保存"
                  onPrimaryPress={handleConfirmQuantity}
                  primaryDisabled={saving}
                  secondaryDisabled={saving}
                  containerStyle={quantityModalStyles.quantityActions}
                />
              }
            >
              {editingRecord && (
                <AppFormField label="实际数量" style={quantityModalStyles.quantityField}>
                  <IntegerInput
                    ref={quantityInputRef}
                    style={quantityModalStyles.quantityInput}
                    accessibilityLabel="实际数量"
                    value={quantityInput}
                    editable={!saving}
                    onChangeText={(value) => { setQuantityInput(value); setQuantityError(''); }}
                    onSubmitEditing={() => void handleConfirmQuantity()}
                    placeholder="实际数量"
                    returnKeyType="done"
                  />
                  {quantityError ? (
                    <Text accessibilityRole="alert" style={quantityModalStyles.quantityError}>{quantityError}</Text>
                  ) : null}
                </AppFormField>
              )}
            </AppModalCard>
          </AppModalViewport>
        </Modal>

        {<Modal visible={Boolean(saveConfirmVisible) && (true)} transparent animationType="fade" onRequestClose={closeSaveConfirmation}>{saveConfirmVisible ? <>
          <AppModalViewport style={[quantityModalStyles.modalOverlay, quantityModalStyles.editOverlay]}>
            <AppModalCard title="完成盘点" subtitle={`${selectedAccount.name} · ${currentWarehouse.name}`} size="auto"
              onClose={closeSaveConfirmation}
              footer={<AppModalActions containerStyle={quantityModalStyles.quantityActions} secondaryLabel="取消" onSecondaryPress={closeSaveConfirmation}
                primaryLabel="确认完成" onPrimaryPress={() => {
                  if (!saveConfirmRef.current) return;
                  closeSaveConfirmation();
                  void performSaveInventory();
                }} />}>
                <Text style={[Typography.dialogNote, { color: theme.textPrimary }]}>
                  核对 ERP 库存后保存本次盘点明细和差异。
                </Text>
                <Text style={[Typography.dialogNote, { color: theme.textMuted, marginTop: Spacing.sm }]}>
                  仅保存本次扫描的盘点记录；未扫描物料不受影响。
                </Text>
            </AppModalCard>
          </AppModalViewport>
        </> : null}</Modal>}
        {alert.AlertComponent}
        <ToastContainer />
      </View>
    </Screen>
  );
}
