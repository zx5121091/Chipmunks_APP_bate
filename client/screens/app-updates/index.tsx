import { useEffect, useState } from 'react';
import { Text } from 'react-native';
import * as Updates from 'expo-updates';
import { UpdateAction, UpdatePanel } from './UpdatePanel';
import { useTheme } from '@/hooks/useTheme';
import { useOtaApply } from '@/hooks/useOtaApply';
import {
  downloadOtaUpdate, getDownloadingOtaUpdate, getPendingOtaUpdate, readRunningOtaAppliedAt, updateNotes,
} from '@/utils/otaUpdate';

export function OtaUpdatePanel() {
  const { theme } = useTheme();
  const state = Updates.useUpdates();
  const [busy, setBusy] = useState(false);
  const { applying, error: applyError, apply, clearError } = useOtaApply();
  const working = busy || applying;
  const [result, setResult] = useState<'latest' | 'downloaded' | null>(null);
  const [checkError, setCheckError] = useState('');
  const [appliedAt, setAppliedAt] = useState<number>();
  useEffect(() => { void readRunningOtaAppliedAt().then(setAppliedAt).catch(() => undefined); }, []);
  const check = async () => {
    if (working) return;
    clearError(); setBusy(true); setResult(null); setCheckError('');
    try {
      setResult(await downloadOtaUpdate());
    }
    catch (error) { setCheckError(error instanceof Error ? error.message : '热更新检查失败，请重试'); }
    finally { setBusy(false); }
  };
  // Expo may retain a previous downloaded manifest while checking or fetching a different release.
  const pending = !busy && !state.isChecking && !state.isDownloading && !checkError
    ? getPendingOtaUpdate(state) : null;
  const error = applyError || checkError;
  const notes = applying || error ? '' : updateNotes(state.isDownloading ? getDownloadingOtaUpdate(state) : pending).trim();
  let status = '';
  let color: string = theme.textSecondary;
  if (error) {
    status = error;
    color = theme.error;
  } else if (applying) {
    status = '正在保存数据并应用更新…';
  } else if (state.isDownloading) {
    status = '正在下载更新资源…';
  } else if (busy || state.isChecking) {
    status = '正在检查版本…';
  } else if (pending) {
    status = '已下载，待应用';
    color = theme.warning;
  } else if (result === 'latest') {
    status = '当前已是最新版本';
    color = theme.success;
  } else if (result === 'downloaded') {
    status = '等待更新就绪…';
  }
  const runningOta = !Updates.isEmbeddedLaunch && !!Updates.updateId;
  return (
    <UpdatePanel title="热更新">
      <Text selectable style={{ color: runningOta ? theme.success : theme.textSecondary, marginTop: 8 }}>
        当前生效：{Updates.isEmbeddedLaunch ? 'APK 内置版本' : Updates.updateId?.slice(0, 8) || '未启用'}
      </Text>
      {appliedAt !== undefined && <Text style={{ color: theme.textSecondary }}>生效时间：{new Date(appliedAt).toLocaleString()}</Text>}
      {!!status && <Text style={{ color, marginTop: 8 }}>{status}</Text>}
      {!!notes && <Text style={{ color: theme.textPrimary }}>本次更新说明：{notes}</Text>}
      {!!pending && !applying && <Text style={{ color: theme.textSecondary }}>应用后将重新加载并返回工作台。请先完成当前作业。</Text>}
      <UpdateAction label={working ? '处理中…' : '检查热更新'} disabled={working} onPress={() => { void check(); }} />
      {!!pending && <UpdateAction label={applying ? '正在应用…' : '立即应用'} disabled={working}
        onPress={() => { if (!busy) void apply(); }} />}
    </UpdatePanel>
  );
}
