import { STORAGE_KEYS } from '@/constants/config';
import { getPortableSetting } from '../portableSettings';
import { loadStoredSyncConfig, parseStoredSyncConfig } from '../syncConfig';

jest.mock('../portableSettings', () => ({ getPortableSetting: jest.fn() }));

it.each([null, ''])('distinguishes missing settings (%j) from unreadable settings', raw => {
  expect(parseStoredSyncConfig(raw)).toEqual({ status: 'missing', config: null });
});

it.each(['{bad', 'null', '[]', '{"ip":"pc"}', '{"ip":"pc","port":8080}'])(
  'does not assume a destination or port for an incomplete record (%s)', raw => {
    expect(parseStoredSyncConfig(raw)).toMatchObject({ status: 'invalid', config: null, reason: 'format' });
  },
);

it.each([
  { ip: 'http://pc', port: '8080' },
  { ip: 'pc', port: '0' },
  { ip: 'pc', port: '65536' },
  { ip: 'pc', port: '8080', pairingKey: 'bad\nkey' },
  { ip: 'pc', port: '8080', pairingKey: false },
])('never weakens a malformed config to an unpaired connection (%j)', record => {
  expect(parseStoredSyncConfig(JSON.stringify(record))).toMatchObject({ status: 'invalid', config: null });
});

it('reads fresh settings, accepts a blank port and preserves the pairing key without carrying it to the next PC', async () => {
  jest.mocked(getPortableSetting)
    .mockResolvedValueOnce(JSON.stringify({ ip: ' host-a ', port: ' ', pairingKey: ' test-key ' }))
    .mockResolvedValueOnce(JSON.stringify({ ip: 'host-b', port: '8081' }));
  await expect(loadStoredSyncConfig()).resolves.toEqual({
    status: 'ready', config: { ip: 'host-a', port: '8080', pairingKey: 'test-key' },
  });
  await expect(loadStoredSyncConfig()).resolves.toEqual({ status: 'ready', config: { ip: 'host-b', port: '8081' } });
  expect(getPortableSetting).toHaveBeenCalledWith(STORAGE_KEYS.SYNC_CONFIG);
});

it('keeps storage failures separate from no configuration', async () => {
  const error = new Error('storage unavailable');
  jest.mocked(getPortableSetting).mockRejectedValueOnce(error);
  await expect(loadStoredSyncConfig()).rejects.toBe(error);
});
