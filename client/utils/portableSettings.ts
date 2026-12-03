import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { STORAGE_KEYS } from '@/constants/config';

export { PORTABLE_SETTINGS_MARKER } from '@/constants/config';
export const PORTABLE_SETTING_KEYS = [
  STORAGE_KEYS.SOUND_ENABLED,
  STORAGE_KEYS.OUTBOUND_ORDER_RULE,
  STORAGE_KEYS.OUTBOUND_WAREHOUSE_ORDER_RULES,
  STORAGE_KEYS.SYNC_CONFIG,
  STORAGE_KEYS.UPDATE_SERVER_URL,
  STORAGE_KEYS.GLOBAL_WAREHOUSE,
  STORAGE_KEYS.ORDERS_WAREHOUSE,
] as const;
export const PORTABLE_RELABEL_PREFIXES = ['relabel_job_v1:', 'relabel_records_v1:'] as const;

type PortableEntry = [key: string, value: string | null];
// The database initializes legacy values for this storage, so defer the reference until use.
const databaseStorage = () => require('./database') as typeof import('./database');

export const getPortableSetting = async (key: string): Promise<string | null> => {
  if (Platform.OS === 'web') return AsyncStorage.getItem(key);
  return databaseStorage().getSystemConfigValue(key);
};

export const setPortableSetting = async (key: string, value: string): Promise<void> => {
  if (Platform.OS === 'web') return AsyncStorage.setItem(key, value);
  return databaseStorage().setSystemConfigValue(key, value);
};

export const removePortableSetting = async (key: string): Promise<void> => {
  if (Platform.OS === 'web') return AsyncStorage.removeItem(key);
  return databaseStorage().removeSystemConfigValue(key);
};

export const getPortableEntries = async (keys: string[]): Promise<PortableEntry[]> => {
  if (!keys.length) return [];
  if (Platform.OS === 'web') return [...await AsyncStorage.multiGet(keys)];
  return databaseStorage().getSystemConfigEntries(keys);
};

export const listPortableEntries = async (prefix: string): Promise<[string, string][]> => {
  if (Platform.OS === 'web') {
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
    return (await getPortableEntries(keys)).filter((entry): entry is [string, string] => entry[1] !== null);
  }
  return databaseStorage().listSystemConfigEntries(prefix);
};

export const changePortableEntries = async (entries: PortableEntry[]): Promise<void> => {
  if (!entries.length) return;
  if (Platform.OS === 'web') {
    const writes = entries.filter((entry): entry is [string, string] => entry[1] !== null);
    const removals = entries.filter(([, value]) => value === null).map(([key]) => key);
    if (writes.length) await AsyncStorage.multiSet(writes);
    if (removals.length) await AsyncStorage.multiRemove(removals);
    return;
  }
  return databaseStorage().changeSystemConfigEntries(entries);
};
