import { getStatusTextColors, type Theme } from '@/constants/theme';
import type { SyncConnectionSnapshot } from '@/utils/syncConnection';

const labels = {
  unconfigured: { text: '未配置', tone: 'textSecondary' },
  idle: { text: '待检测', tone: 'textSecondary' },
  testing: { text: '检测中', tone: 'warning' },
  success: { text: '已连接', tone: 'success' },
  disconnected: { text: '未连接', tone: 'error' },
} as const;

export function getSyncStatusDisplay({ config, status }: SyncConnectionSnapshot, theme: Theme) {
  const state = !config?.ip ? 'unconfigured' : status === 'error' ? 'disconnected' : status;
  const { text, tone } = labels[state];
  return {
    text,
    dotColor: tone === 'textSecondary' ? theme.textMuted : theme[tone],
    textColor: tone === 'textSecondary' ? theme.textSecondary : getStatusTextColors(theme)[tone],
  };
}
