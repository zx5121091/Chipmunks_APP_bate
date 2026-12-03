import { UPDATE_CONFIG } from '@/constants/config';

function parseUpdateServer(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url : null;
  } catch {
    return null;
  }
}

function serverIdentity(url: URL): string {
  return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`;
}

/** Only older settings used a stored copy of the build-time default and its credentials. */
export function normalizeLegacyUpdateServerPreference(value: string | null): string | null {
  const saved = value?.trim();
  if (!saved) return null;
  const url = parseUpdateServer(saved);
  if (!url || url.hostname.toLowerCase() === 'zx5121091.pw') return null;

  const defaultUrl = parseUpdateServer(UPDATE_CONFIG.DEFAULT_SERVER);
  if (saved === UPDATE_CONFIG.DEFAULT_SERVER || (defaultUrl &&
    (defaultUrl.username || defaultUrl.password) && serverIdentity(url) === serverIdentity(defaultUrl))) {
    return null;
  }
  return url.toString();
}

export function getEffectiveUpdateServer(preference: string | null): string {
  const server = preference?.trim() || UPDATE_CONFIG.DEFAULT_SERVER;
  const url = parseUpdateServer(server);
  if (!url) throw new Error('NAS 服务器地址无效，请检查服务器配置');
  return server === UPDATE_CONFIG.DEFAULT_SERVER ? server : url.toString();
}
