import type { WarehouseScanInputProps } from '@/components/WarehouseScanInput';

const submitLabels = {
  inbound: '提交入库扫码内容',
  inventory: '提交盘点扫码内容',
  outbound: '提交出库扫码内容',
  return: '提交退货扫码内容',
  stockQuery: '查询ERP库存',
};

type ScanState =
  | { kind: 'prompt'; placeholder: string; statusLabel?: string }
  | { kind: 'loading'; message: string; statusLabel?: string }
  | { kind: 'unavailable'; accountName: string }
  | { kind: 'retrySave' | 'resume' | 'ruleConflict'; count: number }
  | { kind: 'review'; count: number; hasInput: boolean };

type ScanDisplay = Pick<WarehouseScanInputProps, 'placeholder' | 'statusLabel' | 'actionLabel' | 'actionIcon'>;

/** 只决定扫码框和按钮的显示。各页仍自行控制扫码、聚焦、禁用条件和队列恢复。 */
export function getWarehouseScanState(operation: keyof typeof submitLabels, state: ScanState): ScanDisplay {
  const actionLabel = submitLabels[operation];
  switch (state.kind) {
    case 'prompt':
      return { placeholder: state.placeholder, statusLabel: state.statusLabel ?? state.placeholder, actionLabel };
    case 'loading':
      return { placeholder: `${state.message}...`, statusLabel: state.statusLabel ?? state.message, actionLabel };
    case 'unavailable': {
      const message = `${state.accountName}账套暂未开放`;
      return { placeholder: message, statusLabel: message, actionLabel };
    }
    case 'retrySave':
      return {
        placeholder: `待保存 ${state.count} 条，点右侧重试`,
        statusLabel: `暂存未确认 · 待保存 ${state.count} 条`,
        actionIcon: 'rotate-cw',
        actionLabel: '重试保存扫码',
      };
    case 'ruleConflict':
    case 'resume': {
      const conflict = state.kind === 'ruleConflict' ? `规则冲突，待处理 ${state.count} 条` : undefined;
      return {
        placeholder: conflict ?? `待处理 ${state.count} 条，点右侧继续`,
        statusLabel: conflict ?? `待处理 ${state.count} 条已暂停`,
        actionIcon: 'play',
        actionLabel: '继续处理待扫码队列',
      };
    }
    case 'review':
      // 出库框已有单号或标签时，右侧仍优先提交输入。空框才会打开核对弹窗。
      return {
        placeholder: `待处理 ${state.count} 条，点右侧核对`,
        statusLabel: `待处理 ${state.count} 条已暂停`,
        actionIcon: state.hasInput ? undefined : 'list',
        actionLabel: state.hasInput ? actionLabel : '核对待处理扫码',
      };
  }
}
