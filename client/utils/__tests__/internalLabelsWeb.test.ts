import { Platform } from 'react-native';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

it('keeps scoped lookups, short numbers and deletion protection in the Web preview', async () => {
  const original = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const database: typeof import('../database') = require('../database');
    const labels: typeof import('../internalLabels') = require('../internalLabels');
    const accountKey = 'shanghai-chipmunk';
    const [one, two] = await labels.createInternalLabelTasks({
      accountKey, warehouseName: '无锡总仓', warehouseCode: '001', inventoryCode: 'WEB.123',
      inventoryName: '电阻', specification: '0402', quantity: 20,
    }, [10, 10]);
    await database.storeInternalLabelPrintTask({ ...one, status: 'submitted' });
    const { items } = await database.getInternalLabelsPage(accountKey, '电阻');
    expect(items).toHaveLength(2);
    expect(items[0].label.packageId).toBe(two.internalPackageId);
    expect((await database.getInternalLabelsPage('wuxi-duneng', '0402')).items).toHaveLength(0);
    await expect(database.voidInternalLabels(accountKey, [items[1].label, items[0].label])).rejects.toThrow('待打印');
    expect((await database.getInternalLabelsPage(accountKey, '#' + one.internalPackageId!.slice(-6))).items).toHaveLength(1);
    await database.voidInternalLabels(accountKey, [items[1].label]);
    await expect(database.requireActiveInternalLabel(one.sourceQr)).rejects.toThrow('作废');
    expect((await database.getInternalLabelsPage(accountKey, 'web.123')).items).toHaveLength(1);
  } finally {
    if (original) Object.defineProperty(Platform, 'OS', original);
  }
});
