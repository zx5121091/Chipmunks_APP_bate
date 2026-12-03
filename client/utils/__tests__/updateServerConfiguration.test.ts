jest.mock('expo-intent-launcher', () => ({ startActivityAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('../nativeNasBackupConfig', () => ({ syncNativeNasBackupConfiguration: jest.fn() }));
jest.mock('../logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('../portableSettings', () => ({
  getPortableSetting: async (key: string) => mockSettings.get(key) ?? null,
  setPortableSetting: async (key: string, value: string) => { mockSettings.set(key, value); },
  removePortableSetting: async (key: string) => { mockSettings.delete(key); },
}));
jest.mock('@/constants/config', () => ({
  UPDATE_CONFIG: { DEFAULT_SERVER: 'https://default:current-password@nas.invalid:443/AppUpdate' },
  STORAGE_KEYS: { UPDATE_SERVER_URL: '@update-server-test' },
}));

import { UPDATE_CONFIG, STORAGE_KEYS } from '@/constants/config';
import { syncNativeNasBackupConfiguration } from '../nativeNasBackupConfig';
import { extractDisplayUrl, getUpdateServer, saveUpdateServer } from '../update';
import { normalizeLegacyUpdateServerPreference } from '../updateServerPreference';

const syncNative = jest.mocked(syncNativeNasBackupConfiguration);
const mockSettings = new Map<string, string>();
const customServer = 'https://custom:password@other.invalid/AppUpdate';

beforeEach(() => {
  mockSettings.clear();
  jest.clearAllMocks();
  syncNative.mockResolvedValue();
});

it('publishes the default destination on first access', async () => {
  await expect(getUpdateServer()).resolves.toBe(UPDATE_CONFIG.DEFAULT_SERVER);
  expect(syncNative).toHaveBeenCalledWith(UPDATE_CONFIG.DEFAULT_SERVER);
  expect(mockSettings.has(STORAGE_KEYS.UPDATE_SERVER_URL)).toBe(false);
});

it('publishes a custom saved destination instead of reverting to build-time default', async () => {
  mockSettings.set(STORAGE_KEYS.UPDATE_SERVER_URL, customServer);
  await expect(getUpdateServer()).resolves.toBe(customServer);
  expect(syncNative).toHaveBeenCalledWith(customServer);
});

it.each([
  'http://old:secret@zx5121091.pw:5005/AppUpdate',
  'https://expired:password@nas.invalid/AppUpdate/',
])('drops obsolete copies of the default from legacy AsyncStorage during migration', server => {
  expect(normalizeLegacyUpdateServerPreference(server)).toBeNull();
  expect(normalizeLegacyUpdateServerPreference(customServer)).toBe(customServer);
});

it('publishes restored credentials even if they use the same address as the build default', async () => {
  const restored = 'https://restored:restored-password@nas.invalid/AppUpdate/';
  mockSettings.set(STORAGE_KEYS.UPDATE_SERVER_URL, restored);
  await expect(getUpdateServer()).resolves.toBe(restored);
  expect(syncNative).toHaveBeenCalledWith(restored);
});

it('save and immediate read publish the same new destination', async () => {
  await saveUpdateServer(`  ${customServer}  `);
  await expect(getUpdateServer()).resolves.toBe(customServer);
  expect(syncNative.mock.calls.map(([value]) => value)).toEqual([customServer, customServer]);
});

it('an empty saved setting publishes the application default', async () => {
  mockSettings.set(STORAGE_KEYS.UPDATE_SERVER_URL, customServer);
  await saveUpdateServer(' ');
  expect(syncNative).toHaveBeenCalledWith(UPDATE_CONFIG.DEFAULT_SERVER);
  expect(mockSettings.has(STORAGE_KEYS.UPDATE_SERVER_URL)).toBe(false);
});

it.each([null, 'https://old.invalid/AppUpdate'])('rolls back the foreground setting if native publication fails', async oldServer => {
  if (oldServer) mockSettings.set(STORAGE_KEYS.UPDATE_SERVER_URL, oldServer);
  syncNative.mockRejectedValueOnce(new Error('mirror unavailable'));
  await expect(saveUpdateServer(customServer)).rejects.toThrow('mirror unavailable');
  expect(mockSettings.get(STORAGE_KEYS.UPDATE_SERVER_URL) ?? null).toBe(oldServer);
  await expect(getUpdateServer()).resolves.toBe(oldServer ?? UPDATE_CONFIG.DEFAULT_SERVER);
});

it('rejects unsupported schemes before touching portable storage or the native destination', async () => {
  await expect(saveUpdateServer('file:///private')).rejects.toThrow('NAS 服务器地址无效');
  expect(mockSettings.size).toBe(0);
  expect(syncNative).not.toHaveBeenCalled();
});

it('serializes concurrent access and saves so an older read cannot overwrite a new native destination', async () => {
  const olderRead = getUpdateServer();
  const newerSave = saveUpdateServer(customServer);
  const newerRead = getUpdateServer();
  await Promise.all([olderRead, newerSave, newerRead]);
  expect(syncNative.mock.calls.map(([value]) => value)).toEqual([
    UPDATE_CONFIG.DEFAULT_SERVER, customServer, customServer,
  ]);
});

it('does not expose malformed credential-bearing input in display errors', () => {
  expect(extractDisplayUrl('invalid user:private-password@')).toBe('无效的服务器地址');
  expect(extractDisplayUrl(customServer)).toBe('https://other.invalid');
});
