import AsyncStorage from '@react-native-async-storage/async-storage';

type Entry = [string, string | null];

/** Component tests can keep their existing storage failure injections. */
export const portableSettingsFixture = {
  getPortableSetting: (key: string) => AsyncStorage.getItem(key),
  setPortableSetting: (key: string, value: string) => AsyncStorage.setItem(key, value),
  removePortableSetting: (key: string) => AsyncStorage.removeItem(key),
  getPortableEntries: async (keys: string[]): Promise<Entry[]> =>
    keys.length === 1 ? [[keys[0], await AsyncStorage.getItem(keys[0])]] : [...await AsyncStorage.multiGet(keys)],
  listPortableEntries: async (prefix: string): Promise<[string, string][]> => {
    const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
    const entries = await AsyncStorage.multiGet(keys);
    return entries.filter((entry): entry is [string, string] => entry[1] !== null);
  },
  changePortableEntries: async (entries: Entry[]) => {
    if (entries.length === 1) {
      const [[key, value]] = entries;
      if (value === null) await AsyncStorage.removeItem(key);
      else await AsyncStorage.setItem(key, value);
      return;
    }
    const writes = entries.filter((entry): entry is [string, string] => entry[1] !== null);
    const removals = entries.filter(([, value]) => value === null).map(([key]) => key);
    if (writes.length) await AsyncStorage.multiSet(writes);
    if (removals.length) await AsyncStorage.multiRemove(removals);
  },
};
