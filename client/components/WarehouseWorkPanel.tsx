import type { ComponentProps, ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { WarehouseChoice } from '@/components/WarehouseChoice';
import { UiSafeBottomBar, UiToolbarButton } from '@/components/UiRedesign';
import { Spacing, Typography, type Theme } from '@/constants/theme';
import { getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { ERP_ACCOUNTS, isErpAccountAvailable, type ErpAccountConfig } from '@/utils/erpAccounts';
import { feedbackAccountSwitched } from '@/utils/feedback';
import type { useToast } from '@/utils/toast';

// Keep account changes, scanner focus and list ownership in the individual workflows.
const createStyles = (theme: Theme) => {
  const surface = getUiSurface(theme);
  const inset = UI_REDESIGN_TOKENS.spacing.pageX;
  return StyleSheet.create({
    header: { ...surface, marginHorizontal: inset, marginTop: Spacing.sm },
    accounts: { flexDirection: 'row', gap: Spacing.xs },
    accountMargins: { marginHorizontal: inset, marginTop: Spacing.sm },
    panel: { ...surface, flex: 1, minHeight: 0, marginHorizontal: inset, marginBottom: Spacing.sm },
    // Clip list content, never the surface that casts the shadow.
    content: { flex: 1, minHeight: 0, overflow: 'hidden', borderRadius: surface.borderRadius - surface.borderWidth },
    heading: {
      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm,
      paddingHorizontal: inset, paddingVertical: Spacing.sm,
      borderBottomWidth: UI_REDESIGN_TOKENS.border.thin, borderBottomColor: theme.borderLight,
    },
    title: { ...Typography.smallMedium, fontWeight: '700', color: theme.textPrimary },
    count: { ...Typography.captionMedium, flexShrink: 1, textAlign: 'right', color: theme.primary },
    footer: {
      flexDirection: 'row', gap: Spacing.sm, padding: Spacing.sm,
      borderTopWidth: UI_REDESIGN_TOKENS.border.thin, borderTopColor: theme.borderLight,
    },
    slot: { flex: 1, flexBasis: 0, minWidth: 0 },
    wide: { flex: 2 },
    action: { width: '100%', minHeight: 56 },
    loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, padding: Spacing.sm },
    loadingText: { ...Typography.captionMedium, color: theme.textSecondary },
    error: {
      flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
      paddingHorizontal: inset, paddingVertical: Spacing.sm,
      borderRadius: UI_REDESIGN_TOKENS.radius.control, backgroundColor: theme.backgroundTertiary,
      borderWidth: UI_REDESIGN_TOKENS.border.thin, borderColor: theme.border,
    },
    errorText: { flex: 1, minWidth: 0, ...Typography.captionMedium, color: theme.error },
    standaloneError: { marginHorizontal: inset, marginBottom: Spacing.sm },
    inlineError: { margin: Spacing.sm },
    listError: { marginBottom: Spacing.sm },
  });
};

function useWorkStyles() {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  return { styles, theme };
}

export function WarehouseWorkHeader({ children }: { children: ReactNode }) {
  const { styles } = useWorkStyles();
  return <View style={styles.header}>{children}</View>;
}

// 由作业页在切换已生效后调用，草稿保存失败、取消或迟到的响应不能显示成功。
export function notifyAccountSwitch(
  showToast: ReturnType<typeof useToast>['showToast'], account: ErpAccountConfig, restoredCount = 0,
) {
  if (!isErpAccountAvailable(account)) {
    showToast(`${account.name}账套暂未开放`, 'warning');
    return;
  }
  const restored = restoredCount > 0 ? `，恢复 ${restoredCount} 条暂存` : '';
  showToast(`已切换到 ${account.name}${restored}`, 'success');
  void feedbackAccountSwitched(account.name);
}

export function WarehouseAccountRow({ selected, busy = false, inline = false, onChange }: {
  selected: ErpAccountConfig;
  busy?: boolean;
  inline?: boolean;
  onChange: (account: ErpAccountConfig) => void;
}) {
  const { styles } = useWorkStyles();
  return (
    <View style={[styles.accounts, !inline && styles.accountMargins]}>
      {ERP_ACCOUNTS.map(account => {
        const active = selected.key === account.key;
        return (
          <WarehouseChoice
            key={account.key}
            label={isErpAccountAvailable(account) ? account.name : `${account.name}（未开放）`}
            selected={active}
            busy={busy}
            onPress={() => { if (!active && !busy) onChange(account); }}
          />
        );
      })}
    </View>
  );
}

export function WarehouseWorkPanel({ title, count, children }: {
  title?: string;
  count?: string;
  children: ReactNode;
}) {
  const { styles } = useWorkStyles();
  return (
    <View style={styles.panel}>
      <View style={styles.content}>
        {title ? (
          <View style={styles.heading}>
            <Text style={styles.title}>{title}</Text>
            {count ? <Text style={styles.count}>{count}</Text> : null}
          </View>
        ) : null}
        {children}
      </View>
    </View>
  );
}

export function WarehouseWorkLoading({ message }: { message: string }) {
  const { styles, theme } = useWorkStyles();
  return (
    <View style={styles.loading}>
      <ActivityIndicator color={theme.primary} />
      <Text style={styles.loadingText}>{message}</Text>
    </View>
  );
}

type WorkAction = Omit<ComponentProps<typeof UiToolbarButton>, 'style' | 'containerStyle'>;

export function WarehouseWorkActions({ clear, submit, wideSubmit }: {
  clear: WorkAction;
  submit: WorkAction;
  wideSubmit?: boolean;
}) {
  const { styles } = useWorkStyles();
  return (
    <UiSafeBottomBar style={styles.footer}>
      <View style={styles.slot}>
        <UiToolbarButton {...clear} style={styles.action} />
      </View>
      <View style={[styles.slot, wideSubmit && styles.wide]}>
        <UiToolbarButton {...submit} style={styles.action} />
      </View>
    </UiSafeBottomBar>
  );
}

export function WarehouseWorkError({ message, placement }: {
  message: string;
  placement: 'standalone' | 'panel' | 'list';
}) {
  const { styles, theme } = useWorkStyles();
  const margin = placement === 'standalone' ? styles.standaloneError
    : placement === 'list' ? styles.listError : styles.inlineError;
  return (
    <View style={[styles.error, margin]} accessibilityRole="alert">
      <AppIcon name="alert-circle" size={18} color={theme.error} />
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}
