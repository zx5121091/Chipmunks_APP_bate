import * as FileSystemLegacy from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ensureDatabaseConnectionReady, exportDatabaseFile } from './database';
import { buildDatabaseBackupFileName, getDatabaseBackupDateString } from './backupNaming';
import { base64Encode, getUpdateServer } from './update';
import { APK_UPDATE_ROUTES } from './apkUpdateRoutes';
import { logger } from './logger';
import { scanQueue } from './scanQueue';
import { safeJsonParseNullable } from './json';
import { readSnapshotNasPreference } from './sqliteSnapshot';
import { getEffectiveUpdateServer } from './updateServerPreference';

const FileSystem = FileSystemLegacy;

type WebDavServer = {
  baseUrl: URL;
  label: string;
  headers: Record<string, string>;
};

export type NasDatabaseBackupResult = {
  fileName: string;
  remoteUrl: string;
};

export type NasDatabaseBackupSource =
  | 'auto-js'
  | 'manual-export'
  | 'online-update'
  | 'native-workmanager'
  | 'unknown';

export type RealtimeDatabaseBackupFileResult = {
  localFilePath: string;
};

export type RealtimeNasDatabaseBackupResult = NasDatabaseBackupResult & {
  localFilePath: string;
};

export type NasDatabaseBackupSuccess = NasDatabaseBackupResult & {
  dateStr: string;
  successAtMs: number;
  source: NasDatabaseBackupSource;
};

const NAS_DATABASE_BACKUP_SUCCESS_KEY = '@nas_database_backup_last_success';
const NAS_REQUEST_TIMEOUT_MS = 12_000;

const NAS_DATABASE_BACKUP_SOURCE_LABELS: Record<NasDatabaseBackupSource, string> = {
  'auto-js': '前台自动备份',
  'manual-export': '手动导出同步',
  'online-update': '更新前备份',
  'native-workmanager': '后台定时备份',
  unknown: 'NAS 备份',
};

const readBackupSource = (value: unknown): NasDatabaseBackupSource => {
  if (
    value === 'auto-js' ||
    value === 'manual-export' ||
    value === 'online-update' ||
    value === 'native-workmanager'
  ) {
    return value;
  }
  return 'unknown';
};

export const getNasDatabaseBackupSourceLabel = (source?: string): string => {
  return (
    NAS_DATABASE_BACKUP_SOURCE_LABELS[readBackupSource(source)] ??
    NAS_DATABASE_BACKUP_SOURCE_LABELS.unknown
  );
};

export const getLastNasDatabaseBackupSuccess =
  async (): Promise<NasDatabaseBackupSuccess | null> => {
    const saved = await AsyncStorage.getItem(NAS_DATABASE_BACKUP_SUCCESS_KEY);
    const parsed = safeJsonParseNullable<NasDatabaseBackupSuccess>(
      saved,
      'nasBackup.lastSuccess'
    );

    if (
      !parsed ||
      typeof parsed.fileName !== 'string' ||
      typeof parsed.remoteUrl !== 'string' ||
      typeof parsed.dateStr !== 'string' ||
      typeof parsed.successAtMs !== 'number'
    ) {
      return null;
    }

    return {
      ...parsed,
      source: readBackupSource((parsed as Partial<NasDatabaseBackupSuccess>).source),
    };
  };

const recordNasDatabaseBackupSuccess = async (
  result: NasDatabaseBackupResult,
  dateStr: string,
  source: NasDatabaseBackupSource
): Promise<void> => {
  const success: NasDatabaseBackupSuccess = {
    ...result,
    dateStr,
    successAtMs: Date.now(),
    source,
  };

  await AsyncStorage.setItem(NAS_DATABASE_BACKUP_SUCCESS_KEY, JSON.stringify(success));
};

const encodePathSegment = (value: string): string => {
  return encodeURIComponent(value).replace(/\+/g, '%20');
};

const getWebDavServers = (rawServerUrl: string): WebDavServer[] => {
  try {
    const base = new URL(rawServerUrl);
    if (!['http:', 'https:'].includes(base.protocol) || !base.hostname) throw new Error();
    const headers: Record<string, string> = {};
    if (base.username || base.password) {
      const credentials = `${decodeURIComponent(base.username)}:${decodeURIComponent(base.password)}`;
      headers.Authorization = `Basic ${base64Encode(credentials)}`;
    }
    base.username = '';
    base.password = '';
    base.hash = '';
    // Only the two exact WebDAV directories are interchangeable for database writes.
    const identity = base.toString().replace(/\/+$/, '');
    const { primaryBaseUrl, fallbackBaseUrl } = APK_UPDATE_ROUTES;
    if (identity === primaryBaseUrl || identity === fallbackBaseUrl) {
      return [
        { baseUrl: new URL(primaryBaseUrl), headers, label: '直连' },
        { baseUrl: new URL(fallbackBaseUrl), headers, label: '飞牛中转' },
      ];
    }
    return [{ baseUrl: base, headers, label: '自定义 NAS' }];
  } catch {
    throw new Error('NAS 备份地址或认证配置无效，请检查服务器设置');
  }
};

class NasRequestError extends Error {}
class NasDestinationChanged extends Error {}

const httpFailure = (status: number): NasRequestError => {
  let reason = '服务器请求失败';
  if (status === 401) reason = '账号认证失败';
  if (status === 403) reason = '没有写入权限';
  if (status === 404 || status === 409) reason = '请检查 backup 目录及写入权限';
  if (status === 507) reason = 'NAS 存储空间不足';
  return new NasRequestError(`${reason}（HTTP ${status}）`);
};

const networkFailureMessage = (error: unknown): string => {
  if (error instanceof NasRequestError) return error.message;
  const message = error instanceof Error ? error.message : String(error);
  if (/unknownhost|unable to resolve host|getaddrinfo|enotfound/i.test(message)) return '域名解析失败';
  if (/timeout|timed out|abort/i.test(message)) return '连接超时';
  if (/certificate|certpath|ssl|tls/i.test(message)) return '安全连接失败，请检查证书';
  return '连接失败或传输中断';
};

const fetchNas = async (url: string, init: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), NAS_REQUEST_TIMEOUT_MS);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new NasRequestError('连接超时');
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
};

const remoteFileExists = async (
  fileUrl: string,
  headers: Record<string, string>
): Promise<boolean> => {
  const response = await fetchNas(fileUrl, {
    method: 'HEAD',
    headers,
  });

  if (response.ok) {
    return true;
  }
  if (response.status === 404) {
    return false;
  }

  if (response.status === 403 || response.status === 405 || response.status === 501) {
    logger.warn(
      'NAS 不支持通过 HEAD 检查文件，改由带防覆盖条件的 PUT 判断:',
      response.status
    );
    return false;
  }

  throw httpFailure(response.status);
};

const uploadToWebDav = async (
  fileUri: string,
  remoteUrl: string,
  headers: Record<string, string>
): Promise<number> => {
  const uploadResult = await FileSystem.uploadAsync(remoteUrl, fileUri, {
    httpMethod: 'PUT',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: {
      ...headers,
      'Content-Type': 'application/octet-stream',
      'If-None-Match': '*',
    },
  });

  return Number(uploadResult?.status || 0);
};

export const uploadDatabaseBackupToNas = async (
  fileUri: string,
  options: string | { dateStr?: string; source?: NasDatabaseBackupSource } = {}
): Promise<NasDatabaseBackupResult> => {
  const dateStr = typeof options === 'string' ? options : options.dateStr ?? getDatabaseBackupDateString();
  const source = typeof options === 'string' ? 'unknown' : options.source ?? 'unknown';
  const snapshotServer = getEffectiveUpdateServer(await readSnapshotNasPreference(fileUri));
  const servers = getWebDavServers(snapshotServer);
  const verifyDestination = async () => {
    const liveServer = getEffectiveUpdateServer(await getUpdateServer());
    if (liveServer !== snapshotServer) throw new NasDestinationChanged('NAS 备份地址已更改，请重新备份');
  };
  await verifyDestination();
  const failures: string[] = [];
  let route = 0;
  let sequence = 1;

  while (sequence <= 999) {
    const server = servers[route];
    const fileName = buildDatabaseBackupFileName(dateStr, sequence);
    const target = new URL(server.baseUrl.toString());
    target.pathname = `${target.pathname.replace(/\/+$/, '')}/backup/${encodePathSegment(fileName)}`;
    const remoteUrl = target.toString();

    try {
      if (await remoteFileExists(remoteUrl, server.headers)) {
        sequence += 1;
        continue;
      }
      await verifyDestination();
      const status = await uploadToWebDav(fileUri, remoteUrl, server.headers);
      if (status === 412) {
        sequence += 1;
        continue;
      }
      if (![200, 201, 204].includes(status)) throw httpFailure(status);
    } catch (error) {
      if (error instanceof NasDestinationChanged) throw error;
      failures.push(`${server.label}：${networkFailureMessage(error)}`);
      route += 1;
      if (route >= servers.length) throw new Error(failures.join('；'));
      // On an uncertain PUT result, recheck this same name before writing via the relay.
      continue;
    }

    logger.log('NAS 数据库备份上传成功:', server.label, fileName);
    target.search = ''; // A custom server's query may contain a private access token.
    const result = { fileName, remoteUrl: target.toString() };
    await recordNasDatabaseBackupSuccess(result, dateStr, source).catch((error) => {
      logger.warn('记录 NAS 数据库备份成功状态失败:', error);
    });
    return result;
  }

  throw new Error(`NAS 当日数据库备份序号已超过 999：${dateStr}`);
};

export const createRealtimeDatabaseBackupFile = async (
  options: { timeoutMs?: number } = {}
): Promise<RealtimeDatabaseBackupFileResult> => {
  await ensureDatabaseConnectionReady('createRealtimeDatabaseBackupFile.beforeFlush');

  const outboundQueueStats = await scanQueue.flushPendingWrites({
    timeoutMs: options.timeoutMs ?? 15000,
    retryFailed: true,
  });

  if (outboundQueueStats.failed > 0) {
    throw new Error(
      `仍有 ${outboundQueueStats.failed} 条出库扫码记录写入失败，请回到扫码出库页确认后再备份`
    );
  }

  await ensureDatabaseConnectionReady('createRealtimeDatabaseBackupFile.beforeExport');

  const result = await exportDatabaseFile();
  if (!result.success || !result.filePath) {
    throw new Error(result.message || '数据库文件导出失败');
  }

  return { localFilePath: result.filePath };
};

export const createRealtimeDatabaseBackupToNas = async (
  options: { timeoutMs?: number; source?: NasDatabaseBackupSource } = {}
): Promise<RealtimeNasDatabaseBackupResult> => {
  const { localFilePath } = await createRealtimeDatabaseBackupFile(options);
  const nasResult = await uploadDatabaseBackupToNas(localFilePath, {
    source: options.source ?? 'auto-js',
  });

  return {
    ...nasResult,
    localFilePath,
  };
};
