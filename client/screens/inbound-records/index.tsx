import { useDocumentDetails } from '@/hooks/useDocumentDetails';
import { useDocumentResync } from '@/hooks/useDocumentResync';
import { readInboundResync } from '@/utils/documentResync';
import { inventoryCodeGroupKey } from '@/utils/inventoryCode';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { UiPageHeader } from '@/components/UiRedesign';
import { HistoryScopeFilter } from '@/components/history/HistoryScope';
import { HistoryDocumentList, type HistoryDisplay } from '@/components/history/HistoryDocumentList';
import { formatHistoryQuantity as formatQuantity } from '@/components/history/HistoryDocumentContent';
import { createStyles } from '@/components/history/styles';
import { useHistoryGroupExpansion, type HistoryDetailGroup } from '@/hooks/useHistoryRows';
import { useCallback, useRef, useState } from 'react';
import { View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Screen } from '@/components/Screen';
import { ERP_ACCOUNTS } from '@/utils/erpAccounts';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { useDocumentTarget } from '@/hooks/useDocumentTarget';
import { feedbackDeleted, feedbackError } from '@/utils/feedback';
import { recordDeletionDetail } from '@/utils/recordDeletionDetail';
import {
  deleteInboundDocument,
  deleteInboundRecord,
  getAllWarehouses,
  getInboundDocumentSummaries,
  getInboundRecordsByNo,
  InboundDocumentSummary,
  InboundRecord,
  Warehouse,
} from '@/utils/database';
import {
  buildInboundModelKey,
  deduplicateInboundRowsById,
  normalizeInboundModel,
  normalizeInboundVersion,
} from '@/utils/inboundRecords';

type InboundDetailGroup = HistoryDetailGroup<InboundRecord>;

const getDocumentKey = (item: Pick<InboundDocumentSummary, 'warehouse_id' | 'inbound_no' | 'erp_account_key'>) =>
  `${item.warehouse_id}::${item.inbound_no}${item.erp_account_key ? `::${item.erp_account_key}` : ''}`;

const readDocumentRows = (item: InboundDocumentSummary) =>
  getInboundRecordsByNo(item.inbound_no, item.warehouse_id, item.erp_account_key ?? '');


const formatVersion = (value?: string | null) => {
  const normalized = value?.trim();
  return normalized ? ` / ${normalized}` : '';
};

function getDetailGroups(records: InboundRecord[]): InboundDetailGroup[] {
  const groupMap = new Map<string, InboundDetailGroup>();

  deduplicateInboundRowsById(records).forEach((record) => {
    const model = normalizeInboundModel(record.scan_model) || '-';
    const version = normalizeInboundVersion(record.version);
    const inventoryCode = record.inventory_code?.trim() || '';
    const key = JSON.stringify([inventoryCodeGroupKey(inventoryCode), buildInboundModelKey(model), version.toUpperCase()]);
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
    group.totalQuantity += Number(record.quantity || 0);
  });

  return Array.from(groupMap.values()).sort((a, b) => {
    const aLatest = a.records[0]?.created_at || a.records[0]?.id || '';
    const bLatest = b.records[0]?.created_at || b.records[0]?.id || '';
    return bLatest.localeCompare(aLatest);
  });
}

const historyDisplay: HistoryDisplay<InboundDocumentSummary, InboundRecord> = {
  title: '入库记录',
  emptyDescription: '扫码入库确认保存后，会在这里按入库单归档。',
  icon: 'log-in',
  quantityLabel: 'PCS',
  formatQuantity: record => formatQuantity(record.quantity),
  header: item => ({
    number: item.inbound_no,
    date: item.in_date,
    accountLabel: item.erp_account_keys?.split(',').map(key =>
      ERP_ACCOUNTS.find(account => account.key === key)?.name || '未知账套'
    ).join('、') || '未记录账套',
    completion: item.completion_status === 'partial' ? '部分入库' : '已入库完成',
    hint: item.completion_status === 'partial' ? '可继续扫码' : undefined,
  }),
};

export default function InboundRecordsScreen() {
  const { theme, isDark } = useTheme();
  const router = useSafeRouter();
  const { showConfirm, showToast: showNotice, AlertComponent } = useCustomAlert({ bottom: 28 });
  const styles = useResponsiveStyles(theme, createStyles);

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string | null>(null);
  const selectedWarehouseRef = useRef(selectedWarehouseId);
  const pageActiveRef = useRef(false);
  const pageSessionRef = useRef(0);
  const documentRequestRef = useRef(0);
  const [{ documents, scopeKey }, setResult] = useState({ documents: [] as InboundDocumentSummary[], scopeKey: '' });
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const { expandedDetailGroupKeys, setExpandedDetailGroupKeys, toggleDetailGroup } = useHistoryGroupExpansion();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const capturePageOwner = useCallback((warehouseId: string | null) => {
    const sessionId = pageSessionRef.current;
    return () => pageActiveRef.current && pageSessionRef.current === sessionId &&
      selectedWarehouseRef.current === warehouseId;
  }, []);

  const onDetailReadFailure = useCallback(() => showNotice('请点击单据重试', 'error', '明细加载失败'), [showNotice]);
  const { detailsByKey, expandedKeys, expandedKeysRef, toggle, refreshDetails, discardPending, removeCachedRow } =
    useDocumentDetails(getDocumentKey, readDocumentRows, getDetailGroups, onDetailReadFailure);

  const loadDocuments = useCallback(async (warehouseId: string | null, asRefresh = false, silent = false) => {
    const ownsPage = capturePageOwner(warehouseId);
    if (!ownsPage()) return null;
    const requestId = ++documentRequestRef.current;
    const isCurrent = () => ownsPage() && documentRequestRef.current === requestId;
    setDocumentsLoaded(false);
    if (!silent) {
      setRefreshing(asRefresh);
      setLoading(!asRefresh);
    }

    try {
      const rows = await getInboundDocumentSummaries(warehouseId || undefined);
      if (!isCurrent()) return null;
      refreshDetails(rows, ownsPage);
      setResult({ documents: rows, scopeKey: warehouseId ?? '' });
      setDocumentsLoaded(true);
      return { rows, isCurrent };
    } catch {
      if (isCurrent()) showNotice('入库记录加载失败', 'error');
      return null;
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [capturePageOwner, refreshDetails, showNotice]);

  const loadWarehouses = useCallback(async () => {
    const ownsPage = capturePageOwner(selectedWarehouseRef.current);
    try {
      const rows = await getAllWarehouses();
      if (ownsPage()) setWarehouses(rows);
    } catch {
      if (ownsPage()) showNotice('仓库加载失败', 'error');
    }
  }, [capturePageOwner, showNotice]);

  const refreshDocumentSummaries = useCallback(() => loadDocuments(selectedWarehouseId, false, true),
    [loadDocuments, selectedWarehouseId]);
  const { handleResyncDocument, syncingKeys, refreshSyncingKeys } = useDocumentResync({
    name: '入库单', getDocumentKey, readSnapshot: readInboundResync,
    filter: selectedWarehouseId, capturePageOwner, pageActiveRef, refresh: refreshDocumentSummaries, showNotice,
  });

  useFocusEffect(
    useCallback(() => {
      pageActiveRef.current = true;
      const sessionId = ++pageSessionRef.current;
      discardPending();
      refreshSyncingKeys();
      void Promise.all([loadWarehouses(), loadDocuments(selectedWarehouseId)]);

      return () => {
        if (pageSessionRef.current !== sessionId) return;
        pageActiveRef.current = false;
        pageSessionRef.current += 1;
        documentRequestRef.current += 1;
      };
    }, [loadDocuments, loadWarehouses, selectedWarehouseId, discardPending, refreshSyncingKeys])
  );

  const handleRefresh = useCallback(async () => {
    await Promise.all([
      loadWarehouses(),
      loadDocuments(selectedWarehouseId, true),
    ]);
  }, [loadDocuments, loadWarehouses, selectedWarehouseId]);

  const toggleDocument = useCallback((item: InboundDocumentSummary) => {
    toggle(item, capturePageOwner(selectedWarehouseRef.current));
  }, [capturePageOwner, toggle]);

  const { clearTarget, visibleDocuments } = useDocumentTarget({
    documents, ready: documentsLoaded, getKey: getDocumentKey, accountScoped: true,
    isActive: () => pageActiveRef.current,
    openDocument: item => {
      if (!expandedKeysRef.current.has(getDocumentKey(item))) void toggleDocument(item);
    },
    onMissing: () => showNotice('该入库单已删除或不存在，已显示现有记录', 'warning'),
  });

  const handleWarehouseSelect = useCallback((warehouseId: string | null) => {
    clearTarget();
    if (selectedWarehouseRef.current !== warehouseId) {
      selectedWarehouseRef.current = warehouseId;
      pageSessionRef.current += 1;
      documentRequestRef.current += 1;
    }
    setSelectedWarehouseId(warehouseId);
    refreshDetails([], capturePageOwner(selectedWarehouseRef.current));
    setExpandedDetailGroupKeys(new Set());
  }, [capturePageOwner, clearTarget, refreshDetails, setExpandedDetailGroupKeys]);

  const reloadAfterDelete = useCallback(async (documentKey: string) => {
    const result = await loadDocuments(selectedWarehouseId, false, true);
    if (!result?.isCurrent()) return false;
    if (!result.rows.some(item => getDocumentKey(item) === documentKey)) {
      setExpandedDetailGroupKeys(previous => new Set(
        [...previous].filter(key => !key.startsWith(`${documentKey}::`))
      ));
    }
    return true;
  }, [loadDocuments, selectedWarehouseId, setExpandedDetailGroupKeys]);

  const handleDeleteDocument = useCallback((item: InboundDocumentSummary) => {
    const key = getDocumentKey(item);
    const ownsPage = capturePageOwner(selectedWarehouseId);
    showConfirm(
      '删除入库单',
      `将删除 ${item.inbound_no} 的 ${item.record_count} 条明细，并同步刷新入库汇总。`,
      () => {
        void (async () => {
          try {
            await deleteInboundDocument(item.inbound_no, item.warehouse_id, item.erp_account_key ?? '');
            if (!ownsPage() || !await reloadAfterDelete(key) || !ownsPage()) return;
            showNotice('入库单已删除', 'success');
            void feedbackDeleted();
          } catch {
            if (ownsPage()) {
              showNotice('请刷新后核对单据', 'error', '整单删除失败');
              void feedbackError('deleteFailed');
            }
          }
        })();
      },
      true
    );
  }, [showConfirm, capturePageOwner, reloadAfterDelete, selectedWarehouseId, showNotice]);

  const handleDeleteRecord = useCallback((
    record: InboundRecord,
    document: InboundDocumentSummary
  ) => {
    const key = getDocumentKey(document);
    const ownsPage = capturePageOwner(selectedWarehouseId);
    showConfirm(
      '删除入库明细',
      `将删除 ${record.scan_model}${formatVersion(record.version)}，数量 ${formatQuantity(record.quantity)}。\n${recordDeletionDetail(record)}`,
      () => {
        void (async () => {
          try {
            await deleteInboundRecord(record.id);
            if (!ownsPage()) return;
            removeCachedRow(key, row => row.id === record.id);
            if (!await reloadAfterDelete(key) || !ownsPage()) return;
            showNotice('明细已删除', 'success');
            void feedbackDeleted();
          } catch {
            if (ownsPage()) {
              showNotice('请刷新后核对明细', 'error', '明细删除失败');
              void feedbackError('deleteFailed');
            }
          }
        })();
      },
      true
    );
  }, [showConfirm, capturePageOwner, reloadAfterDelete, removeCachedRow, selectedWarehouseId, showNotice]);

  return (
    <Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={styles.container}>
        <UiPageHeader
          title={historyDisplay.title}
          subtitle="按入库单查看明细，长按可删除本机记录"
          backLabel="返回上一页"
          onBack={() => router.back()}
          style={styles.header}
        />
        <HistoryScopeFilter
          scope="仓库" data={warehouses} getKey={item => item.id}
          selectedKey={selectedWarehouseId} count={documents.length} onSelect={handleWarehouseSelect}
        >
          <HistoryDocumentList
            scopeKey={scopeKey}
            display={historyDisplay} theme={theme} styles={styles}
            documents={visibleDocuments} getDocumentKey={getDocumentKey} detailsByKey={detailsByKey}
            expandedKeys={expandedKeys} expandedGroupKeys={expandedDetailGroupKeys} syncingKeys={syncingKeys}
            onToggleDocument={toggleDocument} onToggleGroup={toggleDetailGroup}
            onDeleteDocument={handleDeleteDocument} onDeleteRecord={handleDeleteRecord}
            onResyncDocument={handleResyncDocument}
            loading={loading} refreshing={refreshing} onRefresh={handleRefresh}
          />
        </HistoryScopeFilter>

        {AlertComponent}
      </View>
    </Screen>
  );
}
