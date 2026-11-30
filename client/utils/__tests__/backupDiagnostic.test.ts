import { describeBackupDiagnostic, type BackupDiagnostic } from '../backupDiagnostic';
import { formatDateTimeExport } from '../time';
jest.mock('../otaUpdate', () => ({ readRunningOtaAppliedAt: jest.fn() }));
jest.mock('../autoNasBackup', () => ({
  getAutoNasBackupStatusLabel: () => '前台状态', getNativeAutoNasBackupStatusLabel: () => '后台状态',
  getAutoNasBackupReasonLabel: () => '跳过', getNativeAutoNasBackupReasonLabel: () => '跳过',
  getAutoNasBackupTriggerLabel: () => '前台',
}));
jest.mock('../nasBackup', () => ({ getNasDatabaseBackupSourceLabel: () => '后台' }));
const now = Date.now();
it('shows a new failure even when a backup succeeded earlier today', () => {
  const data = { foreground: { status: 'failed', lastCheckedAt: now, lastError: '完整错误'.repeat(100), trigger: 'test' },
    background: null, success: { successAtMs: now - 1000, fileName: 'backup.db', source: 'native-workmanager' } } as BackupDiagnostic;
  const result = describeBackupDiagnostic(data);
  expect(result.label).toBe('备份异常');
  expect(result.errors[0]).toContain('完整错误'.repeat(100));
  expect(result.latestSuccessText).not.toBe('暂无');
});
it('clears an old warning when a later background backup succeeded, while retaining diagnostic details', () => {
  const data = { foreground: { status: 'failed', lastCheckedAt: now - 2000, lastError: '旧错误', trigger: 'test' },
    background: { status: 'success', checkedAtMs: now, fileName: 'new.db' }, success: null } as BackupDiagnostic;
  const result = describeBackupDiagnostic(data);
  expect(result.label).toBe('今日已备份');
  expect(result.errors).toEqual([]);
  expect(result.rows).toContainEqual(['前台说明', '旧错误']);
});

const failedBackground = {
  foreground: null, success: null, otaAppliedAt: now,
  background: { source: 'native-workmanager', trigger: 'workmanager', status: 'failed',
    checkedAtMs: now - 1000, errorMessage: 'no such function: json_extract' },
} satisfies BackupDiagnostic;

it('pairs the most recent success with its own filename after a later native skip', () => {
  const background = { ...failedBackground.background, status: 'skipped' as const, checkedAtMs: now,
    lastSuccessAtMs: now - 2000, lastSuccessFileName: 'worker.db' };
  const manual = { source: 'manual-export' as const, fileName: 'manual.db', remoteUrl: 'https://nas.test/manual.db',
    successAtMs: now - 3000, dateStr: '2026-11-29' };
  const older = describeBackupDiagnostic({ foreground: null, background, success: manual });
  expect(older.rows).toContainEqual(['后台文件', 'worker.db']);
  expect(older.rows[0][1]).toContain('worker.db');
  const newer = describeBackupDiagnostic({ foreground: null, background, success: { ...manual, successAtMs: now - 1000 } });
  expect(newer.rows[0][1]).toContain('manual.db');
  expect(newer.rows).toContainEqual(['后台文件', 'worker.db']);
});

it('explains a pre-update failure, even if a manual backup succeeds, and preserves the details', () => {
  const success = {
    source: 'manual-export', fileName: 'manual.db', remoteUrl: 'https://nas.test/backup/manual.db',
    successAtMs: now, dateStr: '2026-11-28',
  } as const;
  const result = describeBackupDiagnostic({ ...failedBackground, success });
  expect(result).toMatchObject({ label: '等待后台备份', errors: [], awaitingResult: true });
  expect(result.note).toContain(formatDateTimeExport(new Date(now - 1000).toISOString()));
  expect(result.rows).toContainEqual(['后台说明', 'no such function: json_extract']);
  const afterUpdate = describeBackupDiagnostic({ ...failedBackground, success, otaAppliedAt: now - 2000 });
  expect(afterUpdate.label).toBe('备份异常');
  expect(afterUpdate.errors[0]).toContain('json_extract');
});

it.each([undefined, now - 1000, now - 2000])('keeps the dated failure visible unless it predates a known update (%s)', appliedAt => {
  const result = describeBackupDiagnostic({ ...failedBackground, otaAppliedAt: appliedAt });
  expect(result.label).toBe('备份异常');
  expect(result.errors[0]).toContain(formatDateTimeExport(new Date(now - 1000).toISOString()));
  expect(result.errors[0]).toContain('json_extract');
});

it('does not hide a current foreground failure behind the pending background backup', () => {
  const result = describeBackupDiagnostic({ ...failedBackground, foreground: {
    status: 'failed', lastCheckedAt: now, lastError: '配置读取失败', trigger: 'app-ready',
  } });
  expect(result.label).toBe('备份异常');
  expect(result.errors).toEqual(['前台：配置读取失败']);
});

it('shows running, skipped and successful results when the worker runs again', () => {
  const describe = (status: 'running' | 'skipped' | 'success') => describeBackupDiagnostic({
    ...failedBackground, background: { ...failedBackground.background, status, checkedAtMs: now },
  });
  expect(describe('running')).toMatchObject({ label: '后台备份中', awaitingResult: true });
  expect(describe('skipped')).toMatchObject({ note: expect.stringContaining('已跳过'), awaitingResult: false });
  expect(describe('success')).toMatchObject({ label: '今日已备份', note: undefined, awaitingResult: false });
});
