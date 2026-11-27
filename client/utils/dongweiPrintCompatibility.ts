import { NETWORK_CONFIG, type SyncConfig } from '@/constants/config';
import { fetchSyncResponse } from './syncRequest';
import {
  getSyncConfigError,
  getSyncPairingHeaders,
  getSyncServiceBaseUrl,
} from '@/utils/heartbeat';

type CompatibilityCode = 'NO_SYNC_CONFIG' | 'SYNC_UNAVAILABLE' | 'SYNC_PAIRING_REQUIRED' | 'UNSUPPORTED_HELPER';

export class DongweiPrintCompatibilityError extends Error {
  constructor(message: string, public readonly code: CompatibilityCode) {
    super(message);
    this.name = 'DongweiPrintCompatibilityError';
  }
}

const unavailable = () => new DongweiPrintCompatibilityError(
  '未连接到同步助手，请确认电脑端已开启同步助手及网络连接。', 'SYNC_UNAVAILABLE'
);
const pairingFailed = () => new DongweiPrintCompatibilityError(
  '同步助手配对失败，请在设置中核对配对密钥。本次未提交打印。', 'SYNC_PAIRING_REQUIRED'
);

const assertHealth = (value: unknown, supplier: 'dongwei' | 'rongpai'): void => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
  const health = value as Record<string, unknown>;
  if (health.status !== 'ok' || health.serviceId !== 'palm-warehouse-sync' ||
      (health.pairingRequired !== undefined && typeof health.pairingRequired !== 'boolean') ||
      (health.pairingAuthenticated !== undefined && typeof health.pairingAuthenticated !== 'boolean')) throw unavailable();
  if (health.pairingRequired === true && health.pairingAuthenticated !== true) throw pairingFailed();
  const counts = supplier === 'dongwei' ? health.dongweiLabelFieldCounts : health.rongpaiLabelFieldCounts;
  if (!Array.isArray(counts) ||
      !counts.every(count => typeof count === 'number' && Number.isSafeInteger(count)) ||
      !counts.includes(supplier === 'dongwei' ? 6 : 8)) {
    if (supplier === 'rongpai') throw new DongweiPrintCompatibilityError(
      '请更新电脑端同步助手，当前版本不支持荣湃八段标签。', 'UNSUPPORTED_HELPER'
    );
    throw new DongweiPrintCompatibilityError(
      '请更新电脑端同步助手，当前版本不支持东微六段无箱号标签。本次未提交打印。', 'UNSUPPORTED_HELPER'
    );
  }
};

/** Reprints can reuse the health payload already fetched for the same submission. */
const assertVariantSupported = async (
  supplier: 'dongwei' | 'rongpai',
  config: SyncConfig,
  verifiedHealth?: unknown
): Promise<void> => {
  const configError = getSyncConfigError(config);
  if (configError) {
    throw new DongweiPrintCompatibilityError(
      `同步助手配置无效：${configError}。请在设置中核对后重试。`, 'NO_SYNC_CONFIG'
    );
  }
  if (verifiedHealth !== undefined) {
    assertHealth(verifiedHealth, supplier);
    return;
  }
  try {
    const health = await fetchSyncResponse(`${getSyncServiceBaseUrl(config)}/health`, {
      method: 'GET',
      ...(config.pairingKey?.trim() ? { headers: getSyncPairingHeaders(config) } : {}),
    }, NETWORK_CONFIG.HEARTBEAT_TIMEOUT, async response => {
      if (response.status === 401 || response.status === 403) throw pairingFailed();
      if (!response.ok) throw unavailable();
      return response.json();
    });
    assertHealth(health, supplier);
  } catch (error) {
    if (error instanceof DongweiPrintCompatibilityError) throw error;
    throw unavailable();
  }
};
export const assertDongweiSixPrintSupported = (config: SyncConfig, health?: unknown) =>
  assertVariantSupported('dongwei', config, health);
export const assertRongpaiEightPrintSupported = (config: SyncConfig, health?: unknown) =>
  assertVariantSupported('rongpai', config, health);
