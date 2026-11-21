import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionPresence } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActivityIndicator, FlatList, RefreshControl, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather, FontAwesome6 } from '@expo/vector-icons';
import { AnimatedCard } from '@/components/AnimatedCard';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppPillToast, AppPillToastType } from '@/components/AppPillToast';
import { Screen } from '@/components/Screen';
import { DocumentMetadata } from '@/components/DocumentMetadata';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { useDocumentTarget } from '@/hooks/useDocumentTarget';
import { feedbackDeleted } from '@/utils/feedback';
import {
  deleteInventoryCheckDocument,
  deleteInventoryCheckRecord,
  DocumentSyncStatus,
  getInventoryCheckDocumentSummaries,
  getInventoryCheckRecordsByNo,
  getInternalLabelSpecifications,
  InventoryCheckDocumentSummary,
  InventoryCheckRecord,
  updateInventoryCheckDocumentSyncStatus,
} from '@/utils/database';
import {
  ERP_ACCOUNTS,
  type ErpAccountConfig,
  type ErpAccountKey,
} from '@/utils/erpAccounts';
import { formatSyncErrorMessage, syncExcelToComputer } from '@/utils/excel';
import {
  buildInventoryExportFileNameFromNo,
  buildInventorySheets,
  type InventoryExportRecord,
} from '@/utils/inventoryExport';
import { STORAGE_KEYS, type SyncConfig } from '@/constants/config';
import { safeJsonParseNullable } from '@/utils/json';
import { isInternalLabelPackageKey } from '@/utils/internalLabelCode';
import { createStyles } from './styles';

type DetailMap = Record<string, InventoryCheckRecord[]>;
type NoticeType = AppPillToastType;
type InventoryDetailGroup = {
  key: string;
  inventoryCode: string;
  model: string;
  version: string;
  records: InventoryCheckRecord[];
  totalQuantity: number;
};

const getDocumentKey = (
  item: Pick<InventoryCheckDocumentSummary, 'warehouse_id' | 'check_no'>
) => `${item.warehouse_id}::${item.check_no}`;

const formatQuantity = (value?: number | string | null) => Number(value || 0).toLocaleString('zh-CN');

const formatVersion = (value?: string | null) => {
  const normalized = value?.trim();
  return normalized ? ` / ${normalized}` : '';
};

const getEffectiveQuantity = (record: InventoryCheckRecord) => {
  return Number(record.actual_quantity ?? record.quantity ?? 0);
};

const getDocumentAccountLabel = (item: InventoryCheckDocumentSummary) =>
  item.erp_account_name?.trim() || '未记录账套';

const isSyncConfig = (value: unknown): value is SyncConfig => {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as SyncConfig).ip === 'string' &&
    typeof (value as SyncConfig).port === 'string'
  );
};

const getStoredSyncConfig = async (): Promise<SyncConfig | null> => {
  const saved = await AsyncStorage.getItem(STORAGE_KEYS.SYNC_CONFIG);
  if (!saved) return null;
  return safeJsonParseNullable<SyncConfig>(saved, 'inventoryRecords.syncConfig', isSyncConfig);
};

export default function InventoryRecordsScreen() {
  const { theme, isDark } = useTheme();
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const alert = useCustomAlert();
  const styles = useResponsiveStyles(theme, createStyles);

  const [selectedAccountKey, setSelectedAccountKey] = useState<ErpAccountKey | null>(null);
  const selectedAccountRef = useRef(selectedAccountKey);
  const pageActiveRef = useRef(false);
  const pageSessionRef = useRef(0);
  const documentRequestRef = useRef(0);
  const [documents, setDocuments] = useState<InventoryCheckDocumentSummary[]>([]);
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const [detailsByKey, setDetailsByKey] = useState<DetailMap>({});
  const [expandedKeys, setExpandedKeysState] = useState<Set<string>>(new Set());
  const expandedKeysRef = useRef(new Set<string>());
  const detailRequestsRef = useRef(new Map<string, number>());
  const setExpandedKeys = useCallback((update: Set<string> | ((previous: Set<string>) => Set<string>)) => {
    const next = typeof update === 'function' ? update(expandedKeysRef.current) : update;
    expandedKeysRef.current = next;
    setExpandedKeysState(next);
  }, []);
  const [expandedDetailGroupKeys, setExpandedDetailGroupKeys] = useState<Set<string>>(new Set());
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set());
  const [showAccountPicker, setShowAccountPicker] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncingKeys, setSyncingKeys] = useState<Set<string>>(new Set());
  const syncingKeysRef = useRef(new Set<string>());
  const [notice, setNotice] = useState<{ text: string; type: NoticeType } | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useHardwareBack(useCallback(() => {
    if (!showAccountPicker) return false;
    setShowAccountPicker(false);
    return true;
  }, [showAccountPicker]));

  const showNotice = useCallback((text: string, type: NoticeType = 'success') => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current);
    }

    setNotice({ text, type });
    noticeTimerRef.current = setTimeout(() => {
      setNotice(null);
      noticeTimerRef.current = null;
    }, type === 'error' ? 2800 : type === 'warning' ? 2400 : 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const selectedAccountName = useMemo(() => {
    if (!selectedAccountKey) return '全部账套';
    return ERP_ACCOUNTS.find((item) => item.key === selectedAccountKey)?.name || '当前账套';
  }, [selectedAccountKey]);

  const totalInfo = useMemo(() => {
    const documentCount = documents.length;
    return { documentCount };
  }, [documents]);

  const capturePageOwner = useCallback((accountKey: ErpAccountKey | null) => {
    const sessionId = pageSessionRef.current;
    return () => pageActiveRef.current && pageSessionRef.current === sessionId &&
      selectedAccountRef.current === accountKey;
  }, []);

  const loadDocuments = useCallback(async (accountKey: ErpAccountKey | null, asRefresh = false, silent = false) => {
    const ownsPage = capturePageOwner(accountKey);
    if (!ownsPage()) return null;
    const requestId = ++documentRequestRef.current;
    const isCurrent = () => ownsPage() && documentRequestRef.current === requestId;
    setDocumentsLoaded(false);
    if (!silent) {
      setRefreshing(asRefresh);
      setLoading(!asRefresh);
    }

    try {
      const rows = await getInventoryCheckDocumentSummaries(undefined, accountKey || undefined);
      if (!isCurrent()) return null;
      setDocuments(rows);
      setDocumentsLoaded(true);
      return { rows, isCurrent };
    } catch {
      if (isCurrent()) showNotice('盘点记录加载失败', 'error');
      return null;
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [capturePageOwner, showNotice]);

  useFocusEffect(
    useCallback(() => {
      pageActiveRef.current = true;
      const sessionId = ++pageSessionRef.current;
      // A request from the previous visit cannot finish this visit's expansion.
      setExpandedKeys(previous => new Set([...previous].filter(key => !detailRequestsRef.current.has(key))));
      detailRequestsRef.current.clear();
      setLoadingKeys(new Set());
      setSyncingKeys(new Set(syncingKeysRef.current));
      void loadDocuments(selectedAccountKey);

      return () => {
        if (pageSessionRef.current !== sessionId) return;
        pageActiveRef.current = false;
        pageSessionRef.current += 1;
        documentRequestRef.current += 1;
      };
    }, [loadDocuments, selectedAccountKey, setExpandedKeys])
  );

  const handleRefresh = useCallback(async () => {
    await loadDocuments(selectedAccountKey, true);
  }, [loadDocuments, selectedAccountKey]);

  const toggleDocument = useCallback(async (item: InventoryCheckDocumentSummary) => {
    const ownsPage = capturePageOwner(selectedAccountRef.current);
    const key = getDocumentKey(item);
    const isExpanded = expandedKeysRef.current.has(key);

    if (isExpanded) {
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      return;
    }

    setExpandedKeys((prev) => new Set(prev).add(key));

    if (detailsByKey[key]) {
      return;
    }

    const session = pageSessionRef.current;
    if (detailRequestsRef.current.get(key) === session) return;
    detailRequestsRef.current.set(key, session);
    setLoadingKeys((prev) => new Set(prev).add(key));
    try {
      const records = await getInventoryCheckRecordsByNo(item.check_no, item.warehouse_id);
      if (!ownsPage()) return;
      setDetailsByKey((prev) => ({ ...prev, [key]: records }));
    } catch {
      if (ownsPage() && expandedKeysRef.current.has(key)) {
        setExpandedKeys(previous => { const next = new Set(previous); next.delete(key); return next; });
        showNotice('明细加载失败，请点击单据重试', 'error');
      }
    } finally {
      if (ownsPage() && detailRequestsRef.current.get(key) === session) detailRequestsRef.current.delete(key);
      if (ownsPage()) setLoadingKeys((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, [capturePageOwner, detailsByKey, setExpandedKeys, showNotice]);

  const { clearTarget, visibleDocuments } = useDocumentTarget({
    documents, ready: documentsLoaded, getKey: getDocumentKey,
    isActive: () => pageActiveRef.current,
    openDocument: item => {
      if (!expandedKeysRef.current.has(getDocumentKey(item))) void toggleDocument(item);
    },
    onMissing: () => showNotice('该盘点单已删除或不存在，已显示现有记录', 'warning'),
  });

  const handleAccountSelect = useCallback((accountKey: ErpAccountKey | null) => {
    clearTarget();
    if (selectedAccountRef.current !== accountKey) {
      selectedAccountRef.current = accountKey;
      pageSessionRef.current += 1;
      documentRequestRef.current += 1;
    }
    setSelectedAccountKey(accountKey);
    setShowAccountPicker(false);
    setExpandedKeys(new Set());
    setExpandedDetailGroupKeys(new Set());
    setDetailsByKey({});
  }, [clearTarget, setExpandedKeys]);

  const reloadAfterDelete = useCallback(async (
    documentKey?: string,
    document?: InventoryCheckDocumentSummary
  ) => {
    const result = await loadDocuments(selectedAccountKey, false, true);
    if (!result) return false;
    const { rows: nextDocuments, isCurrent } = result;

    if (!documentKey || !document) {
      return true;
    }

    const stillExists = nextDocuments.some((item) => getDocumentKey(item) === documentKey);
    if (!stillExists) {
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        next.delete(documentKey);
        return next;
      });
      setExpandedDetailGroupKeys((prev) => {
        const next = new Set(prev);
        Array.from(next).forEach((key) => {
          if (key.startsWith(`${documentKey}::`)) {
            next.delete(key);
          }
        });
        return next;
      });
      setDetailsByKey((prev) => {
        const next = { ...prev };
        delete next[documentKey];
        return next;
      });
      return true;
    }

    const records = await getInventoryCheckRecordsByNo(document.check_no, document.warehouse_id);
    if (!isCurrent()) return false;
    setDetailsByKey((prev) => ({ ...prev, [documentKey]: records }));
    return true;
  }, [loadDocuments, selectedAccountKey, setExpandedKeys]);

  const handleDeleteDocument = useCallback((item: InventoryCheckDocumentSummary) => {
    const key = getDocumentKey(item);
    const ownsPage = capturePageOwner(selectedAccountKey);
    alert.showConfirm(
      '删除盘点单',
      `将删除 ${item.check_no} 的 ${item.record_count} 条明细。`,
      () => {
        void (async () => {
          try {
            await deleteInventoryCheckDocument(item.check_no, item.warehouse_id);
            if (!ownsPage() || !await reloadAfterDelete(key, item) || !ownsPage()) return;
            showNotice('盘点单已删除', 'success');
            void feedbackDeleted();
          } catch {
            if (ownsPage()) showNotice('删除失败', 'error');
          }
        })();
      },
      true
    );
  }, [alert, capturePageOwner, reloadAfterDelete, selectedAccountKey, showNotice]);

  const handleDeleteRecord = useCallback((
    record: InventoryCheckRecord,
    document: InventoryCheckDocumentSummary
  ) => {
    const key = getDocumentKey(document);
    const ownsPage = capturePageOwner(selectedAccountKey);
    alert.showConfirm(
      '删除盘点明细',
      `将删除 ${record.scan_model}${formatVersion(record.version)}，实盘 ${formatQuantity(getEffectiveQuantity(record))}。`,
      () => {
        void (async () => {
          try {
            await deleteInventoryCheckRecord(record.id);
            try {
              await updateInventoryCheckDocumentSyncStatus(
                document.check_no,
                document.warehouse_id,
                'pending'
              );
            } catch {
              // 明细已删除时，同步状态刷新失败不应反向提示删除失败。
            }
            if (!ownsPage() || !await reloadAfterDelete(key, document) || !ownsPage()) return;
            showNotice('明细已删除', 'success');
            void feedbackDeleted();
          } catch {
            if (ownsPage()) showNotice('删除失败', 'error');
          }
        })();
      },
      true
    );
  }, [alert, capturePageOwner, reloadAfterDelete, selectedAccountKey, showNotice]);

  const refreshDocumentSummaries = useCallback(async () => {
    return loadDocuments(selectedAccountKey, false, true);
  }, [loadDocuments, selectedAccountKey]);

  const getSyncStatusMeta = useCallback((status: DocumentSyncStatus) => {
    if (status === 'success') {
      return { label: '已同步', icon: 'check-circle' as const, color: theme.success };
    }

    if (status === 'failed') {
      return { label: '同步失败', icon: 'alert-circle' as const, color: theme.error };
    }

    return { label: '待同步', icon: 'clock' as const, color: theme.warning };
  }, [theme.error, theme.success, theme.warning]);

  const handleResyncDocument = useCallback((item: InventoryCheckDocumentSummary) => {
    const key = getDocumentKey(item);
    const ownsPage = capturePageOwner(selectedAccountKey);
    if (!ownsPage() || syncingKeysRef.current.has(key)) return;
    // Lock before the first await so rapid taps cannot submit the same document twice.
    syncingKeysRef.current.add(key);

    void (async () => {
      setSyncingKeys((prev) => new Set(prev).add(key));

      try {
        const syncConfig = await getStoredSyncConfig();
        if (!ownsPage()) return;
        if (!syncConfig?.ip) {
          showNotice('请先在设置中配置电脑同步', 'warning');
          return;
        }

        const records = await getInventoryCheckRecordsByNo(item.check_no, item.warehouse_id);
        if (!ownsPage()) return;
        if (records.length === 0) {
          showNotice('该盘点单没有可同步明细', 'warning');
          return;
        }
        const packageKeys = records.map((record) => record.package_key).filter(isInternalLabelPackageKey);
        const specifications = packageKeys.length ? await getInternalLabelSpecifications(packageKeys) : undefined;
        if (!ownsPage()) return;

        const fileName = buildInventoryExportFileNameFromNo(
          item.warehouse_name,
          'complete',
          item.check_no
        );
        const exportRecords: InventoryExportRecord[] = records.map((record) => ({
          ...record,
          internalSpecification: record.package_key ? specifications?.get(record.package_key) : undefined,
          account_name: record.erp_account_name || item.erp_account_name || '',
        }));
        const result = await syncExcelToComputer(
          buildInventorySheets(exportRecords),
          '/inventory',
          syncConfig,
          undefined,
          undefined,
          undefined,
          fileName,
          { warehouse: { id: item.warehouse_id, name: item.warehouse_name } },
        );

        try {
          await updateInventoryCheckDocumentSyncStatus(
            item.check_no,
            item.warehouse_id,
            result.success ? 'success' : 'failed',
            result.fileName || fileName,
            result.message
          );
        } catch {
          // 同步结果已经产生，状态写入失败只影响列表标识，不影响文件同步结果。
        }

        if (!ownsPage()) return;
        if (result.success) {
          showNotice('盘点单已重新同步', 'success');
        } else {
          showNotice(`同步失败：${formatSyncErrorMessage(result.message)}`, 'warning');
        }

        const refreshed = await refreshDocumentSummaries();
        if (!ownsPage() || !refreshed?.isCurrent()) return;
        setDetailsByKey((prev) => ({ ...prev, [key]: records }));
      } catch (error) {
        try {
          await updateInventoryCheckDocumentSyncStatus(
            item.check_no,
            item.warehouse_id,
            'failed',
            undefined,
            error instanceof Error ? error.message : String(error)
          );
        } catch {
          // A status-write failure must not swallow the sync error or prevent a retry.
        }
        if (ownsPage()) {
          showNotice('重新同步失败，请检查同步助手', 'error');
          await refreshDocumentSummaries();
        }
      } finally {
        syncingKeysRef.current.delete(key);
        if (pageActiveRef.current) setSyncingKeys(new Set(syncingKeysRef.current));
      }
    })();
  }, [capturePageOwner, refreshDocumentSummaries, selectedAccountKey, showNotice]);

  const getDetailGroups = useCallback((records: InventoryCheckRecord[]): InventoryDetailGroup[] => {
    const groupMap = new Map<string, InventoryDetailGroup>();

    records.forEach((record) => {
      const inventoryCode = record.inventory_code?.trim() || '';
      const model = record.scan_model?.trim() || '-';
      const version = record.version?.trim() || '';
      const key = JSON.stringify([inventoryCode, model, version]);
      if (!groupMap.has(key)) {
        groupMap.set(key, {
          key,
          inventoryCode,
          model,
          version,
          records: [],
          totalQuantity: 0,
        });
      }

      const group = groupMap.get(key)!;
      group.records.push(record);
      group.totalQuantity += getEffectiveQuantity(record);
    });

    return Array.from(groupMap.values()).sort((a, b) => {
      const aLatest = a.records[0]?.created_at || a.records[0]?.id || '';
      const bLatest = b.records[0]?.created_at || b.records[0]?.id || '';
      return bLatest.localeCompare(aLatest);
    });
  }, []);

  // Expanding/collapsing must not regroup every cached document's scan rows.
  const detailGroupsByKey = useMemo(() => Object.fromEntries(
    Object.entries(detailsByKey).map(([key, records]) => [key, getDetailGroups(records)])
  ), [detailsByKey, getDetailGroups]);

  const toggleDetailGroup = useCallback((key: string) => {
    setExpandedDetailGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }, []);

  const renderAccountPickerItem = useCallback(({ item }: { item: ErpAccountConfig | null }) => {
    const account = item;
    const isAll = account === null;
    const key = account?.key || null;
    const active = selectedAccountKey === key;
    return (
      <TouchableOpacity
        key={account?.key || 'all'}
        style={[styles.pickerItem, active && styles.pickerItemActive]}
        activeOpacity={0.86}
        onPress={() => handleAccountSelect(key)}
      >
        <View style={styles.pickerItemLeft}>
          <FontAwesome6
            name={isAll ? 'layer-group' : 'building'}
            size={14}
            color={active ? theme.primary : theme.textSecondary}
          />
          <Text style={[styles.pickerItemText, active && styles.pickerItemTextActive]}>
            {isAll ? '全部账套' : account.name}
          </Text>
        </View>
        {active ? <FontAwesome6 name="check" size={14} color={theme.primary} /> : null}
      </TouchableOpacity>
    );
  }, [handleAccountSelect, selectedAccountKey, styles, theme.primary, theme.textSecondary]);

  const renderDetail = useCallback((
    record: InventoryCheckRecord,
    document: InventoryCheckDocumentSummary
  ) => (
      <TouchableOpacity
        key={record.id}
        style={styles.detailRow}
        feedback="none"
        activeOpacity={0.86}
        onLongPress={() => handleDeleteRecord(record, document)}
      >
        <View style={styles.detailContent}>
          <Text style={styles.detailTitle}>
            批次：{record.batch || '-'}
          </Text>
          <Text style={styles.detailMeta}>
            生产日期：{record.productionDate || '-'}
          </Text>
          <Text style={styles.detailMeta}>
            追溯码：{record.traceNo?.trim() || '-'}
          </Text>
        </View>
        <View style={styles.detailQtyBox}>
          <View style={styles.detailQuantityRow}>
            <Text style={styles.detailQty}>实盘 {formatQuantity(getEffectiveQuantity(record))}</Text>
            <Text style={styles.detailQtyUnit}>/ PCS</Text>
          </View>
        </View>
      </TouchableOpacity>
  ), [handleDeleteRecord, styles]);

  const renderDetailGroup = useCallback((
    group: InventoryDetailGroup,
    document: InventoryCheckDocumentSummary,
    documentKey: string
  ) => {
    const groupKey = `${documentKey}::${group.key}`;
    const isExpanded = expandedDetailGroupKeys.has(groupKey);

    return (
      <View key={groupKey} style={styles.detailGroupCard}>
        <TouchableOpacity
          style={styles.detailGroupRow}
          feedback="none"
          activeOpacity={0.86}
          onPress={() => toggleDetailGroup(groupKey)}
        >
          <View style={styles.detailGroupContent}>
            <Text style={styles.detailGroupTitle}>
              存货编码：{group.inventoryCode || '-'}
            </Text>
            <Text style={[styles.detailGroupTitle, styles.detailGroupModelSpacing]}>
              型号：{group.model}
            </Text>
            <Text style={styles.detailGroupMeta}>
              版本号：{group.version || '-'}
            </Text>
            <Text style={styles.detailGroupCount}>{group.records.length} 条明细</Text>
          </View>
          <View style={styles.detailGroupRight}>
            <View style={styles.detailGroupQuantityRow}>
              <Text style={styles.detailGroupQty}>{formatQuantity(group.totalQuantity)}</Text>
              <Text style={styles.detailQtyUnit}>实盘</Text>
            </View>
          </View>
          <Feather name={isExpanded ? "chevron-up" : "chevron-down"} size={18} color={theme.textSecondary} />
        </TouchableOpacity>

        {<View>{isExpanded ? (
          <View style={styles.detailGroupDetails}>
            {group.records.map(record => renderDetail(record, document))}
          </View>
        ) : null}</View>}
      </View>
    );
  }, [
    expandedDetailGroupKeys,
    renderDetail,
    styles,
    theme.textSecondary,
    toggleDetailGroup,
  ]);

  const renderDocument = useCallback(({ item }: { item: InventoryCheckDocumentSummary }) => {
    const key = getDocumentKey(item);
    const isExpanded = expandedKeys.has(key);
    const detailLoading = loadingKeys.has(key);
    const detailGroups = detailGroupsByKey[key] || [];
    const syncMeta = getSyncStatusMeta(item.sync_status);
    const syncing = syncingKeys.has(key);
    const syncActionLabel =
      syncing
        ? '同步中'
        : item.sync_status === 'success' || item.sync_status === 'failed'
          ? '重新同步'
          : '同步到电脑';

    return (
      <AnimatedCard disablePressAnimation onPress={() => toggleDocument(item)} onLongPress={() => handleDeleteDocument(item)}>
        <View style={styles.documentCard}>
          <View style={styles.documentHeader}>
            <View style={styles.documentIcon}>
              <Feather name="check-square" size={18} color={theme.primary} />
            </View>
            <View style={styles.documentTitleBlock}>
              <View style={styles.documentTitleRow}>
                <Text style={styles.documentNo} numberOfLines={1}>{item.check_no}</Text>
                <TouchableOpacity
                  feedback="none"
                  style={[
                    styles.syncInlineButton,
                    {
                      backgroundColor: `${syncMeta.color}14`,
                      borderColor: `${syncMeta.color}33`,
                    },
                    syncing && styles.syncInlineButtonDisabled,
                  ]}
                  activeOpacity={0.86}
                  disabled={syncing}
                  accessibilityRole="button"
                  accessibilityLabel={`${syncMeta.label}，${syncActionLabel}`}
                  onPress={(event) => {
                    event.stopPropagation();
                    handleResyncDocument(item);
                  }}
                >
                  {syncing ? (
                    <ActivityIndicator size="small" color={syncMeta.color} />
                  ) : (
                    <Feather name={syncMeta.icon} size={12} color={syncMeta.color} />
                  )}
                  <Text style={[styles.syncInlineText, { color: syncMeta.color }]}>
                    {syncActionLabel}
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
            {detailLoading ? <ActivityIndicator size="small" color={theme.primary} /> : <Feather name={isExpanded ? "chevron-up" : "chevron-down"} size={20} color={theme.textSecondary} />}
          </View>

          <DocumentMetadata syncLabel={syncMeta.label} syncColor={syncMeta.color}
            date={item.check_date} account={getDocumentAccountLabel(item)} />
          <View style={styles.statsRow}>
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{item.model_count}</Text>
              <Text style={styles.statLabel}>型号</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{item.record_count}</Text>
              <Text style={styles.statLabel}>明细</Text>
            </View>
            <View style={styles.statDivider} />
            <View style={styles.statItem}>
              <Text style={styles.statValue}>{formatQuantity(item.total_quantity)}</Text>
              <Text style={styles.statLabel}>实盘</Text>
            </View>
          </View>

          {<View>{isExpanded && !detailLoading ? (
            <View testID="document-expanded-details" style={styles.detailWrap}>
              <View style={styles.detailHintRow}>
                <Text style={styles.detailHint}>点型号展开明细，长按明细可删除</Text>
              </View>
              {detailGroups.map((group) => renderDetailGroup(group, item, key))}
            </View>
          ) : null}</View>}
        </View>
      </AnimatedCard>
    );
  }, [
    detailGroupsByKey,
    expandedKeys,
    handleDeleteDocument,
    handleResyncDocument,
    getSyncStatusMeta,
    loadingKeys,
    renderDetailGroup,
    styles,
    theme.primary,
    theme.textSecondary,
    toggleDocument,
    syncingKeys,
  ]);

  const keyExtractor = useCallback(
    (item: InventoryCheckDocumentSummary) => getDocumentKey(item),
    []
  );

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={styles.container}>
        <View style={[styles.header, { paddingTop: insets.top + 10 }]}>
          <TouchableOpacity
            style={styles.backButton}
            activeOpacity={0.86}
            onPress={() => router.back()} accessibilityLabel="返回上一页"
          >
            <Feather name="arrow-left" size={20} color={theme.textPrimary} />
          </TouchableOpacity>
          <View style={styles.headerTextBlock}>
            <Text style={styles.title}>盘点记录</Text>
            <Text style={styles.subtitle}>按盘点单查看明细，长按可删除本机记录</Text>
          </View>
        </View>

        <View style={styles.filterCard}>
          <View style={styles.filterTitleRow}>
            <TouchableOpacity
              style={styles.warehouseSelectButton}
              activeOpacity={0.86}
              onPress={() => setShowAccountPicker(true)}
            >
              <View style={styles.warehouseIconBox}>
                <FontAwesome6
                  name={selectedAccountKey ? 'building' : 'layer-group'}
                  size={14}
                  color={theme.primary}
                />
              </View>
              <View style={styles.warehouseSelectTextBlock}>
                <Text style={styles.filterLabel}>当前范围</Text>
                <Text style={styles.filterTitle} numberOfLines={1} ellipsizeMode="tail">
                  {selectedAccountName}
                </Text>
              </View>
              <Feather name="chevron-down" size={18} color={theme.textMuted} />
            </TouchableOpacity>
            <View style={styles.filterSummary}>
              <Text style={styles.filterSummaryValue}>{totalInfo.documentCount}</Text>
              <Text style={styles.filterSummaryLabel}>单据</Text>
            </View>
          </View>

        </View>

        <FlatList
          data={visibleDocuments}
          keyExtractor={keyExtractor}
          renderItem={renderDocument}
          contentContainerStyle={[
            styles.listContent,
            documents.length === 0 && styles.emptyListContent,
            { paddingBottom: insets.bottom + 24 },
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={handleRefresh}
              tintColor={theme.primary}
              colors={[theme.primary]}
            />
          }
          ListEmptyComponent={
            loading ? (
              <AppEmptyState icon="loader" title="正在加载盘点记录" loading compact />
            ) : (
              <AppEmptyState
                icon="inbox"
                title="暂无盘点记录"
                description="确认盘点后，会在这里按盘点单归档。"
                compact
              />
            )
          }
          showsVerticalScrollIndicator={false}
          initialNumToRender={8}
          windowSize={7}
          removeClippedSubviews
        />

        {<MotionPresence visible={Boolean(showAccountPicker)} overlay style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, zIndex: 50 }}>{showAccountPicker ? (
          <View style={styles.pickerOverlay}>
            <View style={styles.pickerBox}>
              <Text style={styles.pickerTitle}>选择账套</Text>
              <FlatList
                data={[null, ...ERP_ACCOUNTS] as (ErpAccountConfig | null)[]}
                keyExtractor={(item) => item?.key || 'all'}
                renderItem={renderAccountPickerItem}
                showsVerticalScrollIndicator={false}
                contentContainerStyle={styles.pickerList}
              />
              <TouchableOpacity
                style={styles.pickerClose}
                activeOpacity={0.86}
                onPress={() => setShowAccountPicker(false)}
              >
                <Text style={styles.pickerCloseText}>关闭</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}</MotionPresence>}

        <AppPillToast text={notice?.text || ''} type={notice?.type || 'success'} visible={Boolean(notice)} bottom={insets.bottom + 28} />
      </View>

      {alert.AlertComponent}
    </Screen>
  );
}
