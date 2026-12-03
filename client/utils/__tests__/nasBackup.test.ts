import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import { APK_UPDATE_ROUTES } from '../apkUpdateRoutes';
import { exportDatabaseFile } from '../database';
import { createRealtimeDatabaseBackupToNas, uploadDatabaseBackupToNas } from '../nasBackup';
import { readSnapshotNasPreference } from '../sqliteSnapshot';
import { getUpdateServer } from '../update';

jest.mock('@/constants/config', () => ({ UPDATE_CONFIG: { DEFAULT_SERVER: '' } }));
jest.mock('../database', () => ({ ensureDatabaseConnectionReady: jest.fn(), exportDatabaseFile: jest.fn() }));
jest.mock('../scanQueue', () => ({ scanQueue: { flushPendingWrites: async () => ({ failed: 0 }) } }));
jest.mock('../update', () => ({ getUpdateServer: jest.fn(), base64Encode: (value: string) => Buffer.from(value).toString('base64') }));
jest.mock('../sqliteSnapshot', () => ({ readSnapshotNasPreference: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({ uploadAsync: jest.fn(), FileSystemUploadType: { BINARY_CONTENT: 0 } }));
jest.mock('@react-native-async-storage/async-storage', () => ({ setItem: jest.fn() }));

const { primaryBaseUrl: direct, fallbackBaseUrl: relay } = APK_UPDATE_ROUTES;
const localFile = 'file:///private/snapshot.db';
const read = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const upload = jest.mocked(FileSystem.uploadAsync);
const head = (status: number) => ({ status, ok: status >= 200 && status < 300 }) as Response;
const put = (status: number) => ({ status, body: '', headers: {}, mimeType: null });
const originalFetch = globalThis.fetch;
const configured = (base: string) => base.replace('https://', 'https://worker:p%2Bword@');
const uploadCalls = () => upload.mock.calls.map(([url]) => url);
const snapshotPreference = jest.mocked(readSnapshotNasPreference);
const livePreference = jest.mocked(getUpdateServer);
const configureBoth = (url: string) => {
  snapshotPreference.mockResolvedValue(url);
  livePreference.mockResolvedValue(url);
};

beforeEach(() => {
  jest.resetAllMocks();
  globalThis.fetch = read;
  read.mockResolvedValue(head(404));
  upload.mockResolvedValue(put(201));
  configureBoth(configured(relay));
  jest.mocked(exportDatabaseFile).mockResolvedValue({ success: true, filePath: localFile });
});
afterEach(() => { globalThis.fetch = originalFetch; });

it.each([direct, relay])('uses direct first for the configured NAS %s and shares only its credentials', async base => {
  configureBoth(configured(base) + '/');
  const result = await uploadDatabaseBackupToNas(localFile);
  const target = direct + '/backup/' + encodeURIComponent(result.fileName);
  const authorization = 'Basic ' + Buffer.from('worker:p+word').toString('base64');
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(target, expect.objectContaining({ method: 'HEAD', headers: { Authorization: authorization } }));
  expect(uploadCalls()).toEqual([target]);
  expect(upload).toHaveBeenCalledWith(target, localFile, expect.objectContaining({
    httpMethod: 'PUT', headers: expect.objectContaining({ Authorization: authorization, 'If-None-Match': '*' }),
  }));
  expect(result.remoteUrl).toBe(target);
});

it('switches after a direct DNS failure and records only the confirmed relay upload for installation', async () => {
  read.mockRejectedValueOnce(new Error('java.net.UnknownHostException'));
  const result = await createRealtimeDatabaseBackupToNas({ source: 'online-update' });
  expect(read.mock.calls.map(([url]) => new URL(String(url)).host)).toEqual([new URL(direct).host, new URL(relay).host]);
  expect(uploadCalls()).toEqual([result.remoteUrl]);
  expect(result.remoteUrl.startsWith(relay + '/backup/')).toBe(true);
  expect(exportDatabaseFile).toHaveBeenCalledTimes(1);
  expect(AsyncStorage.setItem).toHaveBeenCalledTimes(1);
  expect(JSON.parse(jest.mocked(AsyncStorage.setItem).mock.calls[0][1])).toMatchObject({ remoteUrl: result.remoteUrl, source: 'online-update' });
});

it('rechecks the same sequence on the relay following an interrupted PUT and preserves existing files', async () => {
  // Direct found 01 occupied. Its PUT of 02 lost the acknowledgement. The relay
  // sees 02 present, and a concurrent creator wins the conditional PUT of 03.
  read.mockResolvedValueOnce(head(200)).mockResolvedValueOnce(head(404)).mockResolvedValueOnce(head(200));
  upload.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce(put(412));
  const result = await createRealtimeDatabaseBackupToNas();
  expect(uploadCalls().map(url => [new URL(url).host, url.slice(-5)])).toEqual([
    [new URL(direct).host, '02.db'], [new URL(relay).host, '03.db'], [new URL(relay).host, '04.db'],
  ]);
  expect(read.mock.calls[2][0]).toBe(uploadCalls()[0].replace(direct, relay));
  expect(upload.mock.calls.every(([, uri, options]) => uri === localFile && options?.headers?.['If-None-Match'] === '*')).toBe(true);
  expect(result.fileName.endsWith('_04.db')).toBe(true);
  expect(exportDatabaseFile).toHaveBeenCalledTimes(1);
});

it('still tries a conditional PUT on a WebDAV server that disallows HEAD', async () => {
  read.mockResolvedValueOnce(head(405));
  await uploadDatabaseBackupToNas(localFile);
  expect(uploadCalls()).toHaveLength(1);
  expect(upload.mock.calls[0][2]?.headers?.['If-None-Match']).toBe('*');
});

it('reports both failures in Chinese without leaking URLs or recording success', async () => {
  upload.mockRejectedValueOnce(new Error('UnknownHostException ' + configured(direct)));
  read.mockResolvedValueOnce(head(404)).mockResolvedValueOnce(head(401));
  await expect(uploadDatabaseBackupToNas(localFile)).rejects.toThrow(/^直连：域名解析失败；飞牛中转：账号认证失败（HTTP 401）$/);
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

it.each(['https://nas.example/custom', direct + '/other', direct + '?token=private',
  direct.replace('5006', '8443'), relay.replace('https:', 'http:')])('keeps the custom destination %s isolated even on failure', async base => {
  configureBoth(configured(base));
  read.mockRejectedValue(new TypeError('Failed to fetch'));
  await expect(uploadDatabaseBackupToNas(localFile)).rejects.toThrow(/^自定义 NAS：连接失败或传输中断$/);
  expect(read).toHaveBeenCalledTimes(1);
  const request = new URL(String(read.mock.calls[0][0]));
  expect(request.origin).toBe(new URL(base).origin);
  expect(request.pathname.startsWith(new URL(base).pathname + '/backup/')).toBe(true);
  expect(request.search).toBe(new URL(base).search);
  expect(request.username).toBe('');
  expect(upload).not.toHaveBeenCalled();
});

it('requires a completed WebDAV creation instead of treating an HTTP 202 as a completed backup', async () => {
  upload.mockResolvedValue(put(202));
  await expect(uploadDatabaseBackupToNas(localFile)).rejects.toThrow(/直连：.*202.*飞牛中转：.*202/);
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});

it('refuses to upload a snapshot to a NAS configured after the snapshot was made', async () => {
  livePreference.mockResolvedValue('https://new-nas.example.invalid/custom');
  await expect(uploadDatabaseBackupToNas(localFile)).rejects.toThrow('NAS 备份地址已更改');
  expect(snapshotPreference).toHaveBeenCalledWith(localFile);
  expect(read).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('rechecks the snapshot destination and credentials after checking the remote file name', async () => {
  livePreference.mockResolvedValueOnce(configured(relay));
  livePreference.mockResolvedValue(relay.replace('https://', 'https://worker:rotated@'));
  await expect(uploadDatabaseBackupToNas(localFile)).rejects.toThrow('NAS 备份地址已更改');
  expect(read).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
});
