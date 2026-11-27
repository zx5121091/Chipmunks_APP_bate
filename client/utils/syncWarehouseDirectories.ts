import { NETWORK_CONFIG, type SyncConfig } from '@/constants/config';
import { fetchSyncResponse } from './syncRequest';
import { getAllWarehouses } from './database';
import { getSyncPairingHeaders, getSyncServiceBaseUrl, getWarehouseArchiveSession } from './heartbeat';

let lastPublished = '';
let publishing = false;

/** Precreate folders after a verified connection, without uploading any document. */
export const syncWarehouseDirectories = async (config: SyncConfig, isCurrent: () => boolean): Promise<void> => {
  const session = getWarehouseArchiveSession(config);
  if (session === null || publishing || !isCurrent()) return;

  publishing = true;
  try {
    const warehouses = (await getAllWarehouses())
      .map(({ id, name }) => ({ id: id.trim(), name: name.trim() }))
      .filter(({ id, name }) => id && name)
      .sort((left, right) => left.id.localeCompare(right.id));
    const baseUrl = getSyncServiceBaseUrl(config);
    const body = JSON.stringify({ warehouses });
    const signature = JSON.stringify([baseUrl, session, body]);
    if (!warehouses.length || signature === lastPublished || !isCurrent()) return;

    const saved = await fetchSyncResponse(`${baseUrl}/warehouses`, {
      method: 'POST', body,
      headers: { 'Content-Type': 'application/json', ...getSyncPairingHeaders(config) },
    }, NETWORK_CONFIG.HEARTBEAT_TIMEOUT, async response => response.ok && (await response.json()).success === true);
    if (!saved) throw new Error('电脑端仓库目录同步失败');
    if (isCurrent()) lastPublished = signature;
  } finally {
    publishing = false;
  }
};
