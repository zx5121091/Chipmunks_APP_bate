import { StyleSheet, Text, View, type ScaledSize } from 'react-native';
import { UiToolbarButton } from '@/components/UiRedesign';
import { Spacing, type Theme } from '@/constants/theme';
import { getUiSurface } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { rf } from '@/utils/responsive';

interface UiPaginationProps {
  page: number;
  totalPages: number;
  totalCount?: number;
  loading: boolean;
  onPageChange: (page: number) => void;
  compact?: boolean;
  testID?: string;
}

/** 只发出翻页请求，页码、搜索条件和迟到响应由使用方按查询结果管理。 */
export function UiPagination({ page, totalPages, totalCount, loading, onPageChange, compact, testID }: UiPaginationProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const action = (label: string, target: number) => {
    const disabled = loading || target < 1 || target > totalPages;
    return (
      <UiToolbarButton
        label={label}
        compact
        containerStyle={compact ? styles.compactAction : styles.action}
        disabled={disabled}
        onPress={() => { if (!disabled) onPageChange(target); }}
      />
    );
  };

  return (
    <View testID={testID} style={[styles.row, !compact && styles.panel]}>
      {action('上一页', page - 1)}
      <View style={styles.info}>
        <Text style={compact ? styles.caption : styles.page} numberOfLines={1} adjustsFontSizeToFit>
          {page} / {totalPages}
        </Text>
        {totalCount !== undefined ? (
          <Text style={styles.caption} numberOfLines={1} adjustsFontSizeToFit>共 {totalCount} 条</Text>
        ) : null}
      </View>
      {action('下一页', page + 1)}
    </View>
  );
}

const createStyles = (theme: Theme, { width, height }: ScaledSize) => {
  const small = width <= 390 || height <= 760;
  return StyleSheet.create({
    row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
    panel: {
      ...getUiSurface(theme),
      gap: small ? Spacing.xs : Spacing.sm,
      marginTop: small ? Spacing.sm : Spacing.md,
      marginBottom: small ? Spacing.md : Spacing.lg,
      paddingHorizontal: small ? Spacing.xs : Spacing.sm,
      paddingVertical: small ? 6 : Spacing.xs,
    },
    action: { width: small ? 76 : 92, flexShrink: 1, minWidth: 64 },
    compactAction: { width: 64 },
    info: { flex: 1, minWidth: 0, alignItems: 'center', gap: 2 },
    page: { fontSize: rf(14), fontWeight: '700', color: theme.textPrimary },
    caption: { fontSize: rf(11), color: theme.textMuted },
  });
};
