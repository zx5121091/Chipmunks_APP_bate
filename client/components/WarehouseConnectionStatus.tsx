import { useCallback, useSyncExternalStore } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Spacing, Typography, type Theme } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { scaleControlSize } from '@/utils/responsive';
import { getSyncConnectionSnapshot, subscribeSyncConnection } from '@/utils/syncConnection';

export type WarehouseErpStatus = 'waiting' | 'checking' | 'verified' | 'pending' | 'cached' | 'failed' | 'local';

const erpLabels = {
  waiting: { text: '等待单据', color: 'textMuted' },
  local: { text: '本地单', color: 'textMuted' },
  checking: { text: '核验中', color: 'warning' },
  pending: { text: '待核验', color: 'warning' },
  cached: { text: '缓存待核验', color: 'warning' },
  failed: { text: '核验失败', color: 'warning' },
  verified: { text: '已核验', color: 'success' },
} as const;

const syncLabels = {
  unconfigured: { text: '未配置', color: 'textMuted' },
  idle: { text: '待检测', color: 'warning' },
  testing: { text: '检测中', color: 'warning' },
  success: { text: '已连接', color: 'success' },
  disconnected: { text: '未连接', color: 'textMuted' },
  error: { text: '未连接', color: 'textMuted' },
} as const;

interface WarehouseConnectionStatusProps {
  erpStatus: WarehouseErpStatus;
  verifiedUntil?: number;
}

export function WarehouseConnectionStatus({ erpStatus, verifiedUntil }: WarehouseConnectionStatusProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const sync = useSyncExternalStore(subscribeSyncConnection, getSyncConnectionSnapshot, getSyncConnectionSnapshot);

  // Refresh the status at expiry even when the operator is between scans.
  const subscribeToExpiry = useCallback((notify: () => void) => {
    if (verifiedUntil === undefined) return () => undefined;
    const remaining = verifiedUntil - Date.now();
    const timer = remaining > 0 ? setTimeout(notify, remaining) : undefined;
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') notify();
    });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      appState.remove();
    };
  }, [verifiedUntil]);
  const readExpiry = useCallback(() => verifiedUntil !== undefined && Date.now() >= verifiedUntil, [verifiedUntil]);
  const expired = useSyncExternalStore(subscribeToExpiry, readExpiry, readExpiry);
  const erpLabel = erpLabels[erpStatus === 'verified' && expired ? 'pending' : erpStatus];
  const syncLabel = syncLabels[sync.config ? sync.status : 'unconfigured'];

  return (
    <View style={styles.row}>
      <View style={styles.item}>
        <View style={[styles.dot, { backgroundColor: theme[erpLabel.color] }]} />
        <Text accessibilityLiveRegion="polite" style={styles.text}>{`ERP单据 ${erpLabel.text}`}</Text>
      </View>
      <View style={styles.item}>
        <View style={[styles.dot, { backgroundColor: theme[syncLabel.color] }]} />
        <Text accessibilityLiveRegion="polite" style={styles.text}>{`同步助手 ${syncLabel.text}`}</Text>
      </View>
    </View>
  );
}

const createStyles = (theme: Theme) => {
  const dotSize = scaleControlSize(6);
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      columnGap: Spacing.sm,
      rowGap: Spacing.xs,
      marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.xs,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      maxWidth: '100%',
    },
    dot: {
      width: dotSize,
      height: dotSize,
      borderRadius: dotSize / 2,
      flexShrink: 0,
    },
    text: {
      ...Typography.caption,
      color: theme.textSecondary,
      flexShrink: 1,
      includeFontPadding: false,
    },
  });
};
