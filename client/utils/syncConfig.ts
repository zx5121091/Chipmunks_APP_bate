import { STORAGE_KEYS, type SyncConfig } from '@/constants/config';
import { getSyncConfigError, normalizeSyncConfig } from '@/utils/heartbeat';
import { getPortableSetting } from '@/utils/portableSettings';

export type StoredSyncConfig =
  | { status: 'ready'; config: SyncConfig }
  | { status: 'missing'; config: null }
  | { status: 'invalid'; config: null; reason: 'format' | 'pairing' | 'validation'; message: string };

/** 只读取配置，不写连接状态。无效的配对字段不能被规范化成免配对。 */
export function parseStoredSyncConfig(serialized: string | null): StoredSyncConfig {
  if (!serialized) return { status: 'missing', config: null };
  const malformed = {
    status: 'invalid', config: null, reason: 'format', message: '同步助手配置不完整，请重新设置电脑地址和端口',
  } as const;
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return malformed;
  }
  if (!value || typeof value !== 'object' ||
      !('ip' in value) || typeof value.ip !== 'string' ||
      !('port' in value) || typeof value.port !== 'string') return malformed;
  const pairingKey = 'pairingKey' in value ? value.pairingKey : undefined;
  if (pairingKey !== undefined && typeof pairingKey !== 'string') {
    return { status: 'invalid', config: null, reason: 'pairing', message: '配对密钥配置无效，请在设置中重新填写并测试连接' };
  }
  const candidate = { ip: value.ip, port: value.port, pairingKey };
  const error = getSyncConfigError(candidate);
  if (error) return { status: 'invalid', config: null, reason: 'validation', message: error };
  return { status: 'ready', config: normalizeSyncConfig(candidate) };
}

/** 每次重新读取，换机恢复或更换电脑后不沿用旧地址。存储读取异常由原业务处理。 */
export async function loadStoredSyncConfig(): Promise<StoredSyncConfig> {
  return parseStoredSyncConfig(await getPortableSetting(STORAGE_KEYS.SYNC_CONFIG));
}
