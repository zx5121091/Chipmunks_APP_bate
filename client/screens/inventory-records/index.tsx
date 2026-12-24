import { useDocumentDetails } from '@/hooks/useDocumentDetails';
import { useDocumentResync } from '@/hooks/useDocumentResync';
import { readInventoryResync } from '@/utils/documentResync';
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
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { useDocumentTarget } from '@/hooks/useDocumentTarget';
import { feedbackDeleted, feedbackError } from '@/utils/feedback';
import { recordDeletionDetail } from '@/utils/recordDeletionDetail';
import {
  deleteInventoryCheckDocument,
  deleteInventoryCheckRecord,
  getInventoryCheckDocumentSummaries,
  getInventoryCheckRecordsByNo,
  InventoryCheckDocumentSummary,
  InventoryCheckRecord,
} from '@/utils/database';
import {
  ERP_ACCOUNTS,
  type ErpAccountKey,
} from '@/utils/erpAccounts';

type InventoryDetailGroup = HistoryDetailGroup<InventoryCheckRecord>;

const getDocumentKey = (
  item: Pick<InventoryCheckDocumentSummary, 'warehouse_id' | 'check_no'>
) => `${item.warehouse_id}::${item.check_no}`;

const readDocumentRows = (item: InventoryCheckDocumentSummary) =>
  getInventoryCheckRecordsByNo(item.check_no, item.warehouse_id);


const formatVersion = (value?: string | null) => {
  const normalized = value?.trim();
  return normalized ? ` / ${normalized}` : '';
};

const getEffectiveQuantity = (record: InventoryCheckRecord) => {
  return Number(record.actual_quantity ?? record.quantity ?? 0);
};

const getDocumentAccountLabel = (item: InventoryCheckDocumentSummary) =>
  item.erp_account_name?.trim() || '未记录账套';

function getDetailGroups(records: InventoryCheckRecord[]): InventoryDetailGroup[] {
  const groupMap = new Map<string, InventoryDetailGroup>();

  records.forEach((record) => {
    const inventoryCode = record.inventory_code?.trim() || '';
    const model = record.scan_model?.trim() || '-';
    const version = record.version?.trim() || '';
    const key = JSON.stringify([inventoryCodeGroupKey(inventoryCode), model, version]);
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
}

const historyDisplay: HistoryDisplay<InventoryCheckDocumentSummary, InventoryCheckRecord> = {
  title: '盘点记录',
  emptyDescription: '确认盘点后，会在这里按盘点单归档。',
  icon: 'check-square',
  quantityLabel: '实盘',
  formatQuantity: record => `实盘 ${formatQuantity(getEffectiveQuantity(record))}`,
  header: item => ({
    number: item.check_no,
    date: item.check_date,
    accountLabel: getDocumentAccountLabel(item),
  }),
};

export default function InventoryRecordsScreen() {
  const { theme, isDark } = useTheme();
  const router = useSafeRouter();
  const { showConfirm, showToast: showNotice, AlertComponent } = useCustomAlert({ bottom: 28 });
  const styles = useResponsiveStyles(theme, createStyles);

  const [selectedAccountKey, setSelectedAccountKey] = useState<ErpAccountKey | null>(null);
  const selectedAccountRef = useRef(selectedAccountKey);
  const pageActiveRef = useRef(false);
  const pageSessionRef = useRef(0);
  const documentRequestRef = useRef(0);
  const [{ documents, scopeKey }, setResult] = useState({ documents: [] as InventoryCheckDocumentSummary[], scopeKey: '' });
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  const { expandedDetailGroupKeys, setExpandedDetailGroupKeys, toggleDetailGroup } = useHistoryGroupExpansion();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const capturePageOwner = useCallback((accountKey: ErpAccountKey | null) => {
    const sessionId = pageSessionRef.current;
    return () => pageActiveRef.current && pageSessionRef.current === sessionId &&
      selectedAccountRef.current === accountKey;
  }, []);

  const onDetailReadFailure = useCallback(() => showNotice('请点击单据重试', 'error', '明细加载失败'), [showNotice]);
  const { detailsByKey, expandedKeys, expandedKeysRef, toggle, refreshDetails, discardPending, removeCachedRow } =
    useDocumentDetails(getDocumentKey, readDocumentRows, getDetailGroups, onDetailReadFailure);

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
      refreshDetails(rows, ownsPage);
      setResult({ documents: rows, scopeKey: accountKey ?? '' });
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
  }, [capturePageOwner, refreshDetails, showNotice]);

  const refreshDocumentSummaries = useCallback(() => loadDocuments(selectedAccountKey, false, true),
    [loadDocuments, selectedAccountKey]);
  const { handleResyncDocument, syncingKeys, refreshSyncingKeys } = useDocumentResync({
    name: '盘点单', getDocumentKey, readSnapshot: readInventoryResync,
    filter: selectedAccountKey, capturePageOwner, pageActiveRef, refresh: refreshDocumentSummaries, showNotice,
  });

  useFocusEffect(
    useCallback(() => {
      pageActiveRef.current = true;
      const sessionId = ++pageSessionRef.current;
      discardPending();
      refreshSyncingKeys();
      void loadDocuments(selectedAccountKey);

      return () => {
        if (pageSessionRef.current !== sessionId) return;
        pageActiveRef.current = false;
        pageSessionRef.current += 1;
        documentRequestRef.current += 1;
      };
    }, [loadDocuments, selectedAccountKey, discardPending, refreshSyncingKeys])
  );

  const handleRefresh = useCallback(async () => {
    await loadDocuments(selectedAccountKey, true);
  }, [loadDocuments, selectedAccountKey]);

  const toggleDocument = useCallback((item: InventoryCheckDocumentSummary) => {
    toggle(item, capturePageOwner(selectedAccountRef.current));
  }, [capturePageOwner, toggle]);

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
    refreshDetails([], capturePageOwner(selectedAccountRef.current));
    setExpandedDetailGroupKeys(new Set());
  }, [capturePageOwner, clearTarget, refreshDetails, setExpandedDetailGroupKeys]);

  const reloadAfterDelete = useCallback(async (documentKey: string) => {
    const result = await loadDocuments(selectedAccountKey, false, true);
    if (!result?.isCurrent()) return false;
    if (!result.rows.some(item => getDocumentKey(item) === documentKey)) {
      setExpandedDetailGroupKeys(previous => new Set(
        [...previous].filter(key => !key.startsWith(`${documentKey}::`))
      ));
    }
    return true;
  }, [loadDocuments, selectedAccountKey, setExpandedDetailGroupKeys]);

  const handleDeleteDocument = useCallback((item: InventoryCheckDocumentSummary) => {
    const key = getDocumentKey(item);
    const ownsPage = capturePageOwner(selectedAccountKey);
    showConfirm(
      '删除盘点单',
      `将删除 ${item.check_no} 的 ${item.record_count} 条明细。`,
      () => {
        void (async () => {
          try {
            await deleteInventoryCheckDocument(item.check_no, item.warehouse_id);
            if (!ownsPage() || !await reloadAfterDelete(key) || !ownsPage()) return;
            showNotice('盘点单已删除', 'success');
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
  }, [showConfirm, capturePageOwner, reloadAfterDelete, selectedAccountKey, showNotice]);

  const handleDeleteRecord = useCallback((
    record: InventoryCheckRecord,
    document: InventoryCheckDocumentSummary
  ) => {
    const key = getDocumentKey(document);
    const ownsPage = capturePageOwner(selectedAccountKey);
    showConfirm(
      '删除盘点明细',
      `将删除 ${record.scan_model}${formatVersion(record.version)}，实盘 ${formatQuantity(getEffectiveQuantity(record))}。\n${recordDeletionDetail(record)}`,
      () => {
        void (async () => {
          try {
            await deleteInventoryCheckRecord(record.id);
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
  }, [showConfirm, capturePageOwner, reloadAfterDelete, removeCachedRow, selectedAccountKey, showNotice]);

  return (
    <Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={styles.container}>
        <UiPageHeader
          title={historyDisplay.title}
          subtitle="按盘点单查看明细，长按可删除本机记录"
          backLabel="返回上一页"
          onBack={() => router.back()}
          style={styles.header}
        />
        <HistoryScopeFilter
          scope="账套" data={ERP_ACCOUNTS} getKey={item => item.key}
          selectedKey={selectedAccountKey} count={documents.length} onSelect={handleAccountSelect}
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
