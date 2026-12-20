import { memo, useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { DocumentMetadata } from '@/components/DocumentMetadata';
import { getStatusTextColors, type Theme } from '@/constants/theme';
import type { DocumentSyncStatus } from '@/utils/database';
import type { createStyles } from './styles';

const quantityFormatter = new Intl.NumberFormat('zh-CN');
const DETAIL_SPINNER_DELAY_MS = 200;
export const formatHistoryQuantity = (value?: number | string | null) =>
  quantityFormatter.format(Number(value || 0));

export type HistorySummary = {
  sync_status: DocumentSyncStatus;
  model_count: number;
  record_count: number;
  total_quantity: number;
};

type Props<T extends HistorySummary> = {
  item: T;
  number: string;
  date: string;
  accountLabel: string;
  completion?: string;
  icon: 'log-in' | 'check-square';
  quantityLabel: 'PCS' | '实盘';
  isExpanded: boolean;
  detailLoading: boolean;
  syncing: boolean;
  resyncDocument: (document: T) => void;
  theme: Theme;
  styles: ReturnType<typeof createStyles>;
  children: ReactNode;
};

function PendingDisclosureIcon({ theme }: { theme: Theme }) {
  const [showSpinner, setShowSpinner] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShowSpinner(true), DETAIL_SPINNER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return showSpinner ? <ActivityIndicator size="small" color={theme.primary} /> : (
    <AppIcon name="chevron-down" size={20} color={theme.textSecondary} />
  );
}

function HistoryDocumentContentView<T extends HistorySummary>({
  item, number, date, accountLabel, completion, icon, quantityLabel,
  isExpanded, detailLoading, syncing, resyncDocument, theme, styles, children,
}: Props<T>) {
  const status = item.sync_status;
  const textColors = getStatusTextColors(theme);
  const syncMeta = status === 'success' ? { label: '已同步', icon: 'check-circle' as const, color: theme.success, text: textColors.success }
    : status === 'failed' ? { label: '同步失败', icon: 'alert-circle' as const, color: theme.error, text: textColors.error }
      : { label: '待同步', icon: 'clock' as const, color: theme.warning, text: textColors.warning };
  const syncActionLabel = syncing ? '同步中' : status === 'success' || status === 'failed' ? '重新同步' : '同步到电脑';

  return (
    <>
      <View style={styles.documentHeader}>
        <View style={styles.documentIcon}>
          <AppIcon name={icon} size={18} color={theme.primary} />
        </View>
        <View style={styles.documentTitleRow}>
          <Text style={styles.documentNo} numberOfLines={isExpanded ? undefined : 1}>{number}</Text>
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
              resyncDocument(item);
            }}
          >
            {syncing ? (
              <ActivityIndicator size="small" color={syncMeta.color} />
            ) : (
              <AppIcon name={syncMeta.icon} size={12} color={syncMeta.color} />
            )}
            <Text style={[styles.syncInlineText, { color: syncMeta.text }]}>
              {syncActionLabel}
            </Text>
          </TouchableOpacity>
        </View>
        <View style={styles.disclosureIcon}>
          {detailLoading ? <PendingDisclosureIcon theme={theme} /> : (
            <AppIcon name={isExpanded ? 'chevron-up' : 'chevron-down'} size={20} color={theme.textSecondary} />
          )}
        </View>
      </View>

      <DocumentMetadata completion={completion} syncLabel={syncMeta.label}
        syncColor={syncMeta.text} date={date} account={accountLabel} theme={theme} />
      {/* 每列只排版一个原生文本块，保留数值和标签的字号以及长数量换行。 */}
      <View style={styles.statsRow}>
        <Text style={styles.statItem}>
          <Text style={styles.statValue}>{item.model_count}</Text>{'\n'}
          <Text style={styles.statLabel}>型号</Text>
        </Text>
        <View style={styles.statDivider} />
        <Text style={styles.statItem}>
          <Text style={styles.statValue}>{item.record_count}</Text>{'\n'}
          <Text style={styles.statLabel}>明细</Text>
        </Text>
        <View style={styles.statDivider} />
        <Text style={styles.statItem}>
          <Text style={styles.statValue}>{formatHistoryQuantity(item.total_quantity)}</Text>{'\n'}
          <Text style={styles.statLabel}>{quantityLabel}</Text>
        </Text>
      </View>

      {children}
    </>
  );
}

export const HistoryDocumentContent = memo(HistoryDocumentContentView) as typeof HistoryDocumentContentView;
