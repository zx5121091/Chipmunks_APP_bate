import type { ReactElement } from 'react';
import { Text, View } from 'react-native';
import { MotionChevron, MotionCollapse } from '@/components/AppMotion';
import { AppPressable } from '@/components/AppPressable';
import { Spacing, BorderRadius, BorderWidth, type Theme, Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';

type Operation = 'inbound' | 'outbound' | 'return';
type Progress = {
  key: string;
  requiredQuantity: number;
  scannedQuantity: number;
  remainingQuantity: number;
  inventoryCode: string;
  status: 'complete' | 'partial' | 'pending' | 'over' | 'unmatched' | 'invalid';
};

interface Props<Row> {
  operation: Operation;
  item: Progress;
  title: string;
  expandTitle?: boolean;
  sourceLineCount?: number;
  records: Row[];
  renderDetail: (row: Row) => ReactElement;
  isExpanded: boolean;
  toggleExpand: (key: string) => void;
  theme: Theme;
  styles: ReturnType<typeof createErpProgressStyles>;
}

function getStatusMeta(item: Progress, operation: Operation, theme: Theme) {
  const inbound = operation === 'inbound';
  switch (item.status) {
    case 'complete': return { label: '完成', color: theme.success };
    case 'partial': return { label: '进行中', color: theme.primary };
    case 'pending': return { label: '待扫', color: theme.textMuted };
    case 'over': return { label: inbound ? '超出应入数量' : '超量', color: theme.error };
    case 'invalid': return { label: inbound ? '数量异常' : '数据异常', color: theme.error };
    case 'unmatched': return {
      label: inbound ? '已不在本单' : item.inventoryCode ? '不在本单' : '缺少存货编码',
      color: theme.error,
    };
  }
}

// 数量及状态由各作业计算。只限制进度条宽度，超量时仍显示实际已扫数量。
export function ErpProgressCard<Row>({
  operation, item, title, expandTitle, sourceLineCount = 1,
  records, renderDetail, isExpanded, toggleExpand, theme, styles,
}: Props<Row>) {
  const progressRatio = item.requiredQuantity > 0
    ? Math.min(1, Math.max(0, item.scannedQuantity / item.requiredQuantity))
    : 0;
  const { label, color } = getStatusMeta(item, operation, theme);
  const isReturn = operation === 'return';
  const requiredLabel = operation === 'inbound' ? '应入' : isReturn ? '应退' : '应出';

  return (
    <View style={styles.erpLineCard}>
      <AppPressable
        style={styles.erpLineMain}
        activeOpacity={0.86}
        accessibilityRole="button"
        accessibilityState={{ expanded: isExpanded }}
        onPress={() => toggleExpand(item.key)}
      >
        <View style={styles.erpLineContent}>
          <Text style={styles.erpLineCode} numberOfLines={isExpanded && expandTitle ? undefined : 2} ellipsizeMode="tail">
            {title || '物料明细'}
          </Text>
          {sourceLineCount > 1 ? (
            <Text style={styles.erpLineMergeHint}>ERP {sourceLineCount} 行合并</Text>
          ) : null}
          <View style={styles.erpLineProgressTrack}>
            <View style={[styles.erpLineProgressFill, { backgroundColor: color, flex: progressRatio }]} />
            <View style={{ flex: 1 - progressRatio }} />
          </View>
          <View style={styles.erpLineMetaRow}>
            <Text style={styles.erpLineMetaText}>
              {requiredLabel} {item.requiredQuantity.toLocaleString()} / {isReturn ? '已收' : '已扫'}{' '}
              {item.scannedQuantity.toLocaleString()}
            </Text>
            <Text style={[styles.erpLineMetaText, { color }]}>
              {isReturn ? '待收' : '剩余'} {Math.max(0, item.remainingQuantity).toLocaleString()} · {label}
            </Text>
          </View>
        </View>
        <MotionChevron expanded={isExpanded} collapsed="down" size={17} color={theme.textMuted} />
      </AppPressable>
      <MotionCollapse open={isExpanded}>
        {isExpanded ? (
          <View style={styles.erpLineDetails}>
            {records.length > 0 ? records.map(renderDetail) : (
              <Text style={styles.erpLineEmptyText}>
                {operation === 'inbound' ? '尚未扫描本物料' : '暂无已扫明细'}
              </Text>
            )}
          </View>
        ) : null}
      </MotionCollapse>
    </View>
  );
}

// 在作业页的响应式样式工厂中生成一次，保留出库在窄屏上的紧凑间距。
export const createErpProgressStyles = (theme: Theme, isCompactScreen = false) => ({
  erpLineCard: {
    marginHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    marginTop: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: theme.backgroundDefault,
    borderWidth: BorderWidth.thin,
    borderColor: theme.borderLight,
    overflow: 'hidden',
  },

  erpLineMain: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: isCompactScreen ? Spacing.sm : Spacing.md,
    paddingHorizontal: isCompactScreen ? Spacing.xs + 2 : Spacing.sm,
    gap: Spacing.xs,
  },

  erpLineContent: {
    flex: 1,
    minWidth: 0,
  },

  erpLineCode: {
    ...Typography.smallMedium,
    color: theme.textPrimary,
    flex: 1,
    minWidth: 0,
    flexShrink: 1,
  },

  erpLineMergeHint: {
    ...Typography.caption,
    color: theme.textSecondary,
    marginTop: 2,
  },

  erpLineProgressTrack: {
    height: 5,
    flexDirection: 'row',
    backgroundColor: theme.backgroundTertiary,
    borderRadius: BorderRadius.full,
    overflow: 'hidden',
    marginTop: Spacing.xs,
  },

  erpLineProgressFill: {
    minWidth: 0,
  },

  erpLineMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: Spacing.sm,
    marginTop: Spacing.xs,
  },

  erpLineMetaText: {
    ...Typography.caption,
    color: theme.textMuted,
    minWidth: 0,
    flexShrink: 1,
  },

  erpLineDetails: {
    backgroundColor: theme.backgroundTertiary,
    paddingHorizontal: isCompactScreen ? Spacing.xs : Spacing.sm,
    paddingVertical: isCompactScreen ? 6 : Spacing.xs,
  },

  erpLineEmptyText: {
    ...Typography.caption,
    color: theme.textMuted,
    paddingVertical: Spacing.xs,
    textAlign: 'center',
  },
} as const);
