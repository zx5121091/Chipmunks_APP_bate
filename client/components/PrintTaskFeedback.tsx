import { Text, type TextProps } from 'react-native';
import { getStatusTextColors } from '@/constants/theme';
import { useTheme } from '@/hooks/useTheme';
import type { UnpackPrintTaskStatus } from '@/utils/database';
import type { LabelReprintTask } from '@/utils/labelReprint';

export const PRINT_TASK_HINT = '任务回执由同步助手提供，请核对标签是否实际出纸';

type PrintState = UnpackPrintTaskStatus | 'unknown' | 'notPrinted' | 'replacement' | 'activated' | 'canceled' | 'voided';
type PrintStatus = { label: string; tone: 'success' | 'warning' | 'error' | 'neutral' | 'muted' };

// 回执只表示同步助手的处理结果，实际出纸和换贴仍需人工核对。
const statuses: Record<PrintState, PrintStatus> = {
  pending: { label: '待提交', tone: 'neutral' },
  submitting: { label: '正在提交', tone: 'neutral' },
  submitted: { label: '已提交同步助手', tone: 'success' },
  failed: { label: '失败待处理', tone: 'error' },
  skipped: { label: '按策略跳过', tone: 'muted' },
  unknown: { label: '待核对出纸', tone: 'warning' },
  notPrinted: { label: '本次未打印', tone: 'error' },
  replacement: { label: '已提交打印，待确认换贴', tone: 'warning' },
  activated: { label: '已换贴，新标签已启用', tone: 'success' },
  canceled: { label: '已取消换贴', tone: 'muted' },
  voided: { label: '标签已作废', tone: 'muted' },
};

export function getLabelPrintState(task: LabelReprintTask): PrintState {
  if (task.internalCanceled) return task.internalAction === 'correction' ? 'canceled' : 'voided';
  if (task.status === 'submitted') {
    if (task.internalActivated) return 'activated';
    if (task.internalAction === 'correction') return 'replacement';
  }
  if (task.status === 'failed') {
    if (task.resultUnknown) return 'unknown';
    if (task.retryAllowed === false) return 'notPrinted';
  }
  return task.status;
}

// 老库中未知状态只提示核对，不把它当作成功或可重试的任务。
const readStatus = (state: PrintState) =>
  Object.prototype.hasOwnProperty.call(statuses, state) ? statuses[state] : statuses.unknown;

export const printStatusLabel = (state: PrintState) => readStatus(state).label;

export function PrintTaskStatus({ state, style, prefix = '', suffix = '' }: {
  state: PrintState; style?: TextProps['style']; prefix?: string; suffix?: string;
}) {
  const { theme } = useTheme();
  const { tone, label } = readStatus(state);
  const color = tone === 'neutral' ? theme.textSecondary : tone === 'muted' ? theme.textMuted : getStatusTextColors(theme)[tone];
  return <Text style={[style, { color }]}>{prefix + label + suffix}</Text>;
}

export function printRetryMessage(description: string, options: {
  error?: string; copies?: 1 | 2; relabelPart?: boolean;
} = {}) {
  // 拆包有时只打印一张，不根据出库和剩余两条记录推断张数。
  const count = options.relabelPart ? '这份' : options.copies === 1 ? '一张' : options.copies === 2 ? '两张' : '';
  const action = options.relabelPart ? '沿用原编号提交' : '重新提交原任务';
  return [description, options.error, `请先核对${count}标签是否已出纸。确认仍需打印后，将${action}。`]
    .filter(Boolean).join('\n');
}
