import { memo } from 'react';
import { FlatList, Platform, type ListRenderItem } from 'react-native';
import { AppEmptyState } from '@/components/AppEmptyState';
import { Spacing } from '@/constants/theme';

// 在各作业页的响应式样式工厂里生成，保留出库窄屏间距和入库空状态的留白。
export const createWarehouseScanListStyles = ({
  compact = false, roomyEmpty = false,
}: { compact?: boolean; roomyEmpty?: boolean } = {}) => ({
  list: { flex: 1 },
  listContent: { paddingBottom: compact ? Spacing.sm : Spacing.md },
  listEmptyContent: { flexGrow: 1, justifyContent: 'center' },
  empty: {
    alignItems: 'center',
    paddingVertical: roomyEmpty ? Spacing.xl * 2 : Spacing.lg,
    ...(roomyEmpty ? { flex: 1, justifyContent: 'center' as const } : {}),
  },
} as const);

interface WarehouseScanListProps<Item> {
  data: readonly Item[];
  renderItem: ListRenderItem<Item>;
  keyExtractor: (item: Item) => string;
  extraData: unknown;
  styles: ReturnType<typeof createWarehouseScanListStyles>;
  emptyTitle: string;
  emptyDescription: string;
  useDefaultBatching?: boolean;
}

const scanBatching = { initialNumToRender: 12, maxToRenderPerBatch: 16, windowSize: 7 };

// 列表独占滚动区域，外层 Screen 需要 disableAutoScroll。展开的明细保留动态行高。
function ScanList<Item>({
  data, renderItem, keyExtractor, extraData, styles, emptyTitle, emptyDescription, useDefaultBatching,
}: WarehouseScanListProps<Item>) {
  return (
    <FlatList
      style={styles.list}
      contentContainerStyle={data.length ? styles.listContent : styles.listEmptyContent}
      data={data}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      extraData={extraData}
      keyboardShouldPersistTaps="handled"
      removeClippedSubviews={Platform.OS === 'android'}
      {...(useDefaultBatching ? {} : scanBatching)}
      ListEmptyComponent={
        <AppEmptyState icon="package" title={emptyTitle} description={emptyDescription} compact style={styles.empty} />
      }
    />
  );
}

// 扫码框逐字输入时，稳定的数据、样式和回调不应触发列表刷新。
export const WarehouseScanList = memo(ScanList) as typeof ScanList;
