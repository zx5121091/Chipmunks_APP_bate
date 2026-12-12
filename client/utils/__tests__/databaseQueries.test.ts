jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);

import { Platform } from 'react-native';
import { logger } from '../logger';

it('preserves binding lookups and warehouse-scoped SQL aggregates in the web database', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    await database.addInventoryBinding({ scan_model: 'Test Model', inventory_code: 'PN-BASE' });
    await database.addInventoryBinding({ scan_model: 'Test Model', version: 'V2', inventory_code: 'PN-V2' });
    expect(await database.getInventoryCodeByModel('test model', 'v2')).toBe('PN-V2');
    expect(await database.getInventoryCodeByModel('Test Model')).toBe('PN-BASE');
    expect(await database.getExactInventoryCodeByModelVersion('test model', 'v2')).toBe('PN-V2');
    expect(await database.getExactInventoryCodeByModelVersion('Test Model', 'missing')).toBeNull();
    expect(await database.getInventoryCodeByModel('Missing Model')).toBeNull();
    const bindings = await database.getInventoryBindingsPage({ keyword: 'Test Model' });
    expect(bindings.total).toBe(2);
    expect(bindings.items.map(item => item.scan_model)).toEqual(['Test Model', 'Test Model']);
    await expect(database.addInventoryBinding({
      scan_model: 'test model', version: 'v2', inventory_code: 'PN-DUPLICATE',
    })).rejects.toThrow();

    for (const [warehouse, quantity, version] of [['W1', 100, ''], ['W1', 200, 'V2'], ['W2', 900, '']] as const) {
      await database.addInboundRecord({
        inbound_no: 'TEST-IN-001', warehouse_id: warehouse, warehouse_name: warehouse,
        inventory_code: version ? 'PN-V2' : 'PN-BASE', scan_model: 'Test Model',
        batch: 'LOT-1', quantity, version, in_date: '2026-09-05',
      });
    }
    expect(await database.getInboundDocumentSummaries('W1')).toEqual([
      expect.objectContaining({ warehouse_id: 'W1', record_count: 2, model_count: 2, total_quantity: 300 }),
    ]);
    expect(await database.getInboundDocumentSummaries('W2')).toEqual([
      expect.objectContaining({ warehouse_id: 'W2', record_count: 1, model_count: 1, total_quantity: 900 }),
    ]);
    expect(await database.getInboundDocumentSummaries('UNKNOWN')).toEqual([]);
    const first = await database.getInboundArchiveSnapshot('TEST-IN-001', 'W1', '');
    const second = await database.getInboundArchiveSnapshot('TEST-IN-001', 'W2', '');
    expect(first?.archive.inboundArchiveRevision).toBe(2);
    expect(second?.archive.inboundArchiveRevision).toBe(1);
    expect(first?.archive.inboundArchiveId).not.toBe(second?.archive.inboundArchiveId);
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('skips unchanged order propagation while keeping real customer changes and unpack quantities consistent', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    const warehouse = { id: 'OUT-W1', name: 'Outbound warehouse' };
    const material = {
      id: 'outbound-unpack-test', order_no: 'OUT-UPSERT-1', customer_name: 'Before',
      model: 'Model A', batch: 'B', quantity: 2500, inventory_code: 'A',
      package: '', version: '', productionDate: '', traceNo: '', sourceNo: '',
      warehouse_id: warehouse.id, warehouse_name: warehouse.name,
      operation_type: 'outbound' as const, raw_content: 'SAME-QR', scanned_at: new Date().toISOString(),
    };
    const unpack = await database.saveUnpackOperation({
      material, createMaterial: { material, customerName: 'Before', warehouse },
      shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: '',
    });
    expect(unpack.shippedRecord.new_quantity).toBe('1500');
    expect(unpack.remainingRecord.new_quantity).toBe('1000');
    expect(await database.checkMaterialExists(material.order_no, material.model, material.batch, undefined, '', '2500', warehouse.id))
      .toEqual({ material: null, isUnpacked: false, canRescan: false });
    log.mockClear();
    await database.upsertOrder(material.order_no, 'Before', warehouse);
    const updates = () => log.mock.calls.filter(([tag, sql]) => tag === '[MockDB] runAsync:' && typeof sql === 'string' && sql.startsWith('UPDATE '));
    expect(updates()).toHaveLength(0);
    await database.upsertOrder(material.order_no, 'After', warehouse);
    expect(updates()).toHaveLength(3);
    expect((await database.getMaterialsByOrder(material.order_no, warehouse.id))[0])
      .toMatchObject({ customer_name: 'After', quantity: 1500, remaining_quantity: '1000' });
    expect((await database.getOrder(material.order_no, warehouse.id))?.customer_name).toBe('After');
    expect(await database.findOutboundOrderWarehouseConflict(material.order_no, warehouse.id, 'wuxi-duneng')).toBeNull();
    expect(await database.findOutboundOrderWarehouseConflict(material.order_no, 'OUT-W2', 'wuxi-duneng'))
      .toEqual({ warehouse_id: warehouse.id, warehouse_name: warehouse.name });
  } finally {
    log.mockRestore();
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('enforces inbound batch trace checks and idempotency while allowing identical no-trace packages', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    const record = {
      id: 'inbound-batch-1', inbound_no: 'INBOUND-BATCH', warehouse_id: 'BATCH-W1',
      warehouse_name: 'Batch warehouse', inventory_code: 'A', scan_model: 'Model A',
      batch: 'LOT', quantity: 100, in_date: '2026-09-06', traceNo: '',
    };
    const records = [record, { ...record, id: 'inbound-batch-2' }];
    expect(await database.addInboundRecordsBatch(records)).toHaveLength(2);
    expect(await database.addInboundRecordsBatch(records)).toHaveLength(2);
    expect(await database.getInboundRecordsByNo(record.inbound_no)).toHaveLength(2);
    await expect(database.addInboundRecordsBatch([{ ...record, quantity: 200 }])).rejects.toThrow('不同入库内容');
    await expect(database.addInboundRecordsBatch([
      { ...record, id: 'trace-1', traceNo: 'SAME' },
      { ...record, id: 'trace-2', traceNo: ' SAME ' },
    ])).rejects.toThrow('重复追踪码');
    await database.addInboundRecordsBatch([{ ...record, id: 'trace-1', traceNo: 'SAME' }]);
    expect(await database.checkInboundTraceNoExists(' same ')).toBe(true);
    expect(await database.checkInboundTraceNoExists('UNUSED')).toBe(false);
    await expect(database.addInboundRecord({ ...record, id: 'other-single', inbound_no: 'OTHER',
      warehouse_id: 'BATCH-W2', traceNo: ' same ' })).rejects.toThrow('已入库');
    await expect(database.addInboundRecordsBatch([{ ...record, id: 'trace-2', traceNo: 'SAME' }]))
      .rejects.toThrow('追踪码已入库');
  } finally {
    log.mockRestore();
    error.mockRestore();
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('searches the original and split trace numbers in the web preview database', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const log = jest.spyOn(logger, 'log').mockImplementation(() => undefined);
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    const warehouse = { id: 'WEB-TRACE-WAREHOUSE', name: 'Web trace warehouse' };
    const material = {
      id: 'WEB-TRACE-MATERIAL', order_no: 'WEB-TRACE-ORDER', customer_name: '', model: 'Web Model', batch: 'Web Lot',
      quantity: 300, package: '', version: '', productionDate: '', traceNo: 'WEB-TRACE-ORIGINAL', sourceNo: 'WEB-BOX',
      warehouse_id: warehouse.id, warehouse_name: warehouse.name, operation_type: 'outbound' as const,
      raw_content: 'WEB-TRACE-ORIGINAL', scanned_at: new Date().toISOString(),
    };
    const split = await database.saveUnpackOperation({ material, createMaterial: { material, warehouse },
      shippedQuantity: 100, remainingQuantity: 200 });
    expect(split.shippedRecord.new_traceNo).toBe('WEB-TRACE-ORIGINAL-1');
    expect(split.remainingRecord.new_traceNo).toBe('WEB-TRACE-ORIGINAL-2');
    const [order] = await database.getQueryFilteredOrders({
      searchType: 'trace', searchText: 'trace-original', warehouseId: warehouse.id,
    });
    expect(order.order_no).toBe(material.order_no);
    expect(order.traceMatches?.map(match => match.traceNo).sort()).toEqual([
      'WEB-TRACE-ORIGINAL', 'WEB-TRACE-ORIGINAL-1', 'WEB-TRACE-ORIGINAL-2',
    ]);
    expect(await database.getQueryFilteredOrders({ searchType: 'trace', searchText: 'WEB-BOX' })).toEqual([]);
  } finally {
    log.mockRestore();
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('matches a complete batch number in the web preview and scopes it by warehouse', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    const orderNo = 'IO-WEB-BATCH-EXACT';
    for (const [id, batch] of [['WEB-BATCH-A', '  Web-Batch-12  '], ['WEB-BATCH-B', 'Web-Batch-120']] as const) {
      const warehouse = { id, name: id };
      await database.addMaterialWithOrder({
        id, order_no: orderNo, customer_name: '', model: 'Web Model', batch, quantity: 300,
        package: '', version: '', productionDate: '', traceNo: id, sourceNo: '', raw_content: id,
        warehouse_id: id, warehouse_name: id, operation_type: 'outbound', scanned_at: new Date().toISOString(),
      }, '', warehouse);
    }
    const search = (searchText: string, warehouseId?: string) =>
      database.getQueryFilteredOrders({ searchType: 'batch', searchText, warehouseId });
    expect(await search(' web-batch-12 ')).toEqual([
      expect.objectContaining({ order_no: orderNo, warehouse_id: 'WEB-BATCH-A' }),
    ]);
    expect(await search('web-batch-12', 'WEB-BATCH-B')).toEqual([]);
    expect(await search('web-batch-1')).toEqual([]);
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('resolves historical web records against secondary versions without replacing captured inventory codes', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    await database.addInventoryBinding({
      scan_model: 'WEB VERSIONED', versions: ['V1', 'V2'], inventory_code: 'IC.VERSIONED',
    });
    const warehouse = { id: 'WEB-VERSION-W', name: 'Web warehouse' };
    const orderNo = 'WEB-VERSION-ORDER';
    for (const [id, inventoryCode] of [['WEB-VERSION-LEGACY', undefined], ['WEB-VERSION-CAPTURED', 'IC.CAPTURED']] as const) {
      await database.addMaterialWithOrder({
        id, order_no: orderNo, customer_name: '', model: 'web versioned', batch: 'B', quantity: 10,
        package: '', version: ' v2 ', productionDate: '', traceNo: id, sourceNo: '', raw_content: id,
        warehouse_id: warehouse.id, warehouse_name: warehouse.name, operation_type: 'outbound',
        scanned_at: new Date().toISOString(), inventory_code: inventoryCode,
      }, '', warehouse);
    }
    const records = await database.getMaterialsByOrder(orderNo, warehouse.id);
    expect(records.map(({ id, inventory_code }) => [id, inventory_code])).toEqual(expect.arrayContaining([
      ['WEB-VERSION-LEGACY', 'IC.VERSIONED'],
      ['WEB-VERSION-CAPTURED', 'IC.CAPTURED'],
    ]));
    expect(records).toHaveLength(2);
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});

it('checks the latest shipment when a returned trace was sent to a different customer in Web preview', async () => {
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  try {
    const database: typeof import('../database') = require('../database');
    await database.initDatabase();
    const warehouse = { id: 'WEB-RETURN-W', name: 'Return warehouse' };
    const source = {
      id: 'WEB-RETURN-SOURCE', order_no: 'WEB-RETURN-SOURCE', customer_name: '客户 A',
      model: 'WEB RETURN MODEL', inventory_code: 'IC.WEB.RETURN', batch: 'WEB RETURN LOT',
      quantity: 100, traceNo: 'WEB-RETURN-CYCLE-TRACE', warehouse_id: warehouse.id,
      warehouse_name: warehouse.name, operation_type: 'outbound' as const,
      raw_content: 'WEB RETURN MODEL/WEB RETURN LOT/100/WEB-RETURN-CYCLE-TRACE',
    };
    await database.addMaterialWithOrder(source, source.customer_name, warehouse);
    await database.saveSalesReturnWithOrder({
      material: { ...source, id: 'WEB-RETURN', order_no: 'WEB-RETURN' },
      requiredQuantity: 100,
    });
    await database.addMaterialWithOrder({
      ...source, id: 'WEB-RESALE', order_no: 'WEB-RESALE', customer_name: '客户 B',
    }, '客户 B', warehouse);
    const lookup = { traceNo: source.traceNo.toLowerCase(), inventoryCode: source.inventory_code };
    await expect(database.checkSalesReturnSource({ ...lookup, customerName: '客户 A' }))
      .rejects.toThrow('对应客户 客户 B');
    await expect(database.checkSalesReturnSource({ ...lookup, customerName: '客户 B' }))
      .resolves.toMatchObject({ kind: 'trace_matched' });
    const pack = { ...source, id: 'WEB-RETURN-SPLIT', order_no: 'WEB-RETURN-SPLIT', traceNo: 'WEB-BOX' };
    const split = await database.saveUnpackOperation({ material: pack,
      createMaterial: { material: pack, customerName: pack.customer_name, warehouse },
      shippedQuantity: 40, remainingQuantity: 60 });
    const splitLookup = { inventoryCode: pack.inventory_code, customerName: pack.customer_name };
    await expect(database.checkSalesReturnSource({ ...splitLookup, traceNo: split.remainingRecord.new_traceNo }))
      .rejects.toThrow('余料标签');
    await expect(database.checkSalesReturnSource({ ...splitLookup, traceNo: split.shippedRecord.new_traceNo }))
      .resolves.toMatchObject({ kind: 'trace_matched' });
  } finally {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  }
});
