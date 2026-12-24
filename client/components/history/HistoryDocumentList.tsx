import { memo, useCallback } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppIcon } from '@/components/AppIcon';
import { AppPressable } from '@/components/AppPressable';
import { DocumentFlatList } from '@/components/history/DocumentFlatList';
import type { Theme } from '@/constants/theme';
import type { DocumentDetails } from '@/hooks/useDocumentDetails';
import { useHistoryRows, type HistoryDetailGroup, type HistoryDetailRow } from '@/hooks/useHistoryRows';
import { formatHistoryQuantity, HistoryDocumentContent, type HistorySummary } from './HistoryDocumentContent';
import type { createStyles } from './styles';

type HistoryRecord = {
  id: string;
  batch: string;
  productionDate?: string;
  traceNo?: string;
};

export type HistoryDisplay<Document, Row> = {
  title: string;
  emptyDescription: string;
  icon: 'log-in' | 'check-square';
  quantityLabel: 'PCS' | '实盘';
  formatQuantity: (record: Row) => string;
  header: (document: Document) => {
    number: string;
    date: string;
    accountLabel: string;
    completion?: string;
    hint?: string;
  };
};

type Props<Document, Row> = {
  display: HistoryDisplay<Document, Row>;
  theme: Theme;
  styles: ReturnType<typeof createStyles>;
  scopeKey: string;
  documents: Document[];
  detailsByKey: Record<string, DocumentDetails<Row, HistoryDetailGroup<Row>>>;
  expandedKeys: ReadonlySet<string>;
  expandedGroupKeys: ReadonlySet<string>;
  syncingKeys: ReadonlySet<string>;
  getDocumentKey: (item: Document) => string;
  onToggleDocument: (item: Document) => void;
  onToggleGroup: (key: string) => void;
  onDeleteDocument: (item: Document) => void;
  onDeleteRecord: (record: Row, document: Document) => void;
  onResyncDocument: (item: Document) => void;
  loading: boolean;
  refreshing: boolean;
  onRefresh: () => void;
};

/** 单头、型号和包装都作为同一列表的独立行，只有最后一行补齐卡片底边。 */
function HistoryDocumentListView<Document extends HistorySummary, Row extends HistoryRecord>({
  display, theme, styles, scopeKey, documents, detailsByKey, expandedKeys, expandedGroupKeys, syncingKeys,
  getDocumentKey, onToggleDocument, onToggleGroup, onDeleteDocument, onDeleteRecord, onResyncDocument,
  loading, refreshing, onRefresh,
}: Props<Document, Row>) {
  type DetailRow = HistoryDetailRow<Document, HistoryDetailGroup<Row>, Row>;
  type ListRow = Document | DetailRow;
  const { rows, continuedDocumentKeys } = useHistoryRows({
    documents, detailsByKey, expandedKeys, expandedGroupKeys, getDocumentKey,
  });
  const keyExtractor = useCallback((item: ListRow) =>
    'kind' in item ? item.key : getDocumentKey(item), [getDocumentKey]);

  const renderDocument = useCallback((item: Document, index: number) => {
    const key = getDocumentKey(item);
    const wantsDetails = expandedKeys.has(key);
    const isExpanded = wantsDetails && Boolean(detailsByKey[key]);
    const detailLoading = wantsDetails && !isExpanded;
    const { hint, ...header } = display.header(item);
    return (
      <AppPressable feedback="none" testID="history-document-header"
        accessibilityRole="button" accessibilityState={{ expanded: isExpanded, busy: detailLoading }}
        style={[styles.documentCard, index > 0 && styles.documentGap, continuedDocumentKeys.has(key) && styles.documentCardContinued]}
        onPress={() => onToggleDocument(item)} onLongPress={() => onDeleteDocument(item)}>
        <HistoryDocumentContent item={item} {...header} icon={display.icon} quantityLabel={display.quantityLabel}
          isExpanded={isExpanded} detailLoading={detailLoading} syncing={syncingKeys.has(key)}
          resyncDocument={onResyncDocument} theme={theme} styles={styles}>
          {isExpanded ? (
            <View testID="document-expanded-details" style={styles.detailWrap}>
              {hint && <Text style={styles.detailHint}>{hint}</Text>}
              <View style={styles.detailHintRow}>
                <Text style={styles.detailHint}>点型号展开明细，长按明细可删除</Text>
              </View>
            </View>
          ) : null}
        </HistoryDocumentContent>
      </AppPressable>
    );
  }, [continuedDocumentKeys, detailsByKey, display, expandedKeys, getDocumentKey, onDeleteDocument,
    onResyncDocument, onToggleDocument, styles, syncingKeys, theme]);

  const renderGroup = useCallback(({
    group, groupKey, expanded, lastInDocument,
  }: Extract<DetailRow, { kind: 'group' }>) => (
    <View style={[styles.documentContinuation, styles.detailGroupOffset, lastInDocument && styles.documentContinuationEnd]}>
      <View style={[styles.detailGroupCard, expanded && styles.detailGroupCardContinued]}>
        <AppPressable style={styles.detailGroupRow} feedback="none" activeOpacity={0.86}
          onPress={() => onToggleGroup(groupKey)}>
          <View style={styles.detailGroupContent}>
            <Text style={styles.detailGroupTitle}>存货编码：{group.inventoryCode || '-'}</Text>
            <Text style={[styles.detailGroupTitle, styles.detailGroupModelSpacing]}>型号：{group.model}</Text>
            <Text style={styles.detailGroupMeta}>版本号：{group.version || '-'}</Text>
            <Text style={styles.detailGroupCount}>{group.records.length} 条明细</Text>
          </View>
          <View style={styles.detailGroupRight}>
            <View style={styles.detailGroupQuantityRow}>
              <Text style={styles.detailGroupQty}>{formatHistoryQuantity(group.totalQuantity)}</Text>
              <Text style={styles.detailQtyUnit}>{display.quantityLabel}</Text>
            </View>
          </View>
          <AppIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.textSecondary} />
        </AppPressable>
      </View>
    </View>
  ), [display.quantityLabel, onToggleGroup, styles, theme.textSecondary]);

  const renderItem = useCallback(({ item, index }: { item: ListRow; index: number }) => {
    if (!('kind' in item)) return renderDocument(item, index);
    if (item.kind === 'group') return renderGroup(item);
    const { record, document } = item;
    return (
      <View style={[styles.documentContinuation, item.lastInDocument && styles.documentContinuationEnd]}>
        <View style={[
          styles.detailGroupDetails,
          item.firstInGroup && styles.detailGroupDetailsStart,
          item.lastInGroup && styles.detailGroupDetailsEnd,
        ]}>
          <AppPressable key={record.id} style={styles.detailRow} feedback="none" activeOpacity={0.86}
            onLongPress={() => onDeleteRecord(record, document)}>
            <View style={styles.detailContent}>
              <Text style={styles.detailTitle}>批次：{record.batch || '-'}</Text>
              <Text style={styles.detailMeta}>生产日期：{record.productionDate || '-'}</Text>
              <Text style={styles.detailMeta}>追溯码：{record.traceNo?.trim() || '-'}</Text>
            </View>
            <View style={styles.detailQtyBox}>
              <View style={styles.detailQuantityRow}>
                <Text style={styles.detailQty}>{display.formatQuantity(record)}</Text>
                <Text style={styles.detailQtyUnit}>/ PCS</Text>
              </View>
            </View>
          </AppPressable>
        </View>
      </View>
    );
  }, [display, onDeleteRecord, renderDocument, renderGroup, styles]);

  return (
    <DocumentFlatList<ListRow>
      scopeKey={scopeKey}
      style={styles.list}
      data={rows}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      contentContainerStyle={[styles.listContent, !documents.length && styles.emptyListContent, { paddingBottom: 24 }]}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={theme.primary} colors={[theme.primary]} />
      }
      ListEmptyComponent={loading ? (
        <AppEmptyState icon="loader" title={`正在加载${display.title}`} loading compact />
      ) : (
        <AppEmptyState icon="inbox" title={`暂无${display.title}`} description={display.emptyDescription} compact />
      )}
      showsVerticalScrollIndicator={false}
      initialNumToRender={6}
      maxToRenderPerBatch={4}
      windowSize={7}
      removeClippedSubviews={false}
    />
  );
}

export const HistoryDocumentList = memo(HistoryDocumentListView) as typeof HistoryDocumentListView;
