import { getDatabaseBackupDateString } from '@/utils/backupNaming';
import { getAutoNasBackupStatus, getNativeAutoNasBackupStatus,
  getAutoNasBackupStatusLabel, getNativeAutoNasBackupStatusLabel,
  getAutoNasBackupReasonLabel, getNativeAutoNasBackupReasonLabel,
  getAutoNasBackupTriggerLabel, type AutoNasBackupStatus, type NativeAutoNasBackupStatus } from '@/utils/autoNasBackup';
import { getLastNasDatabaseBackupSuccess, getNasDatabaseBackupSourceLabel, type NasDatabaseBackupSuccess } from '@/utils/nasBackup';
import { formatDateTimeExport } from '@/utils/time';
import { readRunningOtaAppliedAt } from '@/utils/otaUpdate';

export interface BackupDiagnostic {
  foreground: AutoNasBackupStatus | null;
  background: NativeAutoNasBackupStatus | null;
  success: NasDatabaseBackupSuccess | null;
  otaAppliedAt?: number;
}
export async function readBackupDiagnostic(): Promise<BackupDiagnostic> {
  const [foreground, background, success, otaAppliedAt] = await Promise.all([
    getAutoNasBackupStatus(), getNativeAutoNasBackupStatus(), getLastNasDatabaseBackupSuccess(),
    readRunningOtaAppliedAt().catch(() => undefined),
  ]);
  return { foreground, background, success, otaAppliedAt };
}
export function describeBackupDiagnostic(data: BackupDiagnostic) {
  const { foreground: f, background: b, success, otaAppliedAt } = data;
  const time = (value?: number) => value ? formatDateTimeExport(new Date(value).toISOString()) : '暂无';
  const nativeSuccessAt = b?.lastSuccessAtMs || (b?.status === 'success' ? b.checkedAtMs : 0);
  const nativeFile = b?.lastSuccessFileName || (b?.status === 'success' ? b.fileName : undefined);
  const latestSuccessAt = Math.max(success?.successAtMs || 0, nativeSuccessAt, f?.lastSuccessAt || 0);
  const latestSuccess = !latestSuccessAt ? undefined
    : latestSuccessAt === nativeSuccessAt ? [getNasDatabaseBackupSourceLabel('native-workmanager'), nativeFile]
      : latestSuccessAt === success?.successAtMs ? [getNasDatabaseBackupSourceLabel(success.source), success.fileName]
        : ['前台备份', f?.lastSuccessFileName];
  const failedBeforeUpdate = b?.status === 'failed' && b.checkedAtMs > 0 &&
    otaAppliedAt !== undefined && b.checkedAtMs < otaAppliedAt;
  const errors: string[] = [];
  if (f?.status === 'failed' && (!f.lastCheckedAt || f.lastCheckedAt >= latestSuccessAt)) {
    errors.push(`前台：${f.lastError || '未知错误'}`);
  }
  if (b?.status === 'failed' && !failedBeforeUpdate) {
    // A manual export can succeed while the updated background worker still fails.
    const afterUpdate = otaAppliedAt !== undefined && b.checkedAtMs >= otaAppliedAt;
    if (afterUpdate || !b.checkedAtMs || b.checkedAtMs >= latestSuccessAt) {
      errors.push(`后台备份失败（${time(b.checkedAtMs)}）：${b.errorMessage || '未知错误'}`);
    }
  }
  const today = latestSuccessAt > 0 && getDatabaseBackupDateString(new Date(latestSuccessAt)) === getDatabaseBackupDateString();
  let label = today ? '今日已备份' : latestSuccessAt ? '今日未备份' : '暂无成功记录';
  let note: string | undefined;
  if (failedBeforeUpdate) {
    label = '等待后台备份';
    note = `应用已更新。上次后台备份失败于 ${time(b.checkedAtMs)}（更新前），系统会在下次自动备份时再试。`;
  } else if (b?.status === 'running') {
    label = '后台备份中';
  } else if (b?.status === 'skipped' && otaAppliedAt !== undefined && b.checkedAtMs >= otaAppliedAt) {
    note = `本次后台备份已跳过：${getNativeAutoNasBackupReasonLabel(b.reason)}。`;
  }
  if (errors.length) label = '备份异常';
  const rows: Array<[string, string]> = [
    ['最近 NAS 备份', latestSuccess ? [time(latestSuccessAt), ...latestSuccess].filter(Boolean).join(' · ') : '暂无记录'],
    ['前台状态', getAutoNasBackupStatusLabel(f)], ['前台检查', time(f?.lastCheckedAt)],
    ['前台来源', getAutoNasBackupTriggerLabel(f?.trigger)],
    ['前台说明', f?.status === 'failed' ? f.lastError || '未知错误' : f?.status === 'skipped' ? getAutoNasBackupReasonLabel(f.reason) : f?.status === 'success' ? '已上传到 NAS' : '暂无检查记录'],
    ['前台成功', `${time(f?.lastSuccessAt)}${f?.lastSuccessFileName ? ` · ${f.lastSuccessFileName}` : ''}`],
    ['前台策略', '前台每 15 分钟刷新状态，Android 自动上传交给后台任务'],
    ['后台状态', failedBeforeUpdate ? '更新前失败' : getNativeAutoNasBackupStatusLabel(b)], ['后台检查', time(b?.checkedAtMs)],
    ['后台说明', b?.status === 'failed' ? b.errorMessage || '未知错误' : b?.status === 'skipped' ? getNativeAutoNasBackupReasonLabel(b.reason) : b?.status === 'running' ? '后台任务正在执行' : b?.status === 'success' ? '已上传到 NAS' : '暂无后台任务记录'],
    ['后台成功', time(nativeSuccessAt)], ['后台文件', nativeFile || (nativeSuccessAt ? '旧版未记录文件名' : '暂无')],
    ['后台策略', 'Android WorkManager 每 6 小时调度，锁屏后由系统执行'],
  ];
  return { label, note, errors, awaitingResult: failedBeforeUpdate || b?.status === 'running', latestSuccessText: time(latestSuccessAt), rows };
}
