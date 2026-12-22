import { createRequire } from 'node:module';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';
import { buildUnpackLabelSheet } from '../labelExport';
import { buildPackageKey, getPackageMatchKey } from '../packageRecognition';
import { recordDeletionDetail } from '../recordDeletionDetail';
import { internalLabelPackageKey, parseInternalLabel } from '../internalLabelCode';
import { inboundSyncContentVersion } from '../inboundExport';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: async () => mockAdapter }));
const { DatabaseSync } = createRequire(__filename)('node:sqlite') as typeof import('node:sqlite');
const sqlite = new DatabaseSync(':memory:');
const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS');
let mockMigrationFailureId = '';
let mockOrderWriteFailureId = '';
let mockOutboxWriteFailure = false;
let mockFailAfterCommit = false;
let mockBeforeWriteTransaction: (() => void) | undefined;
let mockSupplierAssignmentFailure = false;
let mockFailAfterWrite: ((sql: string, params: string[]) => boolean) | undefined;
const mockAdapter = {
  closeAsync: async () => { /* Keep the in-memory fixture alive across simulated app restarts. */ },
  execAsync: async (sql: string) => {
    if (sql === 'BEGIN IMMEDIATE TRANSACTION') {
      const beforeTransaction = mockBeforeWriteTransaction;
      mockBeforeWriteTransaction = undefined;
      beforeTransaction?.();
    }
    sqlite.exec(sql);
    if (sql === 'COMMIT' && mockFailAfterCommit) {
      mockFailAfterCommit = false;
      throw new Error('Simulated lost response after COMMIT');
    }
  },
  getAllAsync: async <T,>(sql: string, params: string[] = []) => sqlite.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: string[] = []) => (sqlite.prepare(sql).get(...params) || null) as T | null,
  runAsync: async (sql: string, params: string[] = []) => {
    if (mockSupplierAssignmentFailure && /UPDATE (?:\[物料绑定\]|inventory_bindings) SET supplier = \?/i.test(sql)) {
      throw new Error('Simulated supplier assignment failure');
    }
    if (mockOutboxWriteFailure && sql.includes('INSERT OR IGNORE INTO [拆包打印任务]')) {
      throw new Error('Simulated outbox write failure');
    }
    if (mockOrderWriteFailureId && sql.includes('SET display_order =') && params.at(-1) === mockOrderWriteFailureId) {
      throw new Error('Simulated order write failure');
    }
    if (mockMigrationFailureId && sql.includes('SET field_order =') && params.at(-1) === mockMigrationFailureId) {
      throw new Error('Simulated migration failure');
    }
    const result = sqlite.prepare(sql).run(...params);
    if (mockFailAfterWrite?.(sql, params)) {
      mockFailAfterWrite = undefined;
      throw new Error('database is locked');
    }
    return { changes: Number(result.changes), lastInsertRowId: Number(result.lastInsertRowid) };
  },
};
let database: typeof import('../database');
const account = 'shanghai-chipmunk';
const warehouse = { id: 'BATCH-W', name: '无锡总仓' };
const common = { warehouse_id: warehouse.id, warehouse_name: warehouse.name, erp_account_key: account,
  inventory_code: 'TEST-BATCH', batch: 'LOT-A', quantity: 2500 };
const receipt = { ...common, id: 'RECEIPT', inbound_no: 'II-TEST', scan_model: 'DEMO', in_date: '2026-09-10', traceNo: 'T-ORIGINAL' };
const material = { ...common, id: 'OUT', order_no: 'IO-2026-09-10-01', model: 'DEMO', traceNo: 'T-ORIGINAL',
  operation_type: 'outbound' as const, raw_content: 'DEMO/LOT-A/2500/T-ORIGINAL', scanned_at: '2026-09-10T01:00:00Z' };

const retiredPlaceholderTables = () => sqlite.prepare(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('规则占位字段', 'custom_fields') ORDER BY name",
).all();
const createLegacyPlaceholderTables = () => {
  for (const table of ['规则占位字段', 'custom_fields']) {
    sqlite.exec(`CREATE TABLE IF NOT EXISTS [${table}] (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, required INTEGER DEFAULT 0,
      options TEXT, sort_order INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    sqlite.prepare(`INSERT OR REPLACE INTO [${table}]
      (id, name, type, required, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run('old', 'Legacy placeholder', 'text', 0, 1, 'created', 'updated');
  }
};

beforeAll(async () => {
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'android' });
  database = require('../database');
  await database.initDatabase();
});
afterAll(() => {
  sqlite.close();
  if (originalPlatform) Object.defineProperty(Platform, 'OS', originalPlatform);
});

it('identifies inbound and count details by package or the original scan time after saving', async () => {
  // Reopen a populated pre-scan-time schema. This suite uses SQLite :memory: only.
  const legacy = 'LEGACY-DETAIL-TIME';
  await database.addInboundRecord({ ...receipt, id: legacy, inbound_no: legacy, traceNo: '' });
  await database.addInventoryCheckRecord({ ...common, id: legacy, scan_model: 'M', check_no: legacy,
    check_type: 'whole', check_date: '2026-11-26' });
  sqlite.exec('ALTER TABLE [入库记录] DROP COLUMN scanned_at');
  sqlite.exec('ALTER TABLE [盘点记录] DROP COLUMN scanned_at');
  await database.reinitializeDatabase();
  const [[oldInbound], [oldCount]] = await Promise.all([
    database.getInboundRecordsByNo(legacy, warehouse.id), database.getInventoryCheckRecordsByNo(legacy, warehouse.id),
  ]);
  for (const row of [oldInbound, oldCount]) {
    expect(row).toMatchObject({ id: legacy, quantity: common.quantity, scanned_at: null });
    expect(recordDeletionDetail(row)).toContain('记录保存时间：');
  }
  const time = '2026-11-26T11:12:37.000Z';
  const id = 'DETAIL-TIME';
  await database.addInboundRecord({ ...receipt, id, inbound_no: id, traceNo: '', scanned_at: time });
  await database.addInventoryCheckRecord({ ...common, id, scan_model: 'M', check_no: id,
    check_type: 'whole', check_date: '2026-11-26', scanned_at: time });
  const [[inbound], [count]] = await Promise.all([
    database.getInboundRecordsByNo(id, warehouse.id), database.getInventoryCheckRecordsByNo(id, warehouse.id),
  ]);
  for (const row of [inbound, count]) {
    expect(row.scanned_at).toBe(time);
    expect(recordDeletionDetail(row)).toMatch(/扫码时间：.*:37\n记录编号：DETAIL-TIME/);
    expect(recordDeletionDetail({ ...row, traceNo: 'T', sourceNo: 'BOX' })).toBe('追溯码：T');
    expect(recordDeletionDetail({ ...row, traceNo: '—', sourceNo: 'BOX' })).toBe('箱号：BOX');
    expect(recordDeletionDetail({ ...row, scanned_at: null })).toMatch(/^记录保存时间：/);
  }
});

it('initializes new databases without the retired placeholder definitions and still reports configuration counts', async () => {
  expect(retiredPlaceholderTables()).toEqual([]);
  const stats = await database.getConfigStats();
  expect(stats).toMatchObject({ customFields: 0, rules: expect.any(Number), warehouses: expect.any(Number) });
  expect(stats.rules).toBeGreaterThan(0);
  const backup = await database.exportBackupData();
  expect(backup.customFields).toEqual([]);
  expect(backup.stats?.customFields).toBe(0);
});

it('backfills indexed package identities and keeps direct SQLite writes and rollbacks in sync', async () => {
  const legacyKey = JSON.stringify(['OLD-RULE', [['sourceNo', 'MATCH-LEGACY']]]);
  const equivalentKey = JSON.stringify(['NEW-RULE', [['sourceNo', 'MATCH-LEGACY']]]);
  const internalKey = 'HLS:MATCH-INTERNAL';
  const lookup = (key: string) => sqlite.prepare(
    'SELECT id FROM [出库明细] WHERE match_package_key = ? ORDER BY rowid',
  ).all(getPackageMatchKey(key)).map(row => row.id);
  const ids = ['MATCH-OLD', 'MATCH-RAW', 'MATCH-NUMERIC', 'MATCH-SPLIT'];
  try {
    sqlite.exec(`
      DROP TRIGGER trg_materials_package_match_insert;
      DROP TRIGGER trg_materials_package_match_update;
      DROP INDEX idx_materials_match_package_key;
      ALTER TABLE [出库明细] DROP COLUMN match_package_key;
      DROP TRIGGER trg_unpack_records_package_match_insert;
      DROP TRIGGER trg_unpack_records_package_match_update;
      DROP INDEX idx_unpack_records_match_package_key;
      DROP INDEX idx_unpack_records_match_parent_package_key;
      DROP INDEX idx_unpack_records_match_root_package_key;
      ALTER TABLE [拆包记录] DROP COLUMN match_package_key;
      ALTER TABLE [拆包记录] DROP COLUMN match_parent_package_key;
      ALTER TABLE [拆包记录] DROP COLUMN match_root_package_key;
    `);
    const insert = sqlite.prepare('INSERT INTO [出库明细] (id, model, scanned_at, package_key) VALUES (?, ?, ?, ?)');
    for (const [id, key] of [[ids[0], legacyKey], [ids[1], internalKey], [ids[2], '["NUMERIC",7]']]) {
      insert.run(id, 'M', '2026-11-26T09:00:00Z', key);
    }
    sqlite.prepare(`INSERT INTO [拆包记录] (id, original_material_id, order_no, model, original_quantity, new_quantity,
      pair_id, unpacked_at, created_at, updated_at, package_key, parent_package_key, root_package_key)
      VALUES (?, ?, 'MATCH-ORDER', 'M', '2', '1', 'MATCH-PAIR', 'TIME', 'TIME', 'TIME', ?, ?, ?)`)
      .run(ids[3], ids[0], internalKey, legacyKey, legacyKey);
    await database.reinitializeDatabase();
    const indexUsage = sqlite.prepare(`EXPLAIN QUERY PLAN SELECT * FROM [出库明细]
      WHERE match_package_key = ? AND (warehouse_id = ? OR warehouse_id IS NULL OR warehouse_id = '') LIMIT 1`)
      .all(getPackageMatchKey(equivalentKey), warehouse.id);
    expect(indexUsage).toContainEqual(expect.objectContaining({ detail: expect.stringContaining('idx_materials_match_package_key') }));
    const oldLookup = sqlite.prepare(`SELECT id FROM [出库明细]
      WHERE (CASE WHEN json_valid(package_key) THEN COALESCE(json_extract(package_key, '$[1]'), package_key)
        ELSE package_key END) = ? ORDER BY rowid`);
    for (const key of [legacyKey, equivalentKey, internalKey, 'MISSING', '7']) {
      expect(lookup(key)).toEqual(oldLookup.all(getPackageMatchKey(key)).map(row => row.id));
    }
    expect(lookup(equivalentKey)).toEqual([ids[0]]);
    expect(lookup(internalKey)).toEqual([ids[1]]);
    const preservedMaterial = await database.getMaterialById(ids[0]);
    expect(preservedMaterial).toMatchObject({ package_key: legacyKey });
    expect(preservedMaterial).not.toHaveProperty('match_package_key');
    expect(sqlite.prepare(`SELECT package_key, match_package_key, match_parent_package_key, match_root_package_key
      FROM [拆包记录] WHERE id = ?`).get(ids[3])).toMatchObject({
      package_key: internalKey, match_package_key: internalKey,
      match_parent_package_key: getPackageMatchKey(legacyKey), match_root_package_key: getPackageMatchKey(legacyKey),
    });

    sqlite.exec('BEGIN IMMEDIATE');
    try {
      sqlite.prepare('UPDATE [出库明细] SET package_key = ? WHERE id = ?').run('HLS:MATCH-NEW', ids[0]);
      expect(lookup('HLS:MATCH-NEW')).toEqual([ids[0]]);
      expect(lookup(legacyKey)).toEqual([]);
    } finally {
      sqlite.exec('ROLLBACK');
    }
    expect(lookup(equivalentKey)).toEqual([ids[0]]);
    insert.run('MATCH-INSERT', 'M', '2026-11-26T09:00:00Z', equivalentKey);
    expect(lookup(legacyKey)).toEqual([ids[0], 'MATCH-INSERT']);
    sqlite.prepare('UPDATE [出库明细] SET package_key = NULL WHERE id = ?').run('MATCH-INSERT');
    expect(lookup(legacyKey)).toEqual([ids[0]]);
  } finally {
    sqlite.prepare('DELETE FROM [拆包记录] WHERE id = ?').run(ids[3]);
    for (const id of [...ids, 'MATCH-INSERT']) {
      sqlite.prepare('DELETE FROM [出库明细] WHERE id = ?').run(id);
      sqlite.prepare('DELETE FROM [删除回收站] WHERE original_id = ?').run(id);
    }
  }
});

it('persists internal labels, checks their revision and keeps equal-quantity packs distinct across warehouses', async () => {
  const labels: typeof import('../internalLabels') = require('../internalLabels');
  const printing: typeof import('../labelReprint') = require('../labelReprint');
  const stock = { accountKey: account, warehouseName: warehouse.name, warehouseCode: '001',
    inventoryCode: 'RES.01120042.00', inventoryName: '贴片电阻', specification: '12KΩ,±1%,0402', quantity: 477 } as const;
  await expect(labels.createInternalLabelTasks(stock, [200, 200, 78])).rejects.toThrow('超出 ERP 现存量');
  const [first, second, third] = await labels.createInternalLabelTasks(stock, [200, 200, 77]);
  expect(new Set([first.internalPackageId, second.internalPackageId, third.internalPackageId]).size).toBe(3);
  expect(await labels.findExistingInternalLabelPackage(stock)).toBe(true);
  expect((await printing.prepareLabelReprint(first.sourceQr)).sourceQr).toBe(first.sourceQr);

  const correction = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(third.sourceQr), 70);
  expect(parseInternalLabel(correction.sourceQr)).toMatchObject({ packageId: third.internalPackageId, revision: 2, quantity: 70 });
  await expect(database.requireActiveInternalLabel(correction.sourceQr)).rejects.toThrow('尚未启用');
  expect((await database.requireActiveInternalLabel(third.sourceQr)).quantity).toBe(77);
  await database.storeInternalLabelPrintTask({ ...correction, status: 'submitted' });
  await labels.activateInternalLabelCorrection(correction);
  await expect(database.requireActiveInternalLabel(third.sourceQr)).rejects.toThrow('版本已失效');
  expect((await database.requireActiveInternalLabel(correction.sourceQr)).quantity).toBe(70);
  const canceled = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(correction.sourceQr), 71);
  await labels.cancelInternalLabelCorrection(canceled);
  const next = await printing.applyLabelQuantityCorrection(await printing.prepareLabelReprint(correction.sourceQr), 71);
  expect(parseInternalLabel(next.sourceQr).revision).toBe(4);
  await labels.cancelInternalLabelCorrection(next);

  const scan = (task: typeof first, id: string, workWarehouse = warehouse) => ({
    ...material, id, order_no: id, inventory_code: stock.inventoryCode, model: stock.inventoryName,
    raw_content: task.sourceQr, quantity: task.quantity, traceNo: '', batch: '',
    package_key: internalLabelPackageKey(task.internalPackageId!), warehouse_id: workWarehouse.id,
    warehouse_name: workWarehouse.name,
  });
  await database.addMaterialWithOrder(scan(first, 'HLS-OUT-1'), '客户 A', warehouse);
  const other = { id: 'HLS-OTHER-W', name: '其他仓' };
  await expect(database.addMaterialWithOrder(scan(first, 'HLS-OUT-2', other), '客户 B', other)).rejects.toThrow('已出库');
  await database.addMaterialWithOrder(scan(second, 'HLS-OUT-3', other), '客户 B', other);
  expect((await labels.loadInternalLabelTasks()).tasks.some(task => task.id === correction.id && task.internalActivated)).toBe(true);

  const packageKey = internalLabelPackageKey(third.internalPackageId!);
  const checkNo = 'HLS-COUNT-SPEC';
  await database.addInventoryCheckRecord({
    ...common, check_no: checkNo, check_type: 'whole', check_date: '2026-11-11',
    inventory_code: stock.inventoryCode, scan_model: stock.inventoryName, quantity: 70,
    package_key: packageKey, internalLabelQr: correction.sourceQr,
  });
  const counted = await database.getInventoryCheckRecordsByNo(checkNo, warehouse.id);
  expect(counted).toEqual([expect.objectContaining({ scan_model: stock.inventoryName, package_key: packageKey })]);
  expect(await database.getInternalLabelSpecifications(counted.map(row => row.package_key)))
    .toEqual(new Map([[packageKey, stock.specification]]));

  const configBackup = await database.exportBackupData();
  expect(JSON.stringify(configBackup)).not.toContain(third.internalPackageId);
  await expect(database.importBackupData(configBackup)).resolves.toMatchObject({ success: true });
  await expect(database.requireActiveInternalLabel(correction.sourceQr)).resolves.toMatchObject({ quantity: 70 });
  expect((await labels.loadInternalLabelTasks()).tasks.some(task => task.id === correction.id && task.internalActivated)).toBe(true);
});

it('restores good internal jobs independently and preserves unreadable rows byte for byte', async () => {
  const labels: typeof import('../internalLabels') = require('../internalLabels');
  const [valid] = await labels.createInternalLabelTasks({ accountKey: account, warehouseName: warehouse.name,
    warehouseCode: '001', inventoryCode: 'RES.01120042.01', inventoryName: '电阻', specification: '0402', quantity: 3 }, [3]);
  const insert = sqlite.prepare('INSERT INTO [内部标签打印任务] (id, task_json, created_at) VALUES (?, ?, ?)');
  const invalid: [string, string][] = [
    ['broken-json', '{'], ['null-job', 'null'], ['mismatched-job', JSON.stringify(valid)],
    ['broken-fields', JSON.stringify({ ...valid, id: 'broken-fields', record: { ...valid.record, specification: 12 } })],
  ];
  for (const [id, raw] of invalid) insert.run(id, raw, valid.createdAt);
  try {
    const { tasks, unreadableIds } = await labels.loadInternalLabelTasks();
    expect(tasks).toContainEqual(valid);
    expect(unreadableIds.sort()).toEqual(invalid.map(([id]) => id).sort());
    const read = sqlite.prepare('SELECT task_json FROM [内部标签打印任务] WHERE id = ?');
    for (const [id, raw] of invalid) expect(read.get(id)?.task_json).toBe(raw);
  } finally {
    for (const [id] of invalid) sqlite.prepare('DELETE FROM [内部标签打印任务] WHERE id = ?').run(id);
  }
});

it('keeps registered internal stock codes independent of ordinary bindings with the same name', async () => {
  const { createInternalLabelTasks }: typeof import('../internalLabels') = require('../internalLabels');
  const stock = { accountKey: account, warehouseName: warehouse.name, warehouseCode: '001',
    inventoryCode: 'IC.INTERNAL-BINDING', inventoryName: '隔离芯片绑定隔离测试', specification: 'SOIC16', quantity: 200 } as const;
  const [wholeTask, splitTask] = await createInternalLabelTasks(stock, [100, 100]);
  const makeScan = (id: string, task: typeof wholeTask) => ({
    ...material, id, order_no: id, customer_name: '客户 A', package: '', version: '', productionDate: '', sourceNo: '',
    inventory_code: stock.inventoryCode, model: stock.inventoryName, traceNo: '', batch: '', quantity: task.quantity,
    raw_content: task.sourceQr, package_key: internalLabelPackageKey(task.internalPackageId!),
  });
  const wholeScan = makeScan('HLS-BINDING-WHOLE', wholeTask);
  const splitScan = makeScan('HLS-BINDING-SPLIT', splitTask);
  const ordinary = { ...material, id: 'HLS-BINDING-ORDINARY', order_no: 'HLS-BINDING-ORDINARY',
    model: stock.inventoryName, version: '', inventory_code: '', traceNo: 'HLS-BINDING-ORDINARY-TRACE' };
  await database.addMaterialWithOrder(ordinary, '客户 A', warehouse);
  await database.addMaterialWithOrder(wholeScan, '客户 A', warehouse);
  const returned = { ...wholeScan, id: 'HLS-BINDING-RETURN', order_no: 'HLS-BINDING-RETURN' };
  await database.saveSalesReturnWithOrder({ material: returned, requiredQuantity: 100 });
  const split = await database.saveUnpackOperation({ material: splitScan,
    createMaterial: { material: splitScan, customerName: '客户 A', warehouse }, shippedQuantity: 60,
    remainingQuantity: 40, newTraceNo: '', operationId: 'HLS-BINDING-PAIR' });
  await database.addInventoryCheckRecord({ ...common, check_no: 'HLS-BINDING-COUNT', check_type: 'whole',
    check_date: '2026-11-11', scan_model: stock.inventoryName, inventory_code: stock.inventoryCode,
    quantity: 40, package_key: split.remainingRecord.package_key, internalLabelQr: split.remainingRecord.source_qr! });

  const bindingId = await database.addInventoryBinding({ scan_model: stock.inventoryName, version: '', inventory_code: 'ORDINARY-A' });
  expect((await database.getMaterial(ordinary.id))?.inventory_code).toBe('ORDINARY-A');
  await database.updateInventoryBinding(bindingId, { inventory_code: 'ORDINARY-B' });
  expect((await database.getMaterial(ordinary.id))?.inventory_code).toBe('ORDINARY-B');

  const assertInternalCodes = async () => {
    expect((await database.getMaterial(wholeScan.id))?.inventory_code).toBe(stock.inventoryCode);
    expect((await database.getMaterial(splitScan.id))?.inventory_code).toBe(stock.inventoryCode);
    expect((await database.getSalesReturnById(returned.id))?.inventory_code).toBe(stock.inventoryCode);
    expect((await database.getMaterialsByOrder(wholeScan.order_no, warehouse.id))[0]?.inventory_code).toBe(stock.inventoryCode);
    const labelRecords = await database.getUnpackPrintTaskRecords(split.pairId);
    expect(labelRecords.map(record => record.inventory_code)).toEqual([stock.inventoryCode, stock.inventoryCode]);
    const count = await database.getInventoryCheckRecordsByNo('HLS-BINDING-COUNT', warehouse.id);
    expect(count[0]?.inventory_code).toBe(stock.inventoryCode);
    expect((await database.getOutboundExportRows(warehouse.id)).find(row => row.order_no === wholeScan.order_no))
      .toMatchObject({ inventory_code: stock.inventoryCode, model: stock.specification });
  };
  await assertInternalCodes();
  await database.deleteInventoryBinding(bindingId);
  expect((await database.getMaterial(ordinary.id))?.inventory_code).toBe('ORDINARY-B');
  await assertInternalCodes();
});

it('accepts a registered internal return with no local shipment as unknown history', async () => {
  const { createInternalLabelTasks }: typeof import('../internalLabels') = require('../internalLabels');
  const stock = { accountKey: account, warehouseName: warehouse.name, warehouseCode: '001',
    inventoryCode: 'IC.INTERNAL-UNKNOWN-RETURN', inventoryName: '未知来源内标', specification: 'SOIC8', quantity: 100 } as const;
  const [task] = await createInternalLabelTasks(stock, [100]);
  const scan = { ...material, id: 'HLS-UNKNOWN-RETURN', order_no: 'HLS-UNKNOWN-RETURN', customer_name: '客户 A',
    inventory_code: stock.inventoryCode, model: stock.inventoryName, traceNo: '', batch: '', quantity: 100,
    raw_content: task.sourceQr, package_key: internalLabelPackageKey(task.internalPackageId!) };
  const returned = await database.saveSalesReturnWithOrder({ material: scan, requiredQuantity: 100 });
  expect(returned).toMatchObject({ source_kind: 'trace_unknown', source_material_ids: [], package_key: scan.package_key });
  await expect(database.saveSalesReturnWithOrder({ material: { ...scan, id: 'HLS-UNKNOWN-RETURN-AGAIN',
    order_no: 'HLS-UNKNOWN-RETURN-AGAIN' }, requiredQuantity: 100 })).rejects.toThrow('已验收回库');
});

it('keeps the registered mixed-case inventory code on both children of an uppercase outbound record', async () => {
  const { createInternalLabelTasks }: typeof import('../internalLabels') = require('../internalLabels');
  const inventoryCode = 'Pro.TEST-Mx.00';
  const [task] = await createInternalLabelTasks({ accountKey: account, warehouseName: warehouse.name,
    warehouseCode: '001', inventoryCode, inventoryName: '内部适配器', specification: 'TEST', quantity: 8 }, [8]);
  const scan = { ...material, id: 'HLS-CASE', order_no: 'HLS-CASE-ORDER', model: '内部适配器',
    inventory_code: inventoryCode.toUpperCase(), traceNo: '', batch: '', quantity: 8, raw_content: task.sourceQr,
    package_key: internalLabelPackageKey(task.internalPackageId!), package: '', version: '', productionDate: '', sourceNo: '' };
  const params = { material: scan, createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 1, remainingQuantity: 7, newTraceNo: '', operationId: 'HLS-CASE-PAIR' };
  const { pairId } = await database.saveUnpackOperation(params);
  const records = await database.getUnpackPrintTaskRecords(pairId);
  expect(records.map(row => row.new_quantity)).toEqual(['1', '7']);
  for (const row of records) {
    expect(row.inventory_code).toBe(inventoryCode);
    expect(parseInternalLabel(row.source_qr!)).toMatchObject({
      inventoryCode, quantity: Number(row.new_quantity), packageId: row.new_sourceNo,
    });
  }
  expect((await database.getMaterial(scan.id))?.quantity).toBe(1);
  await expect(database.requireActiveInternalLabel(task.sourceQr)).rejects.toThrow('已拆包');
  await expect(database.deleteUnpackRecord(records[0].id)).rejects.toThrow('内部标签已确认拆包');
});

it('splits one registered internal package into two durable print labels with transactional rollback', async () => {
  const { createInternalLabelTasks }: typeof import('../internalLabels') = require('../internalLabels');
  const [task] = await createInternalLabelTasks({ accountKey: account, warehouseName: warehouse.name,
    warehouseCode: '001', inventoryCode: 'RES.HLS-SPLIT', inventoryName: '贴片电阻', specification: '0402', quantity: 477 }, [477]);
  const scan = { ...material, id: 'HLS-SPLIT', order_no: 'HLS-SPLIT-ORDER', model: '贴片电阻', traceNo: '', batch: '',
    inventory_code: 'RES.HLS-SPLIT', quantity: 477, raw_content: task.sourceQr,
    package_key: internalLabelPackageKey(task.internalPackageId!) };
  const params = { material: { package: '', version: '', productionDate: '', sourceNo: '', ...scan },
    createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 200, remainingQuantity: 277, newTraceNo: '', operationId: 'HLS-SPLIT-PAIR' };
  mockOutboxWriteFailure = true;
  try {
    await expect(database.saveUnpackOperation(params)).rejects.toThrow('outbox write failure');
  } finally {
    mockOutboxWriteFailure = false;
  }
  expect((await database.requireActiveInternalLabel(task.sourceQr)).quantity).toBe(477);
  const split = await database.saveUnpackOperation(params);
  const retried = await database.saveUnpackOperation(params);
  expect(retried.shippedRecord.source_qr).toBe(split.shippedRecord.source_qr);
  expect(retried.remainingRecord.source_qr).toBe(split.remainingRecord.source_qr);
  const shipped = await database.requireActiveInternalLabel(split.shippedRecord.source_qr!);
  const remaining = await database.requireActiveInternalLabel(split.remainingRecord.source_qr!);
  expect([shipped.quantity, remaining.quantity]).toEqual([200, 277]);
  expect(new Set([shipped.packageId, remaining.packageId, task.internalPackageId]).size).toBe(3);
  await expect(database.requireActiveInternalLabel(task.sourceQr)).rejects.toThrow('已拆包');
  const specifications = await database.getInternalLabelSpecifications([
    scan.package_key, split.shippedRecord.package_key, split.remainingRecord.package_key, 'ordinary-package',
  ]);
  expect(specifications).toEqual(new Map([
    [scan.package_key, '0402'],
    [internalLabelPackageKey(shipped.packageId), '0402'],
    [internalLabelPackageKey(remaining.packageId), '0402'],
  ]));
  expect((await database.getMaterial(scan.id))?.model).toBe('贴片电阻');
  expect((await database.getOutboundExportRows(warehouse.id)).find(row => row.order_no === scan.order_no))
    .toMatchObject({ model: '0402', quantity: 200 });
  const labelSheet = buildUnpackLabelSheet([split.shippedRecord, split.remainingRecord]);
  expect(JSON.stringify(labelSheet)).toContain(split.shippedRecord.source_qr!);
  expect(JSON.stringify(labelSheet)).toContain('贴片电阻');

  await expect(database.deleteMaterial(scan.id)).rejects.toThrow('内部标签已确认拆包');
  await expect(database.deleteOrder(scan.order_no, warehouse.id)).rejects.toThrow('内部标签已确认拆包');
  await expect(database.deleteUnpackRecord(split.shippedRecord.id)).rejects.toThrow('内部标签已确认拆包');
  expect((await database.getMaterial(scan.id))?.quantity).toBe(200);
  await expect(database.getUnpackPrintTask(split.pairId)).resolves.toMatchObject({ pair_id: split.pairId, status: 'pending' });
  await expect(database.requireActiveInternalLabel(task.sourceQr)).rejects.toThrow('已拆包');
  await expect(database.requireActiveInternalLabel(split.remainingRecord.source_qr!)).resolves.toMatchObject({ quantity: 277 });

  const { applyLabelQuantityCorrection, prepareLabelReprint }: typeof import('../labelReprint') = require('../labelReprint');
  const remainingQr = split.remainingRecord.source_qr!;
  const correctionInput = await prepareLabelReprint(remainingQr);
  await expect(applyLabelQuantityCorrection(correctionInput, 276)).rejects.toThrow('原拆包打印任务尚未提交成功');
  const childScan = { ...params.material, id: 'HLS-SPLIT-AGAIN', order_no: 'HLS-SPLIT-AGAIN-ORDER',
    raw_content: remainingQr, package_key: internalLabelPackageKey(remaining.packageId), quantity: 277 };
  await expect(database.saveSalesReturnWithOrder({ material: { ...childScan, customer_name: '客户 A' }, requiredQuantity: 277 }))
    .rejects.toThrow('余料标签');
  expect(await database.getSalesReturnById(childScan.id)).toBeNull();
  const childParams = { ...params, operationId: 'HLS-SPLIT-AGAIN-PAIR', material: childScan,
    createMaterial: { ...params.createMaterial, material: childScan }, shippedQuantity: 100, remainingQuantity: 177 };
  await expect(database.saveUnpackOperation(childParams)).rejects.toThrow('原拆包打印任务尚未提交成功');
  expect(await database.getMaterial(childScan.id)).toBeNull();

  await expect(database.updateUnpackPrintTask(split.pairId, { status: 'submitted' }, 'pending')).resolves.toBe(true);
  const correction = await applyLabelQuantityCorrection(correctionInput, 276);
  expect(parseInternalLabel(correction.sourceQr).quantity).toBe(276);
  await database.finishInternalLabelCorrection(correction.id, false);
  await expect(database.saveUnpackOperation(childParams)).resolves.toMatchObject({ pairId: childParams.operationId });
});

it('keeps ERP outbound history and exports in the recorded warehouse and detects a later warehouse change', async () => {
  const actualWarehouse = { id: 'OUT-ERP-A', name: 'A 仓' };
  const otherWarehouse = { id: 'OUT-ERP-B', name: 'B 仓' };
  const scan = { ...material, id: 'ACTUAL-ERP-WAREHOUSE', order_no: 'IO-2026-11-10-51',
    traceNo: 'ERP-WAREHOUSE-TRACE', warehouse_id: actualWarehouse.id, warehouse_name: actualWarehouse.name };

  await database.upsertOrder(scan.order_no, '客户 A', otherWarehouse);
  expect(await database.findOutboundOrderWarehouseConflict(scan.order_no, actualWarehouse.id, account)).toBeNull();
  await database.addMaterialWithOrder(scan, '客户 A', actualWarehouse);

  expect(await database.findOutboundOrderWarehouseConflict(scan.order_no, actualWarehouse.id, account)).toBeNull();
  expect(await database.findOutboundOrderWarehouseConflict(scan.order_no, otherWarehouse.id, account))
    .toEqual({ warehouse_id: actualWarehouse.id, warehouse_name: actualWarehouse.name });
  expect(await database.getMaterialsByOrder(scan.order_no, otherWarehouse.id)).toEqual([]);
  expect(await database.getOutboundExportRows(actualWarehouse.id))
    .toEqual(expect.arrayContaining([expect.objectContaining({ order_no: scan.order_no, warehouse_name: actualWarehouse.name })]));
  expect(await database.getOutboundExportRows(otherWarehouse.id)).toEqual([]);
});

it('filters order history by the local calendar day across a month boundary and legacy date formats', async () => {
  const scope = 'HISTORY-DATE';
  const insert = sqlite.prepare('INSERT INTO [出库单] (id, order_no, warehouse_id, created_at) VALUES (?, ?, ?, ?)');
  const stamp = (id: string, date: string, wh = scope) => insert.run(id, id, wh, date);
  stamp('HIST-LEGACY', '2026/11/1 00:00');
  stamp('HIST-TENTH', '2026/11/10 09:00');
  stamp('HIST-BEFORE', new Date(2026, 9, 31, 23, 59, 59).toISOString());
  stamp('HIST-AFTER', new Date(2026, 10, 1, 0, 0, 1).toISOString());
  stamp('HIST-OTHER', '2026/11/01 15:01', 'HISTORY-OTHER');
  jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
  try {
    jest.setSystemTime(new Date(2026, 10, 1, 12));
    const today = await database.getQueryFilteredOrders({ warehouseId: scope, timeFilter: 'today' });
    expect(today.map(row => row.order_no).sort()).toEqual(['HIST-AFTER', 'HIST-LEGACY']);
    expect(await database.getFilteredOrders({ warehouseId: scope, timeFilter: 'all' })).toHaveLength(4);
  } finally {
    jest.useRealTimers();
  }
});

it('reads saved outbound fields for order detail and warehouse export after changing the scan rule', async () => {
  const wh = { id: 'HISTORY-RULE', name: '历史验证仓' };
  const id = await database.addRule({ name: '历史字段验证', description: '', separator: '~',
    fieldOrder: ['model', 'batch', 'quantity'], isActive: true });
  const rule = (await database.getAllRules()).find(row => row.id === id)!;
  const raw = 'HISTORY-MODEL~LOT-OLD~17';
  const fields = database.parseWithRule(raw, rule).standardFields;
  const record = { ...material, id: 'HIST-SCAN', order_no: 'HIST-ORDER', rule_id: id, raw_content: raw,
    model: fields.model, batch: fields.batch, quantity: Number(fields.quantity),
    warehouse_id: wh.id, warehouse_name: wh.name };
  await database.addMaterialWithOrder(record, '历史客户', wh);
  await database.updateRule(id, { fieldOrder: ['batch', 'model', 'quantity'] });
  const expected = { model: 'HISTORY-MODEL', batch: 'LOT-OLD', quantity: 17 };
  expect(await database.getQueryMaterialsByOrder(record.order_no, wh.id)).toEqual([expect.objectContaining(expected)]);
  expect(await database.getOutboundExportRows(wh.id)).toEqual([expect.objectContaining(expected)]);
});

it.each([
  ['Pai8301E-W5R;KD20683R1;2642HD;5;N611121460014;A;LEVEL3;3001-260915019', 8],
  ['Pai 122U31;FGN695.1;2633TC;4000;2608260410102;A;LEVEL2;3001-260826006;1;01-A0031;', 10],
] as const)('retains the matched Rongpai format after splitting %s and disabling its rule', async (raw, count) => {
  const [model, batch, productionDate, qty, traceNo, , version, sourceNo, , pkg] = raw.split(';');
  const fieldOrder = ['model', 'batch', 'productionDate', 'quantity', 'traceNo', 'ignore:1', 'version', 'sourceNo'];
  if (count === 10) fieldOrder.push('ignore:2', 'package');
  const ruleId = await database.addRule({ name: `荣湃测试${count}`, separator: ';', description: '',
    isActive: true, fieldOrder, matchConditions: [{ fieldIndex: 0, operator: 'equals', keyword: model }] });
  const inventoryCode = `RP-${count}`;
  await database.addInventoryBinding({ scan_model: model, inventory_code: inventoryCode, version, supplier: '荣湃半导体(上海)有限公司' });
  const { prepareLabelReprint }: typeof import('../labelReprint') = require('../labelReprint');
  expect((await prepareLabelReprint(raw)).record).toMatchObject({ source_qr: raw, qr_field_count: count });
  const input = { ...material, model, batch, productionDate, quantity: Number(qty), traceNo, version, sourceNo,
    package: pkg || '', inventory_code: inventoryCode, id: inventoryCode, rule_id: ruleId, raw_content: raw };
  const split = await database.saveUnpackOperation({ material: input, createMaterial: { material: input, customerName: '测试', warehouse },
    shippedQuantity: 2, remainingQuantity: Number(qty) - 2, newTraceNo: '' });
  await database.updateRule(ruleId, { isActive: false });
  const records = await database.getUnpackPrintTaskRecords(split.pairId);
  expect(records).toHaveLength(2);
  const sheet = buildUnpackLabelSheet(records);
  for (const rec of records) {
    const child = raw.split(';');
    child[3] = String(rec.new_quantity);
    child[4] = rec.new_traceNo!;
    expect(rec).toMatchObject({ qr_field_count: count, source_qr: child.join(';') });
    expect(sheet.rows.some(row => row[sheet.headers.indexOf('原始二维码')] === child.join(';') &&
      row[sheet.headers.indexOf('二维码段数')] === count)).toBe(true);
  }
});

it('persists and updates a custom rule terminator in native SQLite and configuration backup', async () => {
  const ruleId = await database.addRule({
    name: '结束符持久化', description: '', separator: '&', terminator: ';',
    fieldOrder: ['model', 'productionDate'], isActive: true,
  });
  expect((await database.getAllRules()).find(item => item.id === ruleId)?.terminator).toBe(';');
  await database.updateRule(ruleId, { terminator: '\r\n' });
  expect((await database.exportBackupData()).rules.find(item => item.id === ruleId)?.terminator).toBe('\r\n');
});

it('keeps an opt-in box identity through backup, racing scans, two splits and the native label export', async () => {
  const supplier = '广东仁懋电子有限公司';
  const ruleId = await database.addRule({
    name: '仁懋组合包装测试', description: '', separator: ' ', isActive: true,
    fieldOrder: ['ignore:1', 'version', 'model', 'package', 'batch', 'quantity', 'productionDate', 'sourceNo'],
    packagingFields: ['model', 'batch', 'sourceNo'],
  });
  const backup = await database.exportBackupData();
  expect((await database.importBackupData(backup)).success).toBe(true);
  const rule = (await database.getAllRules()).find(item => item.id === ruleId)!;
  expect(rule.packagingFields).toEqual(['model', 'batch', 'sourceNo']);
  await database.addInventoryBinding({ scan_model: 'MOT3114G', version: '810411G01000101', inventory_code: 'MOT-BOX-TEST', supplier });

  const makeScan = (id: string, box: string, quantity: number, batch = 'ZYA.C') => {
    const raw = `B 810411G01000101 MOT3114G PDFN5*6 ${batch} ${quantity} 20261022 ${box}`;
    const fields = database.parseWithRule(raw, rule).standardFields;
    return { ...material, ...fields, raw_content: raw, id, order_no: id, rule_id: ruleId,
      model: fields.model, batch: fields.batch, sourceNo: box, traceNo: '', quantity, customer_name: '客户 A',
      inventory_code: 'MOT-BOX-TEST', package_key: buildPackageKey(rule, fields, database.FIELD_LABELS) };
  };
  const save = (scan: ReturnType<typeof makeScan>) => database.addMaterialWithOrder(scan, scan.customer_name, warehouse);
  const duplicate = (scan: ReturnType<typeof makeScan>) => database.checkMaterialExists('NEXT-COMBO', scan.model, scan.batch,
    scan.sourceNo, '', String(scan.quantity), warehouse.id, scan.package_key);
  const split = (scan: ReturnType<typeof makeScan>, shipped: number, remaining: number) => database.saveUnpackOperation({
    operationId: `box:${scan.id}`, material: scan, createMaterial: { material: scan, customerName: scan.customer_name, warehouse },
    shippedQuantity: shipped, remainingQuantity: remaining, newTraceNo: '',
  });

  const original = makeScan('COMBO-ORIGINAL', '0005', 5000);
  const first = await split(original, 2000, 3000);
  expect(await split(original, 2000, 3000)).toEqual(first);
  expect((await database.getMaterial(original.id))?.sourceNo).toBe('0005');
  const sheet = buildUnpackLabelSheet(await database.getUnpackPrintTaskRecords(first.pairId));
  const boxColumn = sheet.headers.indexOf('箱号');
  expect(sheet.rows.map(row => row[boxColumn])).toEqual(['0005-1', '0005-2']);
  await expect(duplicate(original)).rejects.toThrow('已拆包');
  const equivalentRule = { ...rule, id: 'COMBO-RULE-ALIAS' };
  const equivalentKey = buildPackageKey(equivalentRule, database.parseWithRule(original.raw_content, rule).standardFields, database.FIELD_LABELS);
  await expect(duplicate({ ...original, package_key: equivalentKey })).rejects.toThrow('已拆包');
  expect(await duplicate(makeScan('COMBO-SHIPPED', '0005-1', 2000))).toMatchObject({ canRescan: false, material: { id: original.id } });

  const remaining = makeScan('COMBO-REMAINING', '0005-2', 3000);
  remaining.package_key = buildPackageKey(equivalentRule,
    database.parseWithRule(remaining.raw_content, rule).standardFields, database.FIELD_LABELS);
  expect(await duplicate(remaining)).toMatchObject({ material: null });
  await expect(database.checkSalesReturnSource({ packageKey: remaining.package_key,
    customerName: remaining.customer_name, inventoryCode: remaining.inventory_code })).rejects.toThrow('余料标签');
  await expect(database.saveSalesReturnWithOrder({ material: remaining, requiredQuantity: 3000 }))
    .rejects.toThrow('余料标签');
  expect(await database.getSalesReturnById(remaining.id)).toBeNull();
  const second = await split(remaining, 1000, 2000);
  expect([second.shippedRecord.new_sourceNo, second.remainingRecord.new_sourceNo]).toEqual(['0005-3', '0005-4']);
  await expect(duplicate(remaining)).rejects.toThrow('已拆包');
  await expect(database.deleteMaterial(original.id)).rejects.toThrow('后续出库');

  const anotherBatch = makeScan('COMBO-DIFFERENT-BATCH', '0005', 5000, 'ZYA.D');
  const outcomes = await Promise.allSettled([save(anotherBatch), save({ ...anotherBatch, id: 'COMBO-RACE' })]);
  expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const old = makeScan('COMBO-LEGACY', '0007', 5000);
  await save({ ...old, package_key: undefined });
  expect(await duplicate(old)).toMatchObject({ material: { id: old.id } });

  const unnumbered = makeScan('COMBO-NONE-ONE', '-', 5000);
  expect(unnumbered.package_key).toBeUndefined();
  await save(unnumbered);
  await save({ ...unnumbered, id: 'COMBO-NONE-TWO' });

  const received = makeScan('COMBO-RECEIPT', '0008', 5000);
  const inbound = { ...receipt, id: received.id, inbound_no: received.id, scan_model: received.model, traceNo: '', package_key: received.package_key };
  await database.addInboundRecord(inbound);
  await expect(database.addInboundRecord({ ...inbound, id: 'COMBO-RECEIPT-TWO' })).rejects.toThrow('已入库');
  const count = { ...common, id: 'COMBO-COUNT', check_no: 'COMBO-COUNT', scan_model: received.model, check_type: 'whole' as const,
    check_date: '2026-11-09', package_key: received.package_key };
  await database.addInventoryCheckRecord(count);
  await expect(database.addInventoryCheckRecord({ ...count, id: 'COMBO-COUNT-REPEAT' })).rejects.toThrow('本盘点单');
  await database.addInventoryCheckRecord({ ...count, id: 'COMBO-COUNT-NEXT', check_no: 'COMBO-COUNT-NEXT' });

  const shelfPack = makeScan('COMBO-SHELF', '0005-4', 2000);
  const shelfKey = buildPackageKey(equivalentRule, database.parseWithRule(shelfPack.raw_content, rule).standardFields, database.FIELD_LABELS);
  await database.addInventoryCheckRecord({ ...count, id: 'COMBO-SHELF-COUNT', package_key: shelfKey });
  await expect(database.deleteUnpackRecord(second.shippedRecord.id)).rejects.toThrow('入库或盘点记录');
  await database.addMaterialWithOrder({ ...shelfPack, package_key: shelfKey, customer_name: '客户 B' }, '客户 B', warehouse);
  await expect(database.saveSalesReturnWithOrder({ material: { ...shelfPack, id: 'COMBO-SHELF-RETURN',
    order_no: 'COMBO-SHELF-RETURN', customer_name: '客户 B' }, requiredQuantity: 2000 }))
    .resolves.toMatchObject({ source_material_ids: [shelfPack.id] });

  const returned = { ...anotherBatch, id: 'COMBO-RETURN', order_no: 'COMBO-RETURN' };
  await expect(database.saveSalesReturnWithOrder({ material: { ...returned, customer_name: '客户 B' }, requiredQuantity: 5000 }))
    .rejects.toThrow('客户 A');
  await database.saveSalesReturnWithOrder({ material: returned, requiredQuantity: 5000 });
  expect(await duplicate(anotherBatch)).toMatchObject({ canRescan: true });
  await save({ ...anotherBatch, id: 'COMBO-RESOLD', order_no: 'COMBO-RESOLD' });
  expect(await duplicate(anotherBatch)).toMatchObject({ canRescan: false });
});

it('keeps the supplier for both trace-label print rows when the binding changes before retry', async () => {
  const supplier = '盈力半导体（上海）有限公司';
  const scan = { ...material, model: 'TRACE-SUPPLIER-MODEL', id: 'TRACE-SUPPLIER-MATERIAL',
    traceNo: 'TRACE-SUPPLIER-ORIGINAL', inventory_code: 'TRACE-SUPPLIER-CODE' };
  const bindingId = await database.addInventoryBinding({ scan_model: scan.model, inventory_code: scan.inventory_code, supplier });
  const { pairId } = await database.saveUnpackOperation({ material: scan, createMaterial: { material: scan, warehouse },
    shippedQuantity: 500, remainingQuantity: scan.quantity - 500 });
  await database.updateInventoryBinding(bindingId, { supplier: '更名后的供应商' });
  const records = await database.getUnpackPrintTaskRecords(pairId);
  expect(records.map(row => row.package_supplier)).toEqual([supplier, supplier]);
  const sheet = buildUnpackLabelSheet(records);
  expect(sheet.rows.map(row => row[sheet.headers.indexOf('供应商')])).toEqual([supplier, supplier]);
});

it('reads the split supplier after acquiring the write snapshot and rolls back an unsupported template', async () => {
  const ruleId = await database.addRule({
    name: '拆包供应商快照测试', description: '', separator: ' ', isActive: true,
    fieldOrder: ['ignore:1', 'version', 'model', 'package', 'batch', 'quantity', 'productionDate', 'sourceNo'],
    packagingFields: ['model', 'batch', 'sourceNo'],
  });
  const supplier = '广东仁懋电子有限公司';
  const model = 'SUPPLIER-SNAPSHOT';
  const inventoryCode = 'SUPPLIER-SNAPSHOT-INV';
  const bindingId = await database.addInventoryBinding({ scan_model: model, version: 'V1', inventory_code: inventoryCode, supplier });
  const rule = (await database.getRuleById(ruleId))!;
  const raw = `B V1 ${model} PDFN5*6 SNAPSHOT-LOT 100 20261022 0001`;
  const fields = database.parseWithRule(raw, rule).standardFields;
  const scan = { ...material, ...fields, id: 'SUPPLIER-SNAPSHOT-MATERIAL', order_no: 'SUPPLIER-SNAPSHOT-ORDER',
    model, quantity: 100, traceNo: '', inventory_code: inventoryCode, raw_content: raw,
    package_key: buildPackageKey(rule, fields, database.FIELD_LABELS), rule_id: ruleId };

  // Simulate another committed binding edit between invocation and BEGIN IMMEDIATE.
  mockBeforeWriteTransaction = () => {
    sqlite.prepare('UPDATE [物料绑定] SET supplier = ? WHERE id = ?').run('尚未支持的供应商', bindingId);
  };
  await expect(database.saveUnpackOperation({ material: scan,
    createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 40, remainingQuantity: 60, newTraceNo: '', operationId: 'SUPPLIER-SNAPSHOT-PAIR',
  })).rejects.toThrow('暂不支持');
  expect(await database.getMaterial(scan.id)).toBeNull();
  expect(await database.getUnpackPrintTask('SUPPLIER-SNAPSHOT-PAIR')).toBeNull();
  expect(sqlite.prepare('SELECT id FROM [拆包记录] WHERE pair_id = ?').all('SUPPLIER-SNAPSHOT-PAIR')).toEqual([]);
  expect(sqlite.prepare('SELECT supplier FROM [物料绑定] WHERE id = ?').get(bindingId))
    .toEqual(expect.objectContaining({ supplier: '尚未支持的供应商' }));
});

it('supports a full Dongwei box split without allocating a zero-quantity child', async () => {
  const supplier = '苏州东微半导体股份有限公司';
  const ruleId = await database.addRule({
    name: '东微整包拆出测试', description: '', separator: ';', terminator: ';', isActive: true,
    fieldOrder: ['model', 'version', 'package', 'batch', 'quantity', 'productionDate', 'sourceNo'],
    packagingFields: ['model', 'batch', 'sourceNo'],
  });
  const model = 'SFS10R09UNNF-FULL';
  await database.addInventoryBinding({ scan_model: model, version: '1009UN', inventory_code: 'DONGWEI-FULL-INV', supplier });
  const rule = (await database.getRuleById(ruleId))!;
  const raw = `${model};1009UN;PDFN3.3*3.3;70I0BH6770001;2000;G36PE01N;1-4;`;
  const fields = database.parseWithRule(raw, rule).standardFields;
  const scan = { ...material, ...fields, id: 'DONGWEI-FULL-MATERIAL', order_no: 'DONGWEI-FULL-ORDER',
    model, quantity: 2000, traceNo: '', inventory_code: 'DONGWEI-FULL-INV', raw_content: raw,
    package_key: buildPackageKey(rule, fields, database.FIELD_LABELS), rule_id: ruleId };
  const params = { material: scan, createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 2000, remainingQuantity: 0, newTraceNo: '', operationId: 'DONGWEI-FULL-PAIR' };
  const split = await database.saveUnpackOperation(params);
  expect(await database.saveUnpackOperation(params)).toEqual(split);
  expect(split.shippedRecord).toMatchObject({ new_sourceNo: '1-4-1', new_quantity: '2000', package_supplier: supplier });
  expect(split.shippedRecord).toMatchObject({
    qr_field_count: 7,
    source_qr: `${model};1009UN;PDFN3.3*3.3;70I0BH6770001;2000;G36PE01N;1-4-1;`,
  });
  expect(split.shippedRecord.package_key).toBeTruthy();
  expect(split.remainingRecord).toMatchObject({ new_quantity: '0', new_traceNo: '' });
  expect(split.remainingRecord.new_sourceNo).toBeNull();
  expect(split.remainingRecord.package_key).toBeNull();
  expect((await database.getMaterial(scan.id))?.remaining_quantity).toBe('0');
  const sheet = buildUnpackLabelSheet(await database.getUnpackPrintTaskRecords(split.pairId));
  // Keep both audit rows for the task pair; only submission omits the empty remainder.
  expect(sheet.rows).toHaveLength(2);
  expect(sheet.rows[0][sheet.headers.indexOf('箱号')]).toBe('1-4-1');
});

const makeDongweiSplitFixture = async (
  suffix: string,
  options: { fieldCount: 6 | 7; trailingSeparator?: boolean; sourceNo?: string; omitRuleId?: boolean },
) => {
  const supplier = '苏州东微半导体股份有限公司';
  const model = `SFS10R03UGNF${suffix ? '-' + suffix : ''}`;
  const inventoryCode = `DONGWEI-SPLIT-${suffix || 'SIX-SAMPLE'}`;
  const fieldOrder = ['model', 'version', 'package', 'batch', 'quantity', 'productionDate',
    ...(options.fieldCount === 7 ? ['sourceNo'] : [])];
  const ruleId = await database.addRule({
    name: inventoryCode, description: '', separator: ';', isActive: true,
    fieldOrder, packagingFields: options.fieldCount === 7 ? ['model', 'batch', 'sourceNo'] : [],
    matchConditions: [{ fieldIndex: 0, operator: 'equals', keyword: model }],
    ...(options.trailingSeparator ? { terminator: ';' } : {}),
  });
  await database.addInventoryBinding({ scan_model: model, version: 'SFS10R03UGN', inventory_code: inventoryCode, supplier });
  const rule = (await database.getRuleById(ruleId))!;
  const raw = [model, 'SFS10R03UGN', 'PDFN5*6', '75FAFL-444401', '5000', 'G23HD03N',
    ...(options.fieldCount === 7 ? [options.sourceNo || ''] : [])].join(';') + (options.trailingSeparator ? ';' : '');
  const fields = database.parseWithRule(raw, rule).standardFields;
  const scan = { ...material, ...fields, id: `${inventoryCode}-MATERIAL`, order_no: `${inventoryCode}-ORDER`,
    model, quantity: 5000, traceNo: '', sourceNo: options.sourceNo || '', inventory_code: inventoryCode,
    raw_content: raw, rule_id: options.omitRuleId ? undefined : ruleId,
    package_key: buildPackageKey(rule, fields, database.FIELD_LABELS) };
  const params = { material: scan, createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 2000, remainingQuantity: 3000, newTraceNo: '', operationId: `${inventoryCode}-PAIR` };
  return { supplier, rule, raw, scan, params };
};

it.each([false, true])('persists six-field Dongwei split codes without inventing box identities (trailing separator=%s)', async trailingSeparator => {
  const fixture = await makeDongweiSplitFixture(trailingSeparator ? 'SIX-TERMINATED' : '', { fieldCount: 6, trailingSeparator });
  expect(fixture.scan.package_key).toBeUndefined();
  const split = await database.saveUnpackOperation(fixture.params);
  expect(await database.saveUnpackOperation(fixture.params)).toEqual(split);
  for (const [index, record] of [split.shippedRecord, split.remainingRecord].entries()) {
    const quantity = index === 0 ? 2000 : 3000;
    expect(record).toMatchObject({ qr_field_count: 6, new_quantity: String(quantity), sourceNo: '', new_traceNo: '' });
    expect(record.source_qr).toBe(fixture.raw.replace(';5000;', `;${quantity};`));
    expect(record.package_key).toBeFalsy();
    expect(record.new_sourceNo).toBeFalsy();
    expect(database.inspectQRCodeRule(record.source_qr!, fixture.rule)).toMatchObject({ matched: true });
    expect(database.parseWithRule(record.source_qr!, fixture.rule).standardFields).toEqual({
      model: fixture.scan.model, version: 'SFS10R03UGN', package: 'PDFN5*6', batch: '75FAFL-444401',
      quantity: String(quantity), productionDate: 'G23HD03N',
    });
  }
  await expect(database.checkMaterialExists(fixture.scan.order_no, fixture.scan.model, fixture.scan.batch,
    '', '', '5000', warehouse.id)).resolves.toMatchObject({ material: null, isUnpacked: false });
  await database.reinitializeDatabase();
  const stored = await database.getUnpackPrintTaskRecords(split.pairId);
  expect(stored.map(record => record.qr_field_count)).toEqual([6, 6]);
  const sheet = buildUnpackLabelSheet(stored);
  expect(sheet.rows.map(row => row[sheet.headers.indexOf('二维码段数')])).toEqual([6, 6]);
  expect(sheet.rows.map(row => row[sheet.headers.indexOf('原始二维码')]))
    .toEqual(stored.map(record => record.source_qr));
});

it('retains seven-field Dongwei rules with an empty box instead of treating them as six-field labels', async () => {
  const fixture = await makeDongweiSplitFixture('SEVEN-EMPTY-BOX', { fieldCount: 7, sourceNo: '' });
  expect(fixture.scan.package_key).toBeUndefined();
  const split = await database.saveUnpackOperation(fixture.params);
  for (const record of [split.shippedRecord, split.remainingRecord]) {
    expect(record.qr_field_count).toBe(7);
    expect(database.inspectQRCodeRule(record.source_qr!, fixture.rule).matched).toBe(true);
    expect(database.parseWithRule(record.source_qr!, fixture.rule).standardFields.sourceNo).toBe('');
    expect(record.package_key).toBeFalsy();
    expect(record.new_sourceNo).toBeFalsy();
  }
});

it('continues Dongwei box suffix allocation while persisting the seven-field child payloads', async () => {
  const fixture = await makeDongweiSplitFixture('SEVEN-NUMBERED', { fieldCount: 7, sourceNo: '1-4', trailingSeparator: true });
  const split = await database.saveUnpackOperation(fixture.params);
  const records = await database.getUnpackPrintTaskRecords(split.pairId);
  expect(records.map(record => record.new_sourceNo)).toEqual(['1-4-1', '1-4-2']);
  for (const record of records) {
    expect(record.qr_field_count).toBe(7);
    expect(record.package_key).toBeTruthy();
    expect(record.source_qr).toBe([fixture.scan.model, 'SFS10R03UGN', 'PDFN5*6', '75FAFL-444401',
      record.new_quantity, 'G23HD03N', record.new_sourceNo, ''].join(';'));
    expect(database.inspectQRCodeRule(record.source_qr!, fixture.rule).matched).toBe(true);
    expect(buildPackageKey(fixture.rule, database.parseWithRule(record.source_qr!, fixture.rule).standardFields, database.FIELD_LABELS))
      .toBe(record.package_key);
  }
  expect(await database.saveUnpackOperation(fixture.params)).toEqual(split);
});

it('recognizes an older six-field Dongwei scan without a stored rule ID from its original fields', async () => {
  const fixture = await makeDongweiSplitFixture('SIX-LEGACY', { fieldCount: 6, omitRuleId: true });
  const split = await database.saveUnpackOperation(fixture.params);
  expect(split.shippedRecord).toMatchObject({ qr_field_count: 6,
    source_qr: fixture.raw.replace(';5000;', ';2000;') });
  expect(split.remainingRecord).toMatchObject({ qr_field_count: 6,
    source_qr: fixture.raw.replace(';5000;', ';3000;') });
});

it('recognizes the six-field Dongwei preset only through a Dongwei binding when no configured rule matches', async () => {
  const model = 'SFS10R03UGNF-SIX-PRESET';
  const inventoryCode = 'DONGWEI-SIX-PRESET-INV';
  await database.addInventoryBinding({ scan_model: model, version: 'SFS10R03UGN', inventory_code: inventoryCode,
    supplier: '苏州东微半导体股份有限公司' });
  const raw = `${model};SFS10R03UGN;PDFN5*6;75FAFL-444401;5000;G23HD03N`;
  const rules = await database.getAllRules();
  const matched = await database.detectRule(raw, rules);
  expect(matched).toMatchObject({ id: 'builtin-dongwei-six-without-box' });
  const fields = database.parseWithRule(raw, matched!).standardFields;
  expect(fields).toMatchObject({ model, quantity: '5000', productionDate: 'G23HD03N' });
  expect(fields).not.toHaveProperty('sourceNo');
  const scan = { ...material, ...fields, id: 'DONGWEI-SIX-PRESET-MATERIAL', order_no: 'DONGWEI-SIX-PRESET-ORDER',
    model, quantity: 5000, traceNo: '', sourceNo: '', inventory_code: inventoryCode, raw_content: raw, rule_id: matched!.id };
  const split = await database.saveUnpackOperation({ material: scan,
    createMaterial: { material: scan, customerName: '客户 A', warehouse },
    shippedQuantity: 2000, remainingQuantity: 3000, newTraceNo: '', operationId: 'DONGWEI-SIX-PRESET-PAIR' });
  expect(split.shippedRecord).toMatchObject({ qr_field_count: 6, source_qr: raw.replace(';5000;', ';2000;') });
  await expect(database.detectRule(split.shippedRecord.source_qr!, rules))
    .resolves.toMatchObject({ id: 'builtin-dongwei-six-without-box' });
  await database.addInventoryBinding({ scan_model: 'FOREIGN-SIX-MODEL', version: 'SFS10R03UGN',
    inventory_code: 'FOREIGN-SIX-INV', supplier: '其他供应商' });
  await expect(database.detectRule(raw.replace(model, 'FOREIGN-SIX-MODEL'), rules)).resolves.toBeNull();
  await expect(database.detectRule(raw.replace(model, 'UNBOUND-SIX-MODEL'), rules)).resolves.toBeNull();
  // Explicit configuration remains authoritative even for the same supplier/layout.
  const configuredRuleId = await database.addRule({ name: 'Dongwei explicit six preset override', description: '',
    separator: ';', isActive: true,
    fieldOrder: ['model', 'version', 'package', 'batch', 'quantity', 'productionDate'],
    matchConditions: [{ fieldIndex: 0, operator: 'equals', keyword: model }] });
  await expect(database.detectRule(raw, await database.getAllRules())).resolves.toMatchObject({ id: configuredRuleId });
});

it('does not choose a six-field preset from conflicting legacy inventory identities for the same version', async () => {
  const model = 'DONGWEI-LEGACY-CONFLICT';
  await database.addInventoryBinding({ scan_model: model, version: 'V1', inventory_code: 'DONGWEI-LEGACY-A',
    supplier: '苏州东微半导体股份有限公司' });
  // Simulate an older case-sensitive dictionary which predates the write guards.
  sqlite.prepare(`INSERT INTO [物料绑定] (id, scan_model, version, inventory_code, supplier, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run('DONGWEI-LEGACY-DUPLICATE', model.toLowerCase(), 'v1',
    'DONGWEI-LEGACY-B', '苏州东微半导体股份有限公司', '2026-11-13');
  await expect(database.detectRule(`${model};V1;PDFN5*6;LOT;5000;DATE`, []))
    .resolves.toBeNull();
});

it('preserves manual display order across restart, editing, and configuration restore without changing detection', async () => {
  const base = { description: '', separator: '|', fieldOrder: ['model', 'quantity'], isActive: true };
  const genericId = await database.addRule({ ...base, name: 'Display generic' });
  const specificId = await database.addRule({ ...base, name: 'Display specific', fieldPrefixes: { model: 'PN:' } });
  const generic = (await database.getRuleById(genericId))!;
  const specific = (await database.getRuleById(specificId))!;
  await expect(database.detectRule('PN:MODEL|10', [generic, specific])).resolves.toEqual(specific);
  const before = await database.getAllRules();
  const ids = before.map(rule => rule.id).reverse();
  const metadata = before.map(({ id, updated_at }) => ({ id, updated_at }));
  await database.setRulesDisplayOrder(ids);
  expect((await database.getAllRules()).map(rule => rule.id)).toEqual(ids);
  expect((await database.getAllRules()).map(({ id, updated_at }) => ({ id, updated_at })))
    .toEqual(ids.map(id => metadata.find(rule => rule.id === id)));
  await database.reinitializeDatabase();
  await database.updateRule(genericId, { description: 'Edited after sorting' });
  expect((await database.getAllRules()).map(rule => rule.id)).toEqual(ids);
  const backup = await database.exportBackupData();
  const saved = backup.rules.map(({ id, displayOrder }) => ({ id, displayOrder }));
  await database.setRulesDisplayOrder(ids.slice().reverse());
  expect((await database.importBackupData(backup)).success).toBe(true);
  expect((await database.getAllRules()).map(({ id, displayOrder }) => ({ id, displayOrder }))).toEqual(saved);
  const restored = (await database.getAllRules()).filter(rule => [genericId, specificId].includes(rule.id));
  await expect(database.detectRule('PN:MODEL|10', restored)).resolves.toMatchObject({ id: specificId });
  await expect(database.detectRule('PN:MODEL|10', restored.slice().reverse())).resolves.toMatchObject({ id: specificId });
  const ambiguous = restored.map(rule => ({ ...rule, fieldPrefixes: {} }));
  const first = database.analyzeQRCodeRuleDetection('MODEL|10', ambiguous);
  const reversed = database.analyzeQRCodeRuleDetection('MODEL|10', ambiguous.slice().reverse());
  expect(first.selectedRule).toBeNull();
  expect(reversed.selectedRule).toBeNull();
  expect(first.conflictingRules.map(rule => rule.id)).toEqual(reversed.conflictingRules.map(rule => rule.id));
  expect(first.conflictingRules).toHaveLength(2);
});

it('prepends new rules above mixed manual and legacy order without moving existing rules or changing their metadata', async () => {
  const manualIds = (await database.getAllRules()).map(rule => rule.id).reverse();
  await database.setRulesDisplayOrder(manualIds);
  sqlite.prepare('UPDATE [扫码解析规则] SET display_order = NULL WHERE id = ?').run(manualIds.at(-1)!);
  const before = await database.getAllRules();
  const base = { description: '', separator: '/', fieldOrder: ['model', 'quantity'], isActive: true };
  const first = await database.addRule({ ...base, name: 'New at top first' });
  const second = await database.addRule({ ...base, name: 'New at top second' });
  const expected = [second, first, ...before.map(rule => rule.id)];
  expect((await database.getAllRules()).map(rule => rule.id)).toEqual(expected);
  for (const previous of before) {
    expect(await database.getRuleById(previous.id)).toEqual({ ...previous, displayOrder: expect.any(Number) });
  }
  await database.reinitializeDatabase();
  expect((await database.getAllRules()).map(rule => rule.id)).toEqual(expected);
  await database.updateRule(before[0].id, { description: 'Edited without moving' });
  expect((await database.getAllRules()).map(rule => rule.id)).toEqual(expected);
});

it('rolls back all existing display positions when inserting a new top rule fails', async () => {
  const before = await database.getAllRules();
  sqlite.exec(`CREATE TEMP TRIGGER reject_top_rule BEFORE INSERT ON [扫码解析规则]
    WHEN NEW.name = 'Rejected new top rule'
    BEGIN SELECT RAISE(ABORT, 'Simulated rule insert failure'); END`);
  try {
    await expect(database.addRule({
      name: 'Rejected new top rule', description: '', separator: '/', fieldOrder: ['model', 'quantity'], isActive: true,
    })).rejects.toThrow('Simulated rule insert failure');
    expect(await database.getAllRules()).toEqual(before);
  } finally {
    sqlite.exec('DROP TRIGGER reject_top_rule');
  }
});

it('rejects incomplete, duplicate and stale orders before updating and rolls back partial writes', async () => {
  const before = await database.getAllRules();
  const ids = before.map(rule => rule.id);
  for (const invalid of [ids.slice(1), [ids[0], ...ids.slice(0, -1)], ['missing', ...ids.slice(1)]]) {
    await expect(database.setRulesDisplayOrder(invalid)).rejects.toThrow('规则列表已变化');
    expect(await database.getAllRules()).toEqual(before);
  }
  const reversed = ids.slice().reverse();
  mockOrderWriteFailureId = reversed[1];
  try {
    await expect(database.setRulesDisplayOrder(reversed)).rejects.toThrow('Simulated order write failure');
    expect(await database.getAllRules()).toEqual(before);
  } finally {
    mockOrderWriteFailureId = '';
  }
});

it('keeps parsing-rule names unique after trimming and normalizing', async () => {
  const id = await database.addRule({
    name: 'Unique Rule Name', description: '', separator: '|', fieldOrder: ['model', 'quantity'], isActive: true,
  });
  await expect(database.addRule({
    name: '  ＵＮＩＱＵＥ　ＲＵＬＥ　ＮＡＭＥ  ', description: '', separator: ';', fieldOrder: ['model', 'quantity'], isActive: true,
  })).rejects.toThrow('解析规则名称“ＵＮＩＱＵＥ　ＲＵＬＥ　ＮＡＭＥ”已存在');
  await database.updateRule(id, { name: ' Unique Rule Name ' });
  expect((await database.getRuleById(id))?.name).toBe('Unique Rule Name');
});

it('round-trips local ignored fields and condition operators through SQLite and backup restore', async () => {
  const id = await database.addRule({
    name: '规则编辑优化', description: '', separator: '/', fieldOrder: ['ignore:1', 'model', 'quantity'],
    matchConditions: [{ fieldIndex: 0, keyword: 'PO-', operator: 'startsWith' }], isActive: true,
  });
  const read = () => database.getRuleById(id);
  expect((await read())?.matchConditions?.[0].operator).toBe('startsWith');
  await database.updateRule(id, { matchConditions: [{ fieldIndex: 0, keyword: 'PO-1', operator: 'equals' }] });
  const backup = await database.exportBackupData();
  await database.deleteRule(id);
  expect((await database.importBackupData(backup)).success).toBe(true);
  const restored = await read();
  expect(restored?.fieldOrder).toEqual(['ignore:1', 'model', 'quantity']);
  expect(restored?.matchConditions).toEqual([{ fieldIndex: 0, keyword: 'PO-1', operator: 'equals' }]);
  await expect(database.detectRule('PO-12/A/100', [restored!])).resolves.toBeNull();
  await expect(database.detectRule('PO-1/A/100', [restored!])).resolves.toEqual(restored);
  await expect(database.updateRule(id, { matchConditions: [{ fieldIndex: 0, keyword: 'PO', operator: 'bad' as never }] })).rejects.toThrow('识别条件类型无效');
});

it('migrates stored legacy rules atomically, keeps metadata and is idempotent on restart', async () => {
  createLegacyPlaceholderTables();
  const definitions = () => ['规则占位字段', 'custom_fields'].map(table =>
    sqlite.prepare(`SELECT * FROM [${table}] ORDER BY id`).all());
  const previousDefinitions = definitions();
  const insert = sqlite.prepare(`INSERT INTO [扫码解析规则]
    (id,name,separator,field_order,custom_field_ids,field_prefixes,match_conditions,is_active,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insert.run('legacy-inline', 'Inline', ';', JSON.stringify(['model', 'custom:old', 'quantity']),
    '["old"]', '{"custom:old":"PO:"}', '[{"fieldIndex":1,"keyword":"PO:PO-","operator":"startsWith"}]', 1, 'created', 'updated');
  insert.run('legacy-appended', 'Appended', ';', '["model","quantity"]', '["missing-definition"]',
    '{"custom:missing-definition":"DATE:"}', '[]', 0, 'created', 'updated');
  const raw = () => sqlite.prepare("SELECT * FROM [扫码解析规则] WHERE id LIKE 'legacy-%' ORDER BY id").all();
  const before = raw();
  mockMigrationFailureId = 'legacy-appended';
  try {
    await expect(database.reinitializeDatabase()).rejects.toThrow('Simulated migration failure');
    expect(raw()).toEqual(before);
    expect(definitions()).toEqual(previousDefinitions);
  } finally {
    mockMigrationFailureId = '';
    await database.reinitializeDatabase();
  }
  const inline = (await database.getRuleById('legacy-inline'))!;
  expect(inline).toMatchObject({
    name: 'Inline', fieldOrder: ['model', 'ignore:1', 'quantity'], customFieldIds: [],
    fieldPrefixes: { 'ignore:1': 'PO:' }, isActive: true, created_at: 'created', updated_at: 'updated',
    matchConditions: [{ fieldIndex: 1, keyword: 'PO:PO-', operator: 'startsWith' }],
  });
  await expect(database.detectRule('A;PO:PO-123;100', [inline])).resolves.toEqual(inline);
  await expect(database.detectRule('A;OTHER:PO-123;100', [inline])).resolves.toBeNull();
  expect(database.parseWithRule('A;PO:PO-123;100', inline)).toEqual({ standardFields: { model: 'A', quantity: '100' }, customFields: {} });
  expect(await database.getRuleById('legacy-appended')).toMatchObject({
    fieldOrder: ['model', 'quantity', 'ignore:1'], fieldPrefixes: { 'ignore:1': 'DATE:' }, isActive: false,
  });
  const migrated = raw();
  expect(migrated.every(row => row.custom_field_ids === '[]' && !String(row.field_order).includes('custom:'))).toBe(true);
  expect(retiredPlaceholderTables()).toEqual([]);
  await database.reinitializeDatabase();
  expect(raw()).toEqual(migrated);
  expect(retiredPlaceholderTables()).toEqual([]);
});

it('restores old backups and legacy add/update inputs as ignored segments without global definitions', async () => {
  const backup = await database.exportBackupData();
  const base = { name: 'Old backup', description: '', separator: ';', isActive: true, created_at: 'old', updated_at: 'old' };
  backup.rules = [
    { ...base, id: 'restore-inline', fieldOrder: ['model', 'custom:slot', 'quantity'], customFieldIds: ['slot'],
      fieldPrefixes: { 'custom:slot': 'X:' }, matchConditions: [{ fieldIndex: 1, keyword: 'X:KEEP', operator: 'equals' }] },
    { ...base, id: 'restore-appended', fieldOrder: ['model', 'quantity'], customFieldIds: ['slot'], fieldPrefixes: { 'custom:slot': 'X:' } },
  ];
  backup.customFields = [{ id: 'slot', name: 'Old placeholder', type: 'text', required: false, sort_order: 1, created_at: 'old', updated_at: 'old' }];
  expect(await database.importBackupData(backup)).toMatchObject({ success: true });
  expect((await database.getRuleById('restore-inline'))?.fieldOrder).toEqual(['model', 'ignore:1', 'quantity']);
  expect(await database.getRuleById('restore-appended')).toMatchObject({
    name: 'Old backup (2)', fieldOrder: ['model', 'quantity', 'ignore:1'], fieldPrefixes: { 'ignore:1': 'X:' },
  });
  const inline = (await database.getRuleById('restore-inline'))!;
  await expect(database.detectRule('A;X:KEEP;100', [inline])).resolves.toEqual(inline);
  await expect(database.detectRule('A;X:KEEP-OTHER;100', [inline])).resolves.toBeNull();
  const exported = await database.exportBackupData();
  expect(exported.rules.every(rule => rule.displayOrder === undefined)).toBe(true);
  expect(exported.customFields).toEqual([]);
  expect(retiredPlaceholderTables()).toEqual([]);
  expect(await database.getConfigStats()).toMatchObject({ customFields: 0, rules: 2 });
  expect(exported.rules.every(rule => !rule.fieldOrder.some(field => field.startsWith('custom:')))).toBe(true);
  const id = await database.addRule({ ...base, name: 'Legacy add input', fieldOrder: ['model', 'custom:absent', 'quantity'] });
  expect((await database.getRuleById(id))?.fieldOrder).toEqual(['model', 'ignore:1', 'quantity']);
  await database.updateRule(id, { fieldOrder: ['model', 'quantity'], customFieldIds: ['absent'] });
  expect((await database.getRuleById(id))?.fieldOrder).toEqual(['model', 'quantity', 'ignore:1']);
});

it('retires only placeholder definitions while preserving historical custom values across restart and configuration restore', async () => {
  const values = { old: 'PO:historical value', other: 'unchanged' };
  const outgoing = { ...material, id: 'RETIRED-DEFINITIONS-OUT', order_no: 'RETIRED-DEFINITIONS-OUT',
    traceNo: 'RETIRED-DEFINITIONS-OUT-TRACE', quantity: 100, customFields: values };
  await database.addMaterialWithOrder(outgoing, undefined, warehouse);
  await database.addInboundRecordsBatch([{ ...receipt, id: 'RETIRED-DEFINITIONS-IN',
    inbound_no: 'RETIRED-DEFINITIONS-IN', traceNo: 'RETIRED-DEFINITIONS-IN-TRACE', customFields: values }]);
  const countId = await database.addInventoryCheckRecord({ ...common, check_no: 'RETIRED-DEFINITIONS-COUNT',
    scan_model: 'DEMO', check_type: 'whole', check_date: '2026-11-13',
    traceNo: 'RETIRED-DEFINITIONS-COUNT-TRACE', customFields: values });
  const returned = await database.saveSalesReturnWithOrder({ material: { ...outgoing,
    id: 'RETIRED-DEFINITIONS-RETURN', order_no: 'RETIRED-DEFINITIONS-RETURN',
    customer_name: 'Historical customer', traceNo: 'RETIRED-DEFINITIONS-UNKNOWN-TRACE' }, requiredQuantity: 100 });
  const records = [
    ['出库明细', outgoing.id], ['入库记录', 'RETIRED-DEFINITIONS-IN'],
    ['盘点记录', countId], ['销售退货记录', returned.id],
  ];
  const historicalValues = () => records.map(([table, id]) =>
    sqlite.prepare(`SELECT customFields FROM [${table}] WHERE id = ?`).get(id));
  const before = historicalValues();
  expect(before).toEqual(records.map(() => ({ customFields: JSON.stringify(values) })));
  createLegacyPlaceholderTables();
  await database.reinitializeDatabase();
  expect(retiredPlaceholderTables()).toEqual([]);
  expect(historicalValues()).toEqual(before);
  const backup = await database.exportBackupData();
  expect(await database.importBackupData(backup)).toMatchObject({ success: true });
  expect(historicalValues()).toEqual(before);
  expect(retiredPlaceholderTables()).toEqual([]);
});

it('removes only retired ledger tables on upgrade and preserves scanned business fields', async () => {
  await database.addInboundRecordsBatch([receipt]);
  await database.addMaterialWithOrder({ ...material, quantity: 900, traceNo: 'INNER-BOX', productionDate: '2629' }, undefined, warehouse);
  const before = ['入库记录', '出库明细'].map(table => sqlite.prepare(`SELECT * FROM [${table}]`).all());
  sqlite.exec('CREATE TABLE [批次库存流水] (id TEXT); INSERT INTO [批次库存流水] VALUES (\'old\'); CREATE TABLE batch_stock_events (id TEXT);');
  await database.reinitializeDatabase();
  expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name IN ('批次库存流水', 'batch_stock_events')").all()).toEqual([]);
  expect(['入库记录', '出库明细'].map(table => sqlite.prepare(`SELECT * FROM [${table}]`).all())).toEqual(before);
  expect((await database.getMaterial(material.id))).toMatchObject({ batch: 'LOT-A', productionDate: '2629', quantity: 900, traceNo: 'INNER-BOX' });
  await database.reinitializeDatabase();
  expect(await database.hasAnyBusinessData()).toBe(true);
});

it('saves outer-box receipts, inner-box dispatch and counts without local batch-balance constraints', async () => {
  const scope = { ...common, inventory_code: 'OUTER-INNER', batch: 'SAME-BATCH', productionDate: '2629' };
  const inbound = { ...receipt, ...scope, id: 'OUTER-IN', quantity: 1800, traceNo: 'OUTER' };
  const outgoing = { ...material, ...scope, id: 'INNER-OUT', quantity: 900, traceNo: 'INNER' };
  await database.addInboundRecordsBatch([inbound]);
  await database.addInboundRecordsBatch([inbound]);
  await database.addMaterialWithOrder(outgoing, undefined, warehouse);
  await database.updateMaterial(outgoing.id, { quantity: 901 });
  expect((await database.getMaterial(outgoing.id))?.quantity).toBe(901);
  await database.addInventoryCheckRecordsBatch([{ ...scope, id: 'PARTIAL-COUNT', check_no: 'PARTIAL',
    scan_model: 'DEMO', check_type: 'whole', actual_quantity: 450, quantity: 450,
    check_date: '2026-09-17', erp_quantity: 900, traceNo: 'COUNTED-INNER' }]);
  expect(sqlite.prepare("SELECT batch, productionDate, actual_quantity FROM [盘点记录] WHERE id = 'PARTIAL-COUNT'").get())
    .toMatchObject({ batch: 'SAME-BATCH', productionDate: '2629', actual_quantity: 450 });
  await database.deleteInboundDocument(inbound.inbound_no, warehouse.id, inbound.erp_account_key);
  expect(await database.getMaterial(outgoing.id)).not.toBeNull();
  await database.deleteInventoryCheckDocument('PARTIAL', warehouse.id);
  await database.deleteMaterial(outgoing.id);
  expect(await database.getMaterial(outgoing.id)).toBeNull();
});

it.each(['material', 'label', 'labels'] as const)('allows deleting via %s and re-splitting an original package', async entry => {
  const id = `RESPLIT-${entry}`;
  const scope = { inventory_code: id, traceNo: `${id}-ORIGINAL` };
  const outgoing = { ...material, ...scope, id, order_no: `IO-${id}` };
  await database.addInboundRecordsBatch([{ ...receipt, ...scope, id: `${id}-IN` }]);
  const split = () => database.saveUnpackOperation({
    material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: `${scope.traceNo}-1`,
  });
  const first = await split();
  expect((await database.checkMaterialExists(outgoing.order_no, outgoing.model, outgoing.batch,
    undefined, scope.traceNo, 2500, warehouse.id)).material).not.toBeNull();
  if (entry === 'material') await database.deleteMaterial(id);
  else if (entry === 'label') await database.deleteUnpackRecord(first.shippedRecord.id);
  else await database.deleteUnpackRecords([first.shippedRecord.id, first.remainingRecord.id]);
  expect(await database.getMaterialsByOrder(outgoing.order_no, warehouse.id)).toEqual([]);
  expect(await database.getUnpackHistoryByMaterialId(id)).toEqual([]);
  expect((await database.checkMaterialExists(outgoing.order_no, outgoing.model, outgoing.batch,
    undefined, scope.traceNo, 2500, warehouse.id)).material).toBeNull();
  await split();
  expect((await database.getMaterialsByOrder(outgoing.order_no, warehouse.id))[0].quantity).toBe(1500);
});

it('does not undo an unpack whose remainder is already used in another order without a local stock ledger', async () => {
  const outgoing = { ...material, id: 'USED-UNPACK', inventory_code: 'UNREGISTERED', order_no: 'IO-USED', traceNo: 'USED-ORIGINAL' };
  const split = await database.saveUnpackOperation({
    material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: 'USED-ORIGINAL-1',
  });
  await database.addMaterialWithOrder({ ...outgoing, id: 'USED-REST', order_no: 'IO-USED-REST',
    quantity: 1000, traceNo: split.remainingRecord.new_traceNo }, undefined, warehouse);
  await expect(database.deleteMaterial(outgoing.id)).rejects.toThrow('后续');
  await expect(database.deleteUnpackRecords([split.shippedRecord.id, split.remainingRecord.id])).rejects.toThrow('后续');
  await expect(database.deleteOrder(outgoing.order_no, warehouse.id)).rejects.toThrow('后续');
  expect(await database.getMaterial(outgoing.id)).not.toBeNull();
  expect(await database.getUnpackHistoryByMaterialId(outgoing.id)).toHaveLength(1);
  await database.deleteMaterial('USED-REST');
  await database.deleteMaterial(outgoing.id);
  expect(await database.getMaterial(outgoing.id)).toBeNull();
});

it('reads complete unpack remarks by material and order without repeating paired labels or mixing scopes', async () => {
  const outgoing = { ...material, id: 'REMARK-MATERIAL', order_no: 'IO-REMARK', traceNo: 'REMARK-ORIGINAL' };
  const firstNote = '第一笔拆包说明\n第二行完整保留';
  const first = await database.saveUnpackOperation({
    material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: 'REMARK-ORIGINAL-1', notes: firstNote,
  });
  await database.saveUnpackOperation({
    material: outgoing, shippedQuantity: 400, remainingQuantity: 600,
    newTraceNo: 'REMARK-ORIGINAL-3', notes: '第二笔拆包说明',
  });
  const base = first.shippedRecord;
  await database.addUnpackRecord({ ...base, pair_id: 'REMARK-OTHER-ORDER',
    order_no: 'IO-OTHER-REMARK', notes: '别的订单备注', new_traceNo: 'REMARK-OTHER-ORDER-1' });
  await database.addUnpackRecord({ ...base, pair_id: 'REMARK-OTHER-WAREHOUSE',
    warehouse_id: 'OTHER-W', notes: '别的仓库备注', new_traceNo: 'REMARK-OTHER-WAREHOUSE-1' });
  const otherMaterial = { ...outgoing, id: 'REMARK-OTHER-MATERIAL', traceNo: 'REMARK-OTHER-ORIGINAL' };
  await database.addMaterialWithOrder(otherMaterial, undefined, warehouse);
  await database.addUnpackRecord({ ...base, original_material_id: otherMaterial.id,
    pair_id: 'REMARK-OTHER-MATERIAL-PAIR', notes: '同型号另一包备注', new_traceNo: 'REMARK-OTHER-MATERIAL-1' });
  await database.addUnpackRecord({ ...base, pair_id: 'REMARK-EMPTY', notes: '  \n  ', new_traceNo: 'REMARK-EMPTY-1' });
  await database.addUnpackRecord({ ...base, pair_id: 'REMARK-LEGACY', warehouse_id: undefined,
    notes: '旧空仓库记录备注', new_traceNo: 'REMARK-LEGACY-1' });

  const remarks = await database.getMaterialRemarks(` ${outgoing.id} `, ` ${outgoing.order_no} `, warehouse.id);
  expect(remarks).toHaveLength(3);
  expect(remarks.map(item => item.notes)).toEqual(expect.arrayContaining([
    firstNote, '第二笔拆包说明', '旧空仓库记录备注',
  ]));
  expect(remarks.every(item => item.label_type === 'shipped')).toBe(true);
  expect(new Set(remarks.map(item => item.pair_id)).size).toBe(remarks.length);
  expect(await database.getMaterialRemarks('MISSING-MATERIAL', outgoing.order_no, warehouse.id)).toEqual([]);
  const otherRemarks = await database.getMaterialRemarks(otherMaterial.id, outgoing.order_no, warehouse.id);
  expect(otherRemarks.map(item => item.notes)).toEqual(['同型号另一包备注']);
});

it('reports a remarks read failure instead of silently treating it as no saved remarks', async () => {
  const reader = jest.spyOn(mockAdapter, 'getAllAsync')
    .mockRejectedValueOnce(new Error('Simulated remarks read failure'));
  try {
    await expect(database.getMaterialRemarks('REMARK-MATERIAL', 'IO-REMARK', warehouse.id))
      .rejects.toThrow('Simulated remarks read failure');
  } finally {
    reader.mockRestore();
  }
  await expect(database.getMaterialRemarks('', 'IO-REMARK', warehouse.id)).rejects.toThrow('缺少物料或订单信息');
});

it('retries one scan event once while accepting identical no-trace physical packs with distinct IDs', async () => {
  const first = { ...material, id: 'EVENT-ONE', order_no: 'IO-EVENT', traceNo: '', quantity: 100,
    customFields: { alpha: '1', beta: '2' } };
  await database.addMaterialWithOrder(first, undefined, warehouse);
  await expect(database.addMaterialWithOrder(first, undefined, warehouse)).resolves.toBe(first.id);
  await expect(database.addMaterialWithOrder({ ...first, customFields: { beta: '2', alpha: '1' } }, undefined, warehouse))
    .resolves.toBe(first.id);
  await database.addMaterialWithOrder({ ...first, id: 'EVENT-TWO' }, undefined, warehouse);
  expect(await database.getMaterialsByOrder(first.order_no, warehouse.id)).toHaveLength(2);
  await expect(database.addMaterialWithOrder({ ...first, quantity: 101 }, undefined, warehouse))
    .rejects.toThrow('内容不同');
  await expect(database.addMaterialWithOrder({ ...first, sourceNo: 'ANOTHER-BOX' }, undefined, warehouse))
    .rejects.toThrow('内容不同');
  await expect(database.addMaterialWithOrder({ ...first, id: 'BAD-QUANTITY', quantity: 0 }, undefined, warehouse))
    .rejects.toThrow('正整数');
  await expect(database.addMaterialWithOrder({ ...first, id: 'BAD-FRACTION', quantity: 1.5 }, undefined, warehouse))
    .rejects.toThrow('正整数');
});

it('commits unpack data and its durable print task together, retains status across restart, and guards claims', async () => {
  const outgoing = { ...material, id: 'OUTBOX-ATOMIC', order_no: 'IO-OUTBOX-ATOMIC', traceNo: 'OUTBOX-T' };
  const split = await database.saveUnpackOperation({
    material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: 'OUTBOX-T-1',
  });
  await database.reinitializeDatabase();
  expect(await database.getUnpackPrintTasks(outgoing.order_no, warehouse.id)).toEqual([
    expect.objectContaining({ pair_id: split.pairId, status: 'pending', attempt_count: 0,
      shipment_record_id: split.shippedRecord.id, remainder_record_id: split.remainingRecord.id,
      model: outgoing.model, shipped_quantity: '1500', remaining_quantity: '1000',
      shipped_traceNo: split.shippedRecord.new_traceNo, remainder_traceNo: split.remainingRecord.new_traceNo }),
  ]);
  expect(await database.getUnpackPrintTask(split.pairId)).toMatchObject({ model: outgoing.model,
    shipped_quantity: '1500', remaining_quantity: '1000' });
  expect((await database.getUnpackPrintTaskRecords(split.pairId)).map(record => record.id))
    .toEqual([split.shippedRecord.id, split.remainingRecord.id]);
  expect(await Promise.all([database.claimUnpackPrintTask(split.pairId), database.claimUnpackPrintTask(split.pairId)]))
    .toEqual([true, false]);
  expect(await database.getUnpackPrintTask(split.pairId)).toMatchObject({ status: 'submitting', attempt_count: 1 });
  await database.updateUnpackPrintTask(split.pairId, { status: 'submitted', last_error: '', submitted_at: '2026-10-13T01:00:00Z' });
  expect(await database.updateUnpackPrintTask(split.pairId, { status: 'failed' }, 'submitting')).toBe(false);
  expect(await database.claimUnpackPrintTask(split.pairId)).toBe(false);
  await database.deleteMaterial(outgoing.id);
  expect(await database.getUnpackPrintTask(split.pairId)).toBeNull();
});

it('allocates trace pairs from the locked snapshot and reuses the committed pair on retry', async () => {
  const first = { ...material, id: 'ALLOC-FIRST', order_no: 'IO-ALLOC-FIRST', traceNo: 'Alloc_%\\Pack -4' };
  const second = { ...material, id: 'ALLOC-SECOND', order_no: 'IO-ALLOC-SECOND', traceNo: 'Alloc_%\\Pack -5' };
  const historical = { ...material, id: 'ALLOC-HISTORY', order_no: 'IO-ALLOC-HISTORY', traceNo: 'OTHER-TRACE' };
  await database.addMaterialWithOrder(historical, undefined, warehouse);
  // A write committed just before confirmation acquires the write transaction must count.
  mockBeforeWriteTransaction = () => {
    sqlite.prepare('UPDATE [出库明细] SET traceNo = ? WHERE id = ?').run(' alloc_%\\pack -9 ', historical.id);
  };
  const split = (scan: typeof first) => database.saveUnpackOperation({
    operationId: `pair:${scan.id}`, material: scan, createMaterial: { material: scan, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000,
  });
  const [firstPair, secondPair] = await Promise.all([split(first), split(second)]);
  expect(firstPair.shippedRecord).toMatchObject({ traceNo: first.traceNo, new_traceNo: 'Alloc_%\\Pack -10' });
  expect(firstPair.remainingRecord).toMatchObject({ traceNo: 'Alloc_%\\Pack -11', new_traceNo: 'Alloc_%\\Pack -11' });
  expect(secondPair.shippedRecord.new_traceNo).toBe('Alloc_%\\Pack -12');
  expect(secondPair.remainingRecord.new_traceNo).toBe('Alloc_%\\Pack -13');
  expect(await split(first)).toEqual(firstPair);
  expect(await database.getUnpackPrintTask(firstPair.pairId)).toMatchObject({
    shipped_traceNo: firstPair.shippedRecord.new_traceNo,
    remainder_traceNo: firstPair.remainingRecord.new_traceNo,
  });
});

it('shares trace registration across label correction and unpack and reuses the correction after reinitializing', async () => {
  const scan = { ...material, id: 'LABEL-TRACE-SPLIT', order_no: 'IO-LABEL-TRACE-SPLIT', traceNo: 'LABEL-TRACE' };
  const ruleId = await database.addRule({ name: '改量追溯码测试', description: '', separator: '&', isActive: true,
    fieldOrder: ['model', 'quantity', 'traceNo'] });
  const build = async (traceNo: string, detect: typeof database.detectRule) => {
    expect((await detect(`TRACE-TEST&25&${traceNo}`))?.id).toBe(ruleId);
    return traceNo;
  };
  const split = await database.saveUnpackOperation({
    material: scan, createMaterial: { material: scan, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000,
  });
  const shippedTraceNo = split.shippedRecord.new_traceNo!;
  const remainderTraceNo = split.remainingRecord.new_traceNo!;
  expect(remainderTraceNo).toBe('LABEL-TRACE-2');
  await expect(database.reserveLabelCorrectionTraceNo(scan.traceNo, shippedTraceNo, build)).resolves.toBeNull();
  await expect(database.reserveLabelCorrectionTraceNo(shippedTraceNo, remainderTraceNo, async () => {
    throw new Error('invalid corrected QR');
  })).rejects.toThrow('invalid corrected QR');
  expect(await database.getNextUnpackIndex(scan.traceNo)).toBe(3);
  await expect(database.reserveLabelCorrectionTraceNo(shippedTraceNo, remainderTraceNo, build))
    .resolves.toBe('LABEL-TRACE-3');
  await database.reinitializeDatabase();
  await expect(database.reserveLabelCorrectionTraceNo(shippedTraceNo, remainderTraceNo, build))
    .resolves.toBe('LABEL-TRACE-3');

  const other = { ...material, id: 'LABEL-TRACE-NEXT', order_no: 'IO-LABEL-TRACE-NEXT', traceNo: 'LABEL-TRACE-0' };
  const next = { material: other, createMaterial: { material: other, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000 };
  await expect(database.saveUnpackOperation({ ...next, newTraceNo: 'LABEL-TRACE-3' }))
    .rejects.toThrow('标签补打登记');
  await expect(database.saveUnpackOperation(next)).resolves.toMatchObject({
    shippedRecord: { new_traceNo: 'LABEL-TRACE-4' },
    remainingRecord: { new_traceNo: 'LABEL-TRACE-5' },
  });
});

it('validates the correction trace table when present and still accepts backups from before it existed', async () => {
  const adapter = mockAdapter as unknown as SQLiteDatabase;
  sqlite.exec('ALTER TABLE [补打追溯码登记] RENAME TO [测试保留的补打追溯码登记]');
  try {
    await expect(database.validateRestoredDatabaseSchema(adapter)).resolves.toBeUndefined();
    sqlite.exec('CREATE TABLE [补打追溯码登记] (source_trace TEXT NOT NULL PRIMARY KEY)');
    await expect(database.validateRestoredDatabaseSchema(adapter))
      .rejects.toThrow('数据库表 补打追溯码登记 缺少字段');
  } finally {
    sqlite.exec('DROP TABLE IF EXISTS [补打追溯码登记]');
    sqlite.exec('ALTER TABLE [测试保留的补打追溯码登记] RENAME TO [补打追溯码登记]');
  }
});

it('rolls back a failed sequence lookup, retries a busy database and generates only a shipped trace for a full split', async () => {
  const scan = { ...material, id: 'TRACE-LOOKUP-RETRY', order_no: 'IO-TRACE-RETRY', traceNo: 'TRACE-RETRY-7' };
  const params = { operationId: 'TRACE-RETRY-PAIR', material: scan, createMaterial: { material: scan, warehouse },
    shippedQuantity: scan.quantity, remainingQuantity: 0 };
  const getAll = mockAdapter.getAllAsync;
  const lookup = jest.spyOn(mockAdapter, 'getAllAsync');
  const failLookupOnce = (error: Error) => {
    lookup.mockImplementation(async (sql, bindings) => {
      if (sql.includes('SELECT traceNo FROM [出库明细] WHERE UPPER(TRIM(traceNo)) >= ?')) {
        lookup.mockImplementation(getAll);
        throw error;
      }
      return getAll(sql, bindings);
    });
  };
  try {
    failLookupOnce(new Error('Simulated sequence read failure'));
    await expect(database.saveUnpackOperation(params)).rejects.toThrow('无法确定拆包序号，请重试');
    expect(await database.getMaterial(scan.id)).toBeNull();
    expect(await database.getUnpackHistoryByMaterialId(scan.id)).toEqual([]);
    expect(await database.getUnpackPrintTask(params.operationId)).toBeNull();

    failLookupOnce(new Error('database is locked'));
    const split = await database.saveUnpackOperation(params);
    expect(split.shippedRecord.new_traceNo).toBe('TRACE-RETRY-8');
    expect(split.remainingRecord).toMatchObject({ new_traceNo: '', new_quantity: '0' });
  } finally {
    lookup.mockRestore();
  }
});

it('keeps the last piece on the remaining label in the durable print payload', async () => {
  const scan = { ...material, id: 'LAST-PIECE', order_no: 'LAST-PIECE-OUT', traceNo: 'LAST-PIECE-T', quantity: 6 };
  const split = await database.saveUnpackOperation({
    material: scan, createMaterial: { material: scan, warehouse }, shippedQuantity: 5, remainingQuantity: 1,
  });
  const sheet = buildUnpackLabelSheet(await database.getUnpackPrintTaskRecords(split.pairId));
  const quantities = sheet.rows.map(row => [row[sheet.headers.indexOf('标签类型')], row[sheet.headers.indexOf('标签数量')]]);
  expect(quantities).toEqual([['发货标签', 5], ['剩余标签', 1]]);
});

it('rolls back the material and both unpack labels if durable print task creation fails', async () => {
  const outgoing = { ...material, id: 'OUTBOX-ROLLBACK', order_no: 'IO-OUTBOX-ROLLBACK', traceNo: 'ROLLBACK-T' };
  const params = {
    operationId: 'OUTBOX-ROLLBACK-PAIR', material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000,
  };
  mockOutboxWriteFailure = true;
  try {
    await expect(database.saveUnpackOperation(params)).rejects.toThrow('Simulated outbox write failure');
  } finally { mockOutboxWriteFailure = false; }
  expect(await database.getMaterial(outgoing.id)).toBeNull();
  expect(await database.getUnpackHistoryByMaterialId(outgoing.id)).toEqual([]);
  expect(await database.getUnpackPrintTasks(outgoing.order_no, warehouse.id)).toEqual([]);
  const retried = await database.saveUnpackOperation(params);
  expect(retried.shippedRecord.new_traceNo).toBe('ROLLBACK-T-1');
  expect(retried.remainingRecord.new_traceNo).toBe('ROLLBACK-T-2');
});

it('marks historical pairs as unverified without automatically claiming them and validates label ownership', async () => {
  const outgoing = { ...material, id: 'OUTBOX-LEGACY', order_no: 'IO-OUTBOX-LEGACY', traceNo: 'LEGACY-T' };
  const split = await database.saveUnpackOperation({
    material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: 'LEGACY-T-1',
  });
  sqlite.prepare('DELETE FROM [拆包打印任务] WHERE pair_id = ?').run(split.pairId);
  const exec = jest.spyOn(mockAdapter, 'execAsync');
  try {
    const [tasks, sameTasks] = await Promise.all([
      database.getUnpackPrintTasks(outgoing.order_no, warehouse.id),
      database.getUnpackPrintTasks(outgoing.order_no, warehouse.id),
    ]);
    expect(tasks).toEqual([expect.objectContaining({ pair_id: split.pairId, status: 'failed', attempt_count: 0,
      last_error: expect.stringContaining('先核对') })]);
    expect(sameTasks).toEqual(tasks);
    expect(exec.mock.calls.filter(([sql]) => sql === 'BEGIN IMMEDIATE TRANSACTION')).toHaveLength(1);
    exec.mockClear();
    await expect(database.getUnpackPrintTasks(outgoing.order_no, warehouse.id)).resolves.toEqual(tasks);
    await expect(database.getUnpackPrintTasks('OUTBOX-ABSENT', warehouse.id)).resolves.toEqual([]);
    expect(exec).not.toHaveBeenCalledWith('BEGIN IMMEDIATE TRANSACTION');
  } finally {
    exec.mockRestore();
  }
  sqlite.prepare('UPDATE [拆包记录] SET warehouse_id = ? WHERE id = ?').run('OTHER-W', split.remainingRecord.id);
  await expect(database.getUnpackPrintTaskRecords(split.pairId)).rejects.toThrow('归属已变化');
});

it('uses fresh rule parameters after a lock rolls back a prepared update', async () => {
  const id = await database.addRule({
    name: 'Rule retry fixture', description: '', separator: '^',
    fieldOrder: ['model', 'quantity'], isActive: true,
  });
  mockFailAfterWrite = sql => sql.startsWith('UPDATE [扫码解析规则] SET is_active = ?');
  try {
    await database.updateRule(id, { isActive: false });
    expect(mockFailAfterWrite).toBeUndefined();
    expect(await database.getRuleById(id)).toMatchObject({ isActive: false });
  } finally {
    mockFailAfterWrite = undefined;
  }
});

it('returns only the committed material binding import counts and conflicts after retry', async () => {
  await database.addInventoryBinding({ scan_model: 'RETRY-BIND-ORIGINAL', inventory_code: 'RETRY-BIND-EXISTS' });
  mockFailAfterWrite = (sql, params) => sql.startsWith('INSERT INTO [物料绑定]') && params[3] === 'RETRY-BIND-B';
  try {
    const result = await database.importInventoryBindings([
      { scan_model: 'RETRY-BIND-CONFLICT', inventory_code: 'RETRY-BIND-EXISTS' },
      { scan_model: 'RETRY-BIND-A', inventory_code: 'RETRY-BIND-A' },
      { scan_model: 'RETRY-BIND-B', inventory_code: 'RETRY-BIND-B' },
    ]);
    expect(mockFailAfterWrite).toBeUndefined();
    expect(result).toMatchObject({ inserted: 2, updated: 0, unchanged: 0,
      conflicts: [expect.stringContaining('RETRY-BIND-CONFLICT')] });
    expect(await database.getInventoryBindingByCode('RETRY-BIND-B')).toMatchObject({ scan_model: 'RETRY-BIND-B' });
  } finally {
    mockFailAfterWrite = undefined;
  }
});

it('returns only the committed inbound and count row IDs after retry', async () => {
  const inboundNo = 'RETRY-INBOUND';
  const checkNo = 'RETRY-COUNT';
  const inbound = ['A', 'B'].map(suffix => ({
    ...receipt, inbound_no: inboundNo, id: `${inboundNo}-${suffix}`, traceNo: '',
  }));
  const counts = ['A', 'B'].map(suffix => ({
    ...common, check_no: checkNo, id: `${checkNo}-${suffix}`, scan_model: 'DEMO', check_type: 'whole' as const,
    check_date: '2026-12-11',
  }));
  try {
    mockFailAfterWrite = (sql, params) => sql.includes('INSERT INTO [入库记录]') && params[0] === inbound[1].id;
    await expect(database.addInboundRecordsBatch(inbound)).resolves.toEqual(inbound.map(row => row.id));
    expect(mockFailAfterWrite).toBeUndefined();
    mockFailAfterWrite = (sql, params) => sql.includes('INSERT INTO [盘点记录]') && params[0] === counts[1].id;
    await expect(database.addInventoryCheckRecordsBatch(counts)).resolves.toEqual({
      ids: counts.map(row => row.id), checkNo, reusedExisting: false,
    });
    expect(mockFailAfterWrite).toBeUndefined();
    expect((await database.getInboundRecordsByNo(inboundNo, warehouse.id)).map(row => row.id).sort())
      .toEqual(inbound.map(row => row.id));
    expect((await database.getInventoryCheckRecordsByNo(checkNo, warehouse.id)).map(row => row.id).sort())
      .toEqual(counts.map(row => row.id));
  } finally {
    mockFailAfterWrite = undefined;
  }
});

it('reports exact, generic and missing inventory bindings while keeping existing fallback compatible', async () => {
  await database.addInventoryBinding({ scan_model: 'MATCH-DEMO', version: '', inventory_code: 'MATCH-GENERIC' });
  await database.addInventoryBinding({ scan_model: 'MATCH-DEMO', version: 'V1', inventory_code: 'MATCH-EXACT' });
  expect(await database.getInventoryBindingMatchByModel('match-demo', 'v1'))
    .toEqual({ inventoryCode: 'MATCH-EXACT', matchKind: 'exact' });
  expect(await database.getInventoryBindingMatchByModel('MATCH-DEMO', 'V2'))
    .toEqual({ inventoryCode: 'MATCH-GENERIC', matchKind: 'generic' });
  expect(await database.getInventoryCodeByModel('MATCH-DEMO', 'V2')).toBe('MATCH-GENERIC');
  expect(await database.getInventoryBindingMatchByModel('MATCH-MISSING', 'V2'))
    .toEqual({ inventoryCode: null, matchKind: 'none' });
});

it('retries the same exact version and only falls back after a successful miss', async () => {
  const model = 'MATCH-READ-ERROR';
  await database.addInventoryBinding({ scan_model: model, version: '', inventory_code: 'READ-GENERIC' });
  await database.addInventoryBinding({ scan_model: model, version: 'V1', inventory_code: 'READ-EXACT' });
  const read = jest.spyOn(mockAdapter, 'getFirstAsync').mockRejectedValueOnce(new Error('database is locked'));
  try {
    await expect(database.getInventoryBindingMatchByModel(model, 'V1')).resolves.toEqual({
      inventoryCode: 'READ-EXACT', matchKind: 'exact',
    });
    expect(read.mock.calls.map(([, params]) => params)).toEqual([[model, 'V1'], [model, 'V1']]);
    read.mockClear().mockRejectedValue(new Error('database is locked'));
    await expect(database.getInventoryCodeByModel(model, 'V1')).rejects.toThrow('物料绑定读取失败');
    expect(read.mock.calls.length).toBeGreaterThan(1);
    expect(read.mock.calls.every(([, params]) => params?.[1] === 'V1')).toBe(true);
  } finally { read.mockRestore(); }
});

it('accepts full database backups with or without the retired placeholder table', async () => {
  expect(retiredPlaceholderTables()).toEqual([]);
  await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
    .resolves.toBeUndefined();
  createLegacyPlaceholderTables();
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .resolves.toBeUndefined();
    await database.reinitializeDatabase();
    expect(retiredPlaceholderTables()).toEqual([]);
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .resolves.toBeUndefined();
  } finally {
    sqlite.exec('DROP TABLE IF EXISTS [规则占位字段]; DROP TABLE IF EXISTS custom_fields');
  }
});

it('accepts a valid older native backup without the optional print task table', async () => {
  sqlite.exec('ALTER TABLE [拆包打印任务] RENAME TO [测试保留的拆包打印任务]');
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .resolves.toBeUndefined();
  } finally {
    sqlite.exec('ALTER TABLE [测试保留的拆包打印任务] RENAME TO [拆包打印任务]');
  }
});

it('rejects a present but incomplete optional print task table before restoring a native backup', async () => {
  sqlite.exec('ALTER TABLE [拆包打印任务] RENAME TO [测试保留的拆包打印任务]');
  sqlite.exec('CREATE TABLE [拆包打印任务] (pair_id TEXT PRIMARY KEY)');
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .rejects.toThrow('数据库表 拆包打印任务 缺少字段: order_no');
  } finally {
    sqlite.exec('DROP TABLE [拆包打印任务]');
    sqlite.exec('ALTER TABLE [测试保留的拆包打印任务] RENAME TO [拆包打印任务]');
  }
  await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
    .resolves.toBeUndefined();
});

it('checks persisted inbound columns while accepting an additive column that initialization can recreate', async () => {
  const adapter = mockAdapter as unknown as SQLiteDatabase;
  sqlite.exec('SAVEPOINT restore_business_columns');
  try {
    sqlite.exec('ALTER TABLE [入库记录] DROP COLUMN erp_account_key');
    await expect(database.validateRestoredDatabaseSchema(adapter)).resolves.toBeUndefined();
    sqlite.exec('ALTER TABLE [入库记录] DROP COLUMN warehouse_name');
    await expect(database.validateRestoredDatabaseSchema(adapter)).rejects.toThrow('入库记录 缺少字段: warehouse_name');
  } finally {
    sqlite.exec('ROLLBACK TO restore_business_columns; RELEASE restore_business_columns');
  }
});

it('rejects orphan binding versions that were written with foreign-key enforcement disabled', async () => {
  const adapter = mockAdapter as unknown as SQLiteDatabase;
  sqlite.exec('PRAGMA foreign_keys = OFF; SAVEPOINT restore_binding_parent');
  try {
    sqlite.prepare('INSERT INTO [物料绑定版本] (binding_id, version) VALUES (?, ?)')
      .run('RESTORE-MISSING-BINDING', 'V1');
    await expect(database.validateRestoredDatabaseSchema(adapter)).rejects.toThrow('数据库关联校验失败');
  } finally {
    sqlite.exec('ROLLBACK TO restore_binding_parent; RELEASE restore_binding_parent; PRAGMA foreign_keys = ON');
  }
});

it('checks that internal label operation records name registered packages', async () => {
  const adapter = mockAdapter as unknown as SQLiteDatabase;
  sqlite.exec('SAVEPOINT restore_label_parent');
  try {
    sqlite.prepare('INSERT INTO [出库明细] (id, model, scanned_at, package_key) VALUES (?, ?, ?, ?)')
      .run('RESTORE-MISSING-PACKAGE', 'IC', '2026-12-11', internalLabelPackageKey('MISSING-PACKAGE'));
    await expect(database.validateRestoredDatabaseSchema(adapter)).rejects.toThrow('出库明细引用了不存在的内部标签包装');
  } finally {
    sqlite.exec('ROLLBACK TO restore_label_parent; RELEASE restore_label_parent');
  }
});

const returnMaterial = (id: string, traceNo: string, quantity = 100, customer = '客户 A') => ({
  ...material, id, order_no: `RETURN-${id}`, customer_name: customer,
  inventory_code: `RETURN-CODE-${traceNo || id}`, traceNo, quantity,
});

const splitForTransfer = async (id: string) => {
  const source = returnMaterial(id, id);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const other = { id: 'TRANSFER-W', name: '调拨仓' };
  const sale = { ...source, id: id + '-next', order_no: id + '-next', quantity: 60,
    traceNo: split.remainingRecord.new_traceNo.toLowerCase(), warehouse_id: other.id, warehouse_name: other.name };
  const check = (quantity = 60, scope = warehouse) => database.checkMaterialExists(
    id + '-new', sale.model, sale.batch, undefined, sale.traceNo, String(quantity), scope.id);
  return { source, split, other, sale, check };
};

it('checks the whole remainder in the write transaction, including new orders and another split', async () => {
  const { source, other, sale, check } = await splitForTransfer('BALANCE');
  for (const quantity of [59, 61]) {
    expect(await check(quantity, other)).toMatchObject({ canRescan: false, warning: expect.stringContaining('60') });
    await expect(database.addMaterialWithOrder({ ...sale, quantity }, '', other)).rejects.toThrow('60');
  }
  await expect(database.addMaterialWithOrder({ ...sale, inventory_code: 'OTHER' }, '', other)).rejects.toThrow('物料');
  const wrong = { ...sale, quantity: 70 };
  await expect(database.saveUnpackOperation({ material: wrong, createMaterial: { material: wrong, warehouse: other },
    shippedQuantity: 30, remainingQuantity: 40 })).rejects.toThrow('60');
  expect(await database.getMaterial(sale.id)).toBeNull();
  expect(await database.getOrder(sale.order_no, other.id)).toBeNull();
  expect(await check()).toMatchObject({ canRescan: true });
  expect(await check(60, other)).toMatchObject({ canRescan: true });
  await database.addMaterialWithOrder(sale, sale.customer_name, other);
  await expect(database.addMaterialWithOrder(sale, sale.customer_name, other)).resolves.toBe(sale.id);
  expect(await check()).toMatchObject({ canRescan: false });
  await expect(database.addMaterialWithOrder({ ...sale, id: 'LATE-WRITE', order_no: 'LATE-WRITE',
    warehouse_id: warehouse.id, warehouse_name: warehouse.name }, '', warehouse)).rejects.toThrow('已出库');
  await expect(database.saveUnpackOperation({ material: source, shippedQuantity: 10, remainingQuantity: 50 }))
    .rejects.toThrow('已出库');
  await expect(database.deleteMaterial(source.id)).rejects.toThrow('后续出库');
  await database.deleteMaterial(sale.id);
  expect(await check()).toMatchObject({ canRescan: true });
});

it('keeps the original split and print job when a different warehouse splits the remainder again', async () => {
  const { source, split, sale, other, check } = await splitForTransfer('REPACK');
  const next = await database.saveUnpackOperation({
    material: sale, createMaterial: { material: sale, warehouse: other }, shippedQuantity: 10, remainingQuantity: 50,
  });
  expect(await check()).toMatchObject({ canRescan: false });
  await expect(database.deleteOrder(source.order_no, warehouse.id)).rejects.toThrow('后续出库');
  await expect(database.deleteUnpackRecords([split.shippedRecord.id])).rejects.toThrow('后续出库');
  expect(await database.getUnpackPrintTask(split.pairId)).not.toBeNull();
  expect(await database.getUnpackPrintTaskRecords(split.pairId)).toHaveLength(2);
  expect(await database.checkMaterialExists('THIRD', sale.model, sale.batch, undefined,
    next.remainingRecord.new_traceNo, '50', warehouse.id)).toMatchObject({ canRescan: true });
  await database.deleteMaterial(sale.id);
  await database.deleteOrder(source.order_no, warehouse.id);
  expect(await database.getUnpackPrintTask(split.pairId)).toBeNull();
});

it('protects a shipped child used across warehouses, including older labels without new_traceNo', async () => {
  const { source, split, sale, other } = await splitForTransfer('SHIPPED-TRANSFER');
  const shipped = { ...sale, traceNo: split.shippedRecord.new_traceNo.toLowerCase(), quantity: 40 };
  await database.addMaterialWithOrder(shipped, '', other);
  await expect(database.deleteOrder(source.order_no, warehouse.id)).rejects.toThrow('后续出库');
  sqlite.prepare('UPDATE [拆包记录] SET traceNo = new_traceNo, new_traceNo = NULL WHERE id = ?')
    .run(split.shippedRecord.id);
  await expect(database.deleteMaterial(source.id)).rejects.toThrow('后续出库');
  await database.deleteMaterial(sale.id);
  await database.deleteMaterial(source.id);
});

it('accepts a direct return of a transferred remainder exactly up to its available credit', async () => {
  const { other, sale, check } = await splitForTransfer('TRANSFER-RETURN');
  await database.addMaterialWithOrder(sale, sale.customer_name, other);
  await database.saveSalesReturnWithOrder({
    material: { ...sale, id: 'TRANSFER-IN', order_no: 'TRANSFER-IN', quantity: 30 }, requiredQuantity: 30,
  });
  expect(await check(30, other)).toMatchObject({ canRescan: true });
  expect(await check(60, warehouse)).toMatchObject({ canRescan: false });
  await database.addMaterialWithOrder({ ...sale, id: 'TRANSFER-RESALE', order_no: 'TRANSFER-RESALE', quantity: 30 },
    sale.customer_name, other);
  expect(await check(30, other)).toMatchObject({ canRescan: false });
});

it('rejects a valid revised internal label above the original shipment quantity', async () => {
  const { createInternalLabelTasks }: typeof import('../internalLabels') = require('../internalLabels');
  const { prepareLabelReprint, applyLabelQuantityCorrection }: typeof import('../labelReprint') = require('../labelReprint');
  const stock = { accountKey: account, warehouseName: warehouse.name, warehouseCode: '001',
    inventoryCode: 'IC.HLS-RETURN-CAP', inventoryName: '测试内标', specification: 'SOIC8', quantity: 40 } as const;
  const [original] = await createInternalLabelTasks(stock, [40]);
  const outgoing = { ...material, id: 'HLS-RETURN-CAP-SALE', order_no: 'HLS-RETURN-CAP-SALE', customer_name: '客户 A',
    inventory_code: stock.inventoryCode, model: stock.inventoryName, traceNo: '', quantity: 40,
    raw_content: original.sourceQr, package_key: internalLabelPackageKey(original.internalPackageId!) };
  await database.addMaterialWithOrder(outgoing, outgoing.customer_name, warehouse);

  const revise = async (sourceQr: string, quantity: number) => {
    const correction = await applyLabelQuantityCorrection(await prepareLabelReprint(sourceQr), quantity);
    await database.storeInternalLabelPrintTask({ ...correction, status: 'submitted', printedCopies: 1 });
    await database.finishInternalLabelCorrection(correction.id, true);
    return correction.sourceQr;
  };
  const oversizedQr = await revise(original.sourceQr, 70);
  const returned = { ...outgoing, id: 'HLS-RETURN-CAP-RECEIPT', order_no: 'HLS-RETURN-CAP-RECEIPT' };
  await expect(database.saveSalesReturnWithOrder({ material: { ...returned, quantity: 70, raw_content: oversizedQr },
    requiredQuantity: 100 })).rejects.toThrow('原发货 40、本次最多可退 40');
  expect(await database.getSalesReturnById(returned.id)).toBeNull();

  const validQr = await revise(oversizedQr, 40);
  await expect(database.saveSalesReturnWithOrder({ material: { ...returned, raw_content: validQr }, requiredQuantity: 100 }))
    .resolves.toMatchObject({ quantity: 40, source_kind: 'trace_matched', source_material_ids: [outgoing.id] });
});

it('rejects a split source trace for a sales return and accepts the actual shipped child', async () => {
  const source = returnMaterial('RETURN-SPLIT-SOURCE', 'RETURN-SPLIT-LABEL', 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const incoming = { ...source, id: 'RETURN-SPLIT-OLD', order_no: 'RETURN-SPLIT-TEST' };
  await expect(database.checkSalesReturnSource({
    traceNo: source.traceNo, inventoryCode: source.inventory_code, customerName: source.customer_name,
  })).rejects.toThrow('扫描实际发货子标签');
  await expect(database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 150 }))
    .rejects.toThrow('扫描实际发货子标签');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, id: 'RETURN-SPLIT-OVER-LIMIT', traceNo: split.shippedRecord.new_traceNo, quantity: 41 },
    requiredQuantity: 150,
  })).rejects.toThrow('原发货 40、本次最多可退 40');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, id: 'RETURN-SPLIT-CHILD', traceNo: split.shippedRecord.new_traceNo, quantity: 40 },
    requiredQuantity: 150,
  })).resolves.toMatchObject({ quantity: 40, source_kind: 'trace_matched', source_material_ids: [source.id] });
  expect(await database.getSalesReturnById(incoming.id)).toBeNull();
});

it('uses the final traced child shipment quantity instead of the parent’s aggregate after several splits', async () => {
  const source = returnMaterial('RETURN-FINAL-SPLIT-SOURCE', 'RETURN-FINAL-SPLIT-TRACE');
  await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 60, remainingQuantity: 40,
  });
  const latest = await database.saveUnpackOperation({ material: source, shippedQuantity: 40, remainingQuantity: 0 });
  expect(await database.getMaterial(source.id)).toMatchObject({ quantity: 100, traceNo: latest.shippedRecord.new_traceNo });

  const incoming = { ...source, id: 'RETURN-FINAL-SPLIT-RECEIPT', order_no: 'RETURN-FINAL-SPLIT-RECEIPT',
    traceNo: latest.shippedRecord.new_traceNo };
  await expect(database.saveSalesReturnWithOrder({ material: { ...incoming, quantity: 41 }, requiredQuantity: 100 }))
    .rejects.toThrow('原发货 40、本次最多可退 40');
  await expect(database.saveSalesReturnWithOrder({ material: { ...incoming, quantity: 40 }, requiredQuantity: 100 }))
    .resolves.toMatchObject({ quantity: 40, source_material_ids: [source.id] });
});

it('accepts a split remainder for return only after a separate shipment to its actual customer', async () => {
  const source = returnMaterial('REMAINDER-PARENT', 'REMAINDER-ORIGINAL', 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const traceNo = split.remainingRecord.new_traceNo.toLowerCase();
  const returned = { ...source, traceNo, quantity: 60, id: 'REMAINDER-RETURN', order_no: 'REMAINDER-RETURN' };
  const lookup = { traceNo, inventoryCode: source.inventory_code, customerName: source.customer_name };
  await expect(database.checkSalesReturnSource(lookup)).rejects.toThrow('余料标签');
  await expect(database.saveSalesReturnWithOrder({ material: returned, requiredQuantity: 100 })).rejects.toThrow('余料标签');
  expect(await database.getSalesReturnById(returned.id)).toBeNull();
  const sale = { ...returned, id: 'REMAINDER-SOLD', order_no: 'REMAINDER-SOLD', customer_name: '客户 B' };
  await database.addMaterialWithOrder(sale, sale.customer_name, warehouse);
  await expect(database.checkSalesReturnSource(lookup)).rejects.toThrow('对应客户 客户 B');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...returned, customer_name: sale.customer_name }, requiredQuantity: 100,
  })).resolves.toMatchObject({ source_kind: 'trace_matched', source_material_ids: [sale.id] });
});

it.each(['current', 'legacy'])('keeps the original split when a subsequent outbound used a case variant of its %s remaining trace', async labelVersion => {
  const source = returnMaterial(`DEPENDENCY-SOURCE-${labelVersion}`, `DEPENDENCY-TRACE-${labelVersion}`, 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const legacyTrace = labelVersion === 'legacy';
  if (legacyTrace) sqlite.prepare("UPDATE [拆包记录] SET new_traceNo = '' WHERE id = ?").run(split.remainingRecord.id);
  const traceNo = legacyTrace ? split.remainingRecord.traceNo : split.remainingRecord.new_traceNo;
  const sale = { ...source, id: `DEPENDENCY-RESALE-${labelVersion}`, order_no: `DEPENDENCY-RESALE-${labelVersion}`,
    quantity: 60, traceNo: traceNo.toLowerCase() };
  await database.addMaterialWithOrder(sale, sale.customer_name, warehouse);
  await expect(database.deleteMaterial(source.id)).rejects.toThrow('后续出库');
  await expect(database.deleteUnpackRecord(split.shippedRecord.id)).rejects.toThrow('后续出库');
  await expect(database.deleteOrder(source.order_no, warehouse.id)).rejects.toThrow('后续出库');
  expect(await database.getMaterial(source.id)).not.toBeNull();
  expect(await database.getUnpackPrintTask(split.pairId)).not.toBeNull();
  await database.deleteMaterial(sale.id);
  await database.deleteUnpackRecord(split.shippedRecord.id);
  expect(await database.getMaterial(source.id)).toBeNull();
});

it.each([
  ['receipt detail', 'shipped', 'inbound', 'material', false],
  ['count with a legacy label', 'shipped', 'inventory', 'order', true],
  ['count with a remainder label', 'remaining', 'inventory', 'label', false],
] as const)('protects a trace-only split child referenced by %s', async (name, childType, referenceType, deletion, legacyTrace) => {
  const id = `TRACE-DEPENDENCY-${name}`;
  const source = returnMaterial(id, `SPLIT-${id}`, 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const child = childType === 'shipped' ? split.shippedRecord : split.remainingRecord;
  expect(child.package_key).toBeFalsy();
  if (legacyTrace) sqlite.prepare("UPDATE [拆包记录] SET new_traceNo = '' WHERE id = ?").run(child.id);
  const trace = legacyTrace ? child.traceNo : child.new_traceNo;
  const downstream = { ...common, id: `NEXT-${id}`, traceNo: ` ${trace.toLowerCase()} `,
    quantity: Number(child.new_quantity), warehouse_id: 'TRACE-DESTINATION', warehouse_name: '接收仓' };
  if (referenceType === 'inbound') {
    await database.addInboundRecord({ ...receipt, ...downstream, inbound_no: downstream.id });
  } else {
    await database.addInventoryCheckRecord({ ...downstream, scan_model: source.model, check_no: downstream.id,
      check_type: 'whole', check_date: '2026-09-10' });
  }

  const deleteSplit = () => {
    if (deletion === 'order') return database.deleteOrder(source.order_no, warehouse.id);
    if (deletion === 'label') return database.deleteUnpackRecord(child.id);
    return database.deleteMaterial(source.id);
  };
  await expect(deleteSplit()).rejects.toThrow('拆包后的标签已有入库或盘点记录');
  expect(await database.getMaterial(source.id)).not.toBeNull();
  expect(await database.getOrder(source.order_no, warehouse.id)).not.toBeNull();
  expect(await database.getUnpackPrintTaskRecords(split.pairId)).toHaveLength(2);
  expect(await database.getUnpackPrintTask(split.pairId)).not.toBeNull();

  if (referenceType === 'inbound') await database.deleteInboundRecord(downstream.id);
  else await database.deleteInventoryCheckRecord(downstream.id);
  await deleteSplit();
  expect(await database.getMaterial(source.id)).toBeNull();
  expect(await database.getUnpackHistoryByMaterialId(source.id)).toHaveLength(0);
  expect(await database.getUnpackPrintTask(split.pairId)).toBeNull();
});

it('does not mistake the original pack count for a downstream count of an unprinted zero remainder', async () => {
  const source = returnMaterial('ZERO-REMAINDER-DELETE', 'ZERO-REMAINDER-TRACE');
  const count = { ...common, id: 'ZERO-REMAINDER-PREVIOUS-COUNT', scan_model: source.model,
    inventory_code: source.inventory_code, traceNo: source.traceNo, quantity: source.quantity,
    check_no: 'ZERO-REMAINDER-PREVIOUS-COUNT', check_type: 'whole' as const, check_date: '2026-09-10' };
  await database.addInventoryCheckRecord(count);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: source.quantity, remainingQuantity: 0,
  });
  expect(split.remainingRecord).toMatchObject({ new_traceNo: '', new_quantity: '0' });

  await database.deleteMaterial(source.id);

  expect(await database.getInventoryCheckRecordsByNo(count.check_no, warehouse.id)).toHaveLength(1);
  expect(await database.getUnpackPrintTask(split.pairId)).toBeNull();
});

it('protects retained split labels on whole-order deletion and removes the print job only after dependencies are gone', async () => {
  const source = returnMaterial('RETAINED-PARENT', 'MIXED-PARENT', 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  const later = { ...source, id: 'RETAINED-LATER', order_no: 'RETAINED-LATER', quantity: 60,
    traceNo: split.remainingRecord.new_traceNo.toLowerCase() };
  await database.addMaterialWithOrder(later, later.customer_name, warehouse);
  // Older data can retain the label pair and print task without the source detail.
  sqlite.prepare('DELETE FROM [出库明细] WHERE id = ?').run(source.id);
  await expect(database.deleteOrder(source.order_no, warehouse.id)).rejects.toThrow('后续出库');
  expect(await database.getUnpackPrintTaskRecords(split.pairId)).toHaveLength(2);
  expect(await database.getUnpackPrintTask(split.pairId)).not.toBeNull();
  expect(await database.getMaterial(later.id)).not.toBeNull();
  await database.deleteMaterial(later.id);
  // An inconsistent legacy pair must not let one warehouse erase the other's label.
  sqlite.prepare('UPDATE [拆包记录] SET warehouse_id = ? WHERE id = ?').run('OTHER-W', split.remainingRecord.id);
  await expect(database.deleteOrder(source.order_no, warehouse.id)).rejects.toThrow('归属不一致');
  expect(await database.getUnpackPrintTask(split.pairId)).not.toBeNull();
  expect(await database.getUnpackHistoryByMaterialId(source.id)).toHaveLength(1);
  sqlite.prepare('UPDATE [拆包记录] SET warehouse_id = ? WHERE id = ?').run(warehouse.id, split.remainingRecord.id);
  await database.deleteOrder(source.order_no, warehouse.id);
  expect(await database.getUnpackHistoryByMaterialId(source.id)).toHaveLength(0);
  expect(await database.getUnpackPrintTask(split.pairId)).toBeNull();
});

it('finds retained mixed-case shipment history by either the original trace or the printed trace', async () => {
  const source = returnMaterial('CASE-HISTORY', 'Case-History', 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  sqlite.prepare('UPDATE [拆包记录] SET traceNo = ?, new_traceNo = ? WHERE id = ?')
    .run(' Case-History ', ' Case-History-1 ', split.shippedRecord.id);
  for (const trace of ['CASE-HISTORY', 'case-history-1']) {
    expect((await database.getUnpackHistoryByTraceNo(trace)).map(row => row.id)).toEqual([split.shippedRecord.id]);
  }
});

it('accepts a legacy shipment trace when its split record has no separate shipped child code', async () => {
  const source = returnMaterial('RETURN-LEGACY-SOURCE', 'RETURN-LEGACY-SPLIT', 100);
  const split = await database.saveUnpackOperation({
    material: source, createMaterial: { material: source, customerName: source.customer_name, warehouse },
    shippedQuantity: 40, remainingQuantity: 60,
  });
  sqlite.prepare("UPDATE [拆包记录] SET new_traceNo = '' WHERE id = ?").run(split.shippedRecord.id);
  const incoming = { ...source, id: 'RETURN-LEGACY-OLD', order_no: 'RETURN-LEGACY-TEST', quantity: 40 };
  await expect(database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 150 }))
    .resolves.toMatchObject({ quantity: 40, source_kind: 'trace_matched' });
});

it('immediately makes 8000 of a 10000 return available and leaves sales exports unchanged', async () => {
  const source = returnMaterial('PARTIAL-SOURCE', 'PARTIAL-TRACE', 8000);
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  const incoming = { ...source, id: 'PARTIAL-RETURN', order_no: 'RETURN-PARTIAL-10000' };
  const before = await database.getOutboundExportRows();
  const saved = await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 10000 });
  expect(saved).toMatchObject({ quantity: 8000, operation_type: 'sales_return', source_kind: 'trace_matched' });
  expect(await database.getReturnedTraceAllowance(source.traceNo, source.inventory_code, warehouse.id))
    .toEqual({ quantity: 8000, hasHistory: true });
  expect(await database.getOutboundExportRows()).toEqual(before);
  expect(await database.getMaterialsByOrder(incoming.order_no, warehouse.id)).toEqual([]);
  expect(await database.getQueryMaterialsByOrder(incoming.order_no, warehouse.id)).toEqual([saved]);
  expect(await database.getQueryOrder(incoming.order_no, warehouse.id)).toMatchObject({ operation_type: 'sales_return' });
  expect((await database.getQueryFilteredOrders({ warehouseId: warehouse.id, searchText: incoming.order_no })))
    .toEqual([expect.objectContaining({ order_no: incoming.order_no, operation_type: 'sales_return' })]);
  expect(await database.getMaterial(saved.id)).toEqual(saved);
  await expect(database.deleteMaterial(source.id)).rejects.toThrow('已关联销售退货');
});

it('credits separate returned packs against one 10-piece line and consumes each allowance once', async () => {
  const inventoryCode = 'RETURN-TEN-CODE';
  for (const [index, pcs] of [4, 3, 3].entries()) {
    const source = { ...returnMaterial('TEN-' + index, 'TEN-TRACE-' + index, pcs),
      inventory_code: inventoryCode, order_no: 'TEN-OUT' };
    await database.addMaterialWithOrder(source, source.customer_name, warehouse);
    if (index === 2) continue;
    const received = { ...source, order_no: 'TEN-RETURN', id: 'TEN-RETURN-' + index };
    await database.saveSalesReturnWithOrder({ material: received, requiredQuantity: 10 });
  }
  const records = await database.getSalesReturnsByOrder('TEN-RETURN', warehouse.id);
  expect(records.reduce((sum, row) => sum + Number(row.quantity), 0)).toBe(7);
  for (const row of records) {
    const resale = { ...material, id: 'RESALE-' + row.id, inventory_code: inventoryCode,
      traceNo: row.traceNo!, order_no: 'TEN-RESALE', quantity: Number(row.quantity) };
    expect((await database.getReturnedTraceAllowance(resale.traceNo, inventoryCode, warehouse.id)).quantity).toBe(resale.quantity);
    await database.addMaterialWithOrder(resale, '客户 B', warehouse);
    await database.addMaterialWithOrder(resale, '客户 B', warehouse);
    expect((await database.getReturnedTraceAllowance(resale.traceNo, inventoryCode, warehouse.id)).quantity).toBe(0);
    await expect(database.addMaterialWithOrder({ ...resale, id: 'EXTRA-' + row.id, order_no: 'TEN-EXTRA' }, '客户 B', warehouse)).rejects.toThrow();
  }
});

it('checks the whole trace history by customer and inventory while allowing unknown traces', async () => {
  const source = returnMaterial('CUSTOMER-SOURCE', 'CUSTOMER-TRACE');
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  await expect(database.saveSalesReturnWithOrder({
    material: { ...source, id: 'WRONG-CUSTOMER', order_no: 'RETURN-WRONG', customer_name: '客户 B' }, requiredQuantity: 100,
  })).rejects.toThrow('对应客户 客户 A');
  await expect(database.checkSalesReturnSource({ traceNo: source.traceNo,
    inventoryCode: 'OTHER-CODE', customerName: source.customer_name })).rejects.toThrow('其他存货编码');
  const unknown = returnMaterial('UNKNOWN-RETURN', 'UNKNOWN-TRACE', 100, '客户 B');
  const saved = await database.saveSalesReturnWithOrder({ material: unknown, requiredQuantity: 100 });
  expect(saved).toMatchObject({ source_kind: 'trace_unknown', source_material_ids: [] });
  expect(saved.notes).toContain('历史来源未知');
});

it('keeps same-event returns idempotent, rejects same-order traces and checks total received quantity', async () => {
  const incoming = { ...returnMaterial('RETURN-EVENT', 'RETURN-EVENT-TRACE', 80), separator: ',', customFields: { po: 'PO-ONE' } };
  const first = await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  expect(await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 })).toEqual(first);
  expect((await database.getSalesReturnById(incoming.id))?.separator).toBe(',');
  await expect(database.saveSalesReturnWithOrder({ material: { ...incoming, separator: '/' }, requiredQuantity: 100 }))
    .rejects.toThrow('内容不同');
  await expect(database.saveSalesReturnWithOrder({ material: { ...incoming, customFields: { po: 'PO-TWO' } }, requiredQuantity: 100 }))
    .rejects.toThrow('内容不同');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, id: 'DUPLICATE-RETURN-EVENT' }, requiredQuantity: 100,
  })).rejects.toThrow('已在本退货单登记');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, id: 'ANOTHER-RETURN-EVENT', traceNo: 'ANOTHER-RETURN-TRACE', quantity: 21 }, requiredQuantity: 100,
  })).rejects.toThrow('超出应退数量');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, quantity: 81 }, requiredQuantity: 100,
  })).rejects.toThrow('内容不同');
  await expect(database.saveSalesReturnWithOrder({
    material: { ...incoming, id: 'DUPLICATE-ANOTHER-ORDER', order_no: 'RETURN-NEXT' }, requiredQuantity: 100,
  })).rejects.toThrow('已验收回库');
});

it('uses batch only as reference and allows separate no-trace packs with identical data', async () => {
  const source = returnMaterial('BATCH-SOURCE', '', 50, '客户 A');
  source.inventory_code = 'BATCH-RETURN-CODE';
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  const incoming = { ...source, id: 'BATCH-RETURN-ONE', order_no: 'RETURN-BATCH', customer_name: '客户 B' };
  const first = await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const second = await database.saveSalesReturnWithOrder({ material: { ...incoming, id: 'BATCH-RETURN-TWO' }, requiredQuantity: 100 });
  expect(first.source_kind).toBe('batch');
  expect(first.notes).toContain('批次不限制客户');
  expect(first.id).not.toBe(second.id);
  expect(await database.getSalesReturnsByOrder(incoming.order_no, warehouse.id)).toHaveLength(2);
});

it('records unknown evidence honestly when a received label contains neither a trace nor a batch', async () => {
  const incoming = { ...returnMaterial('NO-IDENTIFIERS-RETURN', '', 20, '客户 B'),
    order_no: 'RETURN-NO-IDENTIFIERS', batch: '' };
  const received = await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  expect(received.customer_name).toBe('客户 B');
  expect(received.notes).not.toContain('客户：');
  expect(received.notes).toContain('无追溯码及批次；历史来源未知');
  expect(received.notes).not.toContain('按批次核对');
  await database.updateSalesReturnNotes(received.id, '外包装缺失');
  expect((await database.getSalesReturnById(received.id))?.notes).toContain('外包装缺失');
  expect((await database.getSalesReturnById(received.id))?.notes).not.toContain('按批次核对');
});

it('compares effective counts on retry and keeps an unknown ERP snapshot distinct from zero', async () => {
  const record = { ...common, id: 'COUNT-RETRY-NULL', check_no: 'COUNT-NULL', scan_model: 'X',
    check_type: 'whole' as const, check_date: '2026-11-27', quantity: 5 };
  await database.addInventoryCheckRecordsBatch([record]);
  await expect(database.addInventoryCheckRecordsBatch([{ ...record, actual_quantity: 0 }]))
    .rejects.toThrow('不同盘点内容');
  await expect(database.addInventoryCheckRecordsBatch([{ ...record, actual_quantity: 5 }]))
    .resolves.toMatchObject({ reusedExisting: true });
  await expect(database.addInventoryCheckRecordsBatch([{ ...record, erp_quantity: 0 }]))
    .rejects.toThrow('不同盘点内容');
  expect(await database.getInventoryCheckRecordsByNo(record.check_no, record.warehouse_id))
    .toEqual([expect.objectContaining({ id: record.id, quantity: 5, actual_quantity: null, erp_quantity: null })]);
});

it('deducts returned trace quantity atomically on normal resale, does not deduct retries and releases deletion', async () => {
  const incoming = returnMaterial('ALLOWANCE-RETURN', 'ALLOWANCE-TRACE', 100);
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const outgoing = { ...incoming, id: 'ALLOWANCE-RESALE', order_no: 'RESALE-ALLOWANCE', customer_name: '客户 B', quantity: 60 };
  await database.addMaterialWithOrder(outgoing, outgoing.customer_name, warehouse);
  await database.addMaterialWithOrder(outgoing, outgoing.customer_name, warehouse);
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(40);
  await expect(database.addMaterialWithOrder({ ...outgoing, id: 'ALLOWANCE-OVER', order_no: 'RESALE-OVER', quantity: 41 }, '客户 C', warehouse))
    .rejects.toThrow('超出已验收数量');
  expect(await database.getMaterial('ALLOWANCE-OVER')).toBeNull();
  await expect(database.deleteSalesReturn(incoming.id)).rejects.toThrow('已有再次出库');
  const results = await Promise.allSettled(['ALLOWANCE-RACE-ONE', 'ALLOWANCE-RACE-TWO'].map(id =>
    database.addMaterialWithOrder({ ...outgoing, id, order_no: id, quantity: 25 }, '客户 C', warehouse)));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(15);
  await database.deleteMaterial(outgoing.id);
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(75);
});

it('allows historical trace resale after receipt but keeps same-order duplicate checks', async () => {
  const source = returnMaterial('RESCAN-SOURCE', 'RESCAN-TRACE');
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  await database.saveSalesReturnWithOrder({ material: { ...source, id: 'RESCAN-RETURN', order_no: 'RETURN-RESCAN' }, requiredQuantity: 100 });
  expect(await database.checkMaterialExists('RESCAN-NEXT', source.model, source.batch,
    undefined, source.traceNo, '100', warehouse.id)).toMatchObject({ canRescan: true });
  expect(await database.checkMaterialExists(source.order_no, source.model, source.batch,
    undefined, source.traceNo, '100', warehouse.id)).toMatchObject({ canRescan: false });
});

it('deducts only shipment once on unpack and follows the new remaining trace without exposing stale original labels', async () => {
  const incoming = returnMaterial('SPLIT-RETURN', 'SPLIT-RETURN-TRACE', 1000);
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 1000 });
  const outgoing = { ...incoming, id: 'SPLIT-RESALE', order_no: 'RESALE-SPLIT', customer_name: '客户 B' };
  const params = { material: outgoing, createMaterial: { material: outgoing, customerName: outgoing.customer_name, warehouse },
    shippedQuantity: 600, remainingQuantity: 400, newTraceNo: 'SPLIT-RETURN-TRACE-1', operationId: 'SPLIT-STABLE-JOB' };
  const split = await database.saveUnpackOperation(params);
  expect(await database.saveUnpackOperation(params)).toEqual(split);
  const remainder = split.remainingRecord.new_traceNo;
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(400);
  expect((await database.getReturnedTraceAllowance(remainder, incoming.inventory_code, warehouse.id)).quantity).toBe(400);
  await expect(database.saveUnpackOperation({
    material: { ...outgoing, id: 'STALE-SPLIT', order_no: 'RESALE-STALE' },
    createMaterial: { material: { ...outgoing, id: 'STALE-SPLIT', order_no: 'RESALE-STALE' }, warehouse },
    shippedQuantity: 200, remainingQuantity: 800, newTraceNo: 'SPLIT-RETURN-TRACE-3',
  })).rejects.toThrow('整包数量超过');
  const remainingSale = { ...outgoing, id: 'SPLIT-REST-SALE', order_no: 'RESALE-SPLIT-REST', traceNo: remainder, quantity: 400 };
  await database.addMaterialWithOrder(remainingSale, '客户 C', warehouse);
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(0);
  await expect(database.deleteMaterial(outgoing.id)).rejects.toThrow('后续');
  await database.deleteMaterial(remainingSale.id);
  await database.deleteUnpackRecords([split.shippedRecord.id, split.remainingRecord.id]);
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(1000);
});

it('keeps automatic return remarks when supplemental remarks are edited or cleared', async () => {
  const incoming = returnMaterial('NOTES-RETURN', 'NOTES-RETURN-TRACE');
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100, notes: '包装完好' });
  const oldNotes = `销售退货；客户：${incoming.customer_name}；历史来源未知；包装完好`;
  sqlite.prepare('UPDATE [销售退货记录] SET notes = ? WHERE id = ?').run(oldNotes, incoming.id);
  const restored = await database.getSalesReturnById(incoming.id);
  expect(restored).toMatchObject({ customer_name: incoming.customer_name, user_notes: '包装完好' });
  expect(restored?.notes).not.toContain('客户：');
  expect(restored?.notes).toContain('包装完好');
  expect((await database.getMaterialRemarks(incoming.id, incoming.order_no, warehouse.id))[0].notes)
    .not.toContain('客户：');
  expect(sqlite.prepare('SELECT notes FROM [销售退货记录] WHERE id = ?').get(incoming.id))
    .toMatchObject({ notes: oldNotes });
  await database.updateSalesReturnNotes(incoming.id, '客户要求复核包装；已检查，可以销售');
  expect(await database.getMaterialRemarks(incoming.id, incoming.order_no, warehouse.id)).toEqual([
    expect.objectContaining({ id: incoming.id, notes: expect.stringContaining('已检查，可以销售') }),
  ]);
  expect((await database.getSalesReturnById(incoming.id))?.notes).toContain('客户要求复核包装');
  await database.updateSalesReturnNotes(incoming.id, '');
  expect(await database.getSalesReturnById(incoming.id)).toMatchObject({ user_notes: '', notes: expect.stringContaining('历史来源未知') });
  expect(await database.getMaterialRemarks(incoming.id, 'OTHER-ORDER', warehouse.id)).toEqual([]);
  expect(await database.getMaterialRemarks(incoming.id, incoming.order_no, 'OTHER-WAREHOUSE')).toEqual([]);
  await expect(database.updateSalesReturnNotes('MISSING-RETURN', '')).rejects.toThrow('不存在');
});

it('keeps legacy native backups compatible and creates empty independent return tables on initialization', async () => {
  sqlite.exec('ALTER TABLE [销售退货记录] RENAME TO [测试保留的销售退货记录]');
  sqlite.exec('ALTER TABLE [退货再出库关联] RENAME TO [测试保留的退货再出库关联]');
  const before = sqlite.prepare('SELECT * FROM [出库明细]').all();
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase)).resolves.toBeUndefined();
    await database.reinitializeDatabase();
    expect(sqlite.prepare('SELECT * FROM [销售退货记录]').all()).toEqual([]);
    expect(sqlite.prepare('SELECT * FROM [出库明细]').all()).toEqual(before);
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase)).resolves.toBeUndefined();
  } finally {
    sqlite.exec('DROP TABLE IF EXISTS [销售退货记录]; DROP TABLE IF EXISTS [退货再出库关联]');
    sqlite.exec('ALTER TABLE [测试保留的销售退货记录] RENAME TO [销售退货记录]');
    sqlite.exec('ALTER TABLE [测试保留的退货再出库关联] RENAME TO [退货再出库关联]');
  }
});

it('rejects a present but incomplete return table in a native backup', async () => {
  sqlite.exec('ALTER TABLE [销售退货记录] RENAME TO [测试保留的销售退货记录]');
  sqlite.exec('CREATE TABLE [销售退货记录] (id TEXT PRIMARY KEY)');
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .rejects.toThrow('数据库表 销售退货记录 缺少字段');
  } finally {
    sqlite.exec('DROP TABLE [销售退货记录]');
    sqlite.exec('ALTER TABLE [测试保留的销售退货记录] RENAME TO [销售退货记录]');
  }
});

it('does not turn a trace from another account into unknown history', async () => {
  const source = { ...returnMaterial('ACCOUNT-SOURCE', 'ACCOUNT-TRACE'), erp_account_key: 'other-account' };
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  await expect(database.checkSalesReturnSource({ traceNo: source.traceNo, inventoryCode: source.inventory_code,
    customerName: '客户 B', accountKey: account })).rejects.toThrow('对应客户 客户 A');
  expect(await database.checkSalesReturnSource({ traceNo: source.traceNo, inventoryCode: source.inventory_code,
    customerName: '客户 A', accountKey: account })).toMatchObject({ kind: 'trace_matched' });
});

it('rejects wrong-inventory and wrong-warehouse resale even when the initial credits filter finds no rows', async () => {
  const incoming = returnMaterial('SCOPE-RETURN', 'SCOPE-TRACE');
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const outgoing = { ...incoming, id: 'SCOPE-WRONG-CODE', order_no: 'RESALE-WRONG-CODE', inventory_code: 'OTHER-CODE' };
  await expect(database.addMaterialWithOrder(outgoing, '客户 B', warehouse)).rejects.toThrow('存货编码或回库仓库');
  const otherWarehouse = { id: 'SCOPE-OTHER-W', name: '另一仓库' };
  await expect(database.addMaterialWithOrder({ ...incoming, id: 'SCOPE-WRONG-WAREHOUSE', order_no: 'RESALE-WRONG-WAREHOUSE',
    warehouse_id: otherWarehouse.id, warehouse_name: otherWarehouse.name }, '客户 B', otherWarehouse))
    .rejects.toThrow('存货编码或回库仓库');
  expect(await database.getMaterial(outgoing.id)).toBeNull();
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(100);
});

it('uses the same transactional return allocations in batch writes and rejects sales-return payload pollution', async () => {
  const incoming = returnMaterial('BATCH-ALLOWANCE-RETURN', 'BATCH-ALLOWANCE-TRACE');
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const outgoing = { ...incoming, order_no: 'RESALE-BATCH-ALLOWANCE', quantity: 60 };
  await database.addMaterialsBatch([outgoing], 'RESALE-BATCH-ALLOWANCE');
  expect((await database.getReturnedTraceAllowance(incoming.traceNo, incoming.inventory_code, warehouse.id)).quantity).toBe(40);
  await expect(database.addMaterialsBatch([{ ...outgoing, order_no: 'RESALE-BATCH-OVER', quantity: 41 }], 'RESALE-BATCH-OVER')).rejects.toThrow('超出已验收数量');
  await expect(database.addMaterialsBatch([{ ...outgoing, operation_type: 'sales_return' }], 'RESALE-BATCH-RETURN')).rejects.toThrow('退货验收接口');
  expect(await database.getMaterialsByOrder('RESALE-BATCH-OVER', warehouse.id)).toEqual([]);
});

it('replays a batch with its original IDs after COMMIT succeeds but its response is lost', async () => {
  const orderNo = 'BATCH-LOST-COMMIT';
  const operationId = 'batch-operation:lost-commit';
  const inputs = ['A', 'B'].map(suffix => ({ ...material, order_no: orderNo,
    traceNo: '', raw_content: 'BATCH-LOST-COMMIT/' + suffix }));
  const readIds = async () => (await database.getMaterialsByOrder(orderNo, warehouse.id)).map(row => row.id).sort();
  mockFailAfterCommit = true;
  try {
    await expect(database.addMaterialsBatch(inputs, operationId)).rejects.toThrow('数据库写入结果待核对');
  } finally {
    mockFailAfterCommit = false;
  }
  const originalIds = await readIds();
  expect(originalIds).toHaveLength(2);
  const replayIds = await database.addMaterialsBatch(inputs.map(row => ({ ...row })), operationId);
  expect([...replayIds].sort()).toEqual(originalIds);
  expect(await readIds()).toEqual(originalIds);

  const independentIds = await database.addMaterialsBatch(inputs, 'batch-operation:independent');
  expect(await readIds()).toEqual([...originalIds, ...independentIds].sort());
});

it('rejects changed or partially present batches without adding rows', async () => {
  const orderNo = 'BATCH-REPLAY-CONFLICT';
  const operationId = 'batch-conflict';
  const first = { ...material, order_no: orderNo, traceNo: '', raw_content: 'BATCH-REPLAY-FIRST' };
  const second = { ...first, raw_content: 'BATCH-REPLAY-SECOND' };
  const [firstId, secondId] = await database.addMaterialsBatch([first, second], operationId);

  await expect(database.addMaterialsBatch([{ ...first, quantity: first.quantity + 1 }, second], operationId))
    .rejects.toThrow('已保存且内容不同');
  await expect(database.addMaterialsBatch([first], operationId)).rejects.toThrow('已保存且明细不完整或不同');
  await expect(database.addMaterialsBatch([second, first], operationId)).rejects.toThrow('幂等校验失败');
  await database.deleteMaterial(secondId);
  await expect(database.addMaterialsBatch([first, second], operationId))
    .rejects.toThrow('已保存且明细不完整或不同');
  expect((await database.getMaterialsByOrder(orderNo, warehouse.id)).map(row => row.id)).toEqual([firstId]);
});

it('protects linked source/resale edits and keeps a warehouse referenced only by returns during configuration restore', async () => {
  const warehouseId = await database.addWarehouse({ name: '退货专用保留仓' });
  const returnWarehouse = { id: warehouseId, name: '退货专用保留仓' };
  const source = { ...returnMaterial('EDIT-SOURCE', 'EDIT-TRACE'), warehouse_id: warehouseId, warehouse_name: returnWarehouse.name };
  await database.addMaterialWithOrder(source, source.customer_name, returnWarehouse);
  const incoming = { ...source, id: 'EDIT-RETURN', order_no: 'RETURN-EDIT' };
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  await expect(database.updateMaterial(source.id, { customer_name: '客户 B' })).rejects.toThrow('已关联销售退货');
  await expect(database.updateMaterialQuantity(source.id, 99)).rejects.toThrow('已关联销售退货');
  await expect(database.updateMaterialQuantity(incoming.id, 99)).rejects.toThrow('退货数量及追溯信息');
  const isolated = { ...returnMaterial('WAREHOUSE-ONLY-RETURN', 'WAREHOUSE-ONLY-TRACE'), warehouse_id: warehouseId,
    warehouse_name: returnWarehouse.name };
  await database.saveSalesReturnWithOrder({ material: isolated, requiredQuantity: 100 });
  await database.deleteSalesReturn(incoming.id);
  await database.deleteMaterial(source.id);
  await expect(database.deleteWarehouse(warehouseId)).rejects.toThrow('已有业务数据');
  const backup = await database.exportBackupData();
  backup.warehouses = backup.warehouses.filter(row => row.id !== warehouseId);
  expect(await database.importBackupData(backup)).toMatchObject({ success: true });
  expect((await database.getAllWarehouses()).find(row => row.id === warehouseId)).toBeDefined();
});

it('uses return summaries instead of legacy empty outbound shells and avoids unknown-return trace collisions', async () => {
  const incoming = returnMaterial('SHELL-RETURN', 'SHELL-TRACE');
  await database.upsertOrder(incoming.order_no, '旧空壳客户', warehouse);
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  expect(await database.getQueryOrder(incoming.order_no, warehouse.id))
    .toMatchObject({ customer_name: incoming.customer_name, operation_type: 'sales_return' });
  expect(await database.getQueryFilteredOrders({ warehouseId: warehouse.id, searchText: incoming.order_no }))
    .toEqual([expect.objectContaining({ operation_type: 'sales_return', customer_name: incoming.customer_name })]);
  const collision = returnMaterial('COLLISION-RETURN', 'COLLISION-TRACE-3');
  await database.saveSalesReturnWithOrder({ material: collision, requiredQuantity: 100 });
  expect(await database.getNextUnpackIndex('COLLISION-TRACE')).toBe(4);
  const outgoing = { ...material, id: 'COLLISION-OUT', order_no: 'COLLISION-OUT', traceNo: 'COLLISION-ORIGINAL' };
  await expect(database.saveUnpackOperation({ material: outgoing, createMaterial: { material: outgoing, warehouse },
    shippedQuantity: 1500, remainingQuantity: 1000, newTraceNo: collision.traceNo })).rejects.toThrow('销售退货记录');
  expect(await database.getMaterial(outgoing.id)).toBeNull();
});

it('accepts a legitimate next customer return after all prior receipt quantity was resold', async () => {
  const source = returnMaterial('CYCLE-SOURCE', 'CYCLE-TRACE');
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  const firstReturn = { ...source, id: 'CYCLE-RETURN-A', order_no: 'CYCLE-RETURN-A' };
  await database.saveSalesReturnWithOrder({ material: firstReturn, requiredQuantity: 100 });
  const resale = { ...source, id: 'CYCLE-RESALE-B', order_no: 'CYCLE-RESALE-B', customer_name: '客户 B' };
  await database.addMaterialWithOrder(resale, resale.customer_name, warehouse);
  await expect(database.saveSalesReturnWithOrder({
    material: { ...source, id: 'CYCLE-RETURN-OLD-A', order_no: 'CYCLE-RETURN-OLD-A', traceNo: source.traceNo.toLowerCase() },
    requiredQuantity: 100,
  })).rejects.toThrow('对应客户 客户 B');
  const secondReturn = { ...resale, id: 'CYCLE-RETURN-B', order_no: 'CYCLE-RETURN-B' };
  await expect(database.saveSalesReturnWithOrder({ material: { ...secondReturn, quantity: 101 }, requiredQuantity: 150 }))
    .rejects.toThrow('原发货 100、本次最多可退 100');
  expect(await database.saveSalesReturnWithOrder({ material: secondReturn, requiredQuantity: 100 }))
    .toMatchObject({ source_kind: 'trace_matched', customer_name: '客户 B', source_material_ids: [resale.id] });
  expect((await database.getReturnedTraceAllowance(source.traceNo, source.inventory_code, warehouse.id)).quantity).toBe(100);
  await expect(database.deleteMaterial(resale.id)).rejects.toThrow('已关联销售退货');
});

it('rejects return backup schemas that lost one half of the receipt-allocation pair', async () => {
  sqlite.exec('ALTER TABLE [退货再出库关联] RENAME TO [测试保留的退货再出库关联]');
  try {
    await expect(database.validateRestoredDatabaseSchema(mockAdapter as unknown as SQLiteDatabase))
      .rejects.toThrow('必须同时存在');
  } finally {
    sqlite.exec('ALTER TABLE [测试保留的退货再出库关联] RENAME TO [退货再出库关联]');
  }
});

it('rejects backups with incomplete internal-label tables or with labels but no registry', async () => {
  const db = mockAdapter as unknown as SQLiteDatabase;
  await expect(database.validateRestoredDatabaseSchema(db)).resolves.toBeUndefined();
  sqlite.exec('SAVEPOINT internal_backup_fixture');
  try {
    sqlite.exec('ALTER TABLE [内部标签打印任务] RENAME TO [测试保留的内部标签打印任务]');
    await expect(database.validateRestoredDatabaseSchema(db)).rejects.toThrow('包装登记和打印任务必须同时存在');

    sqlite.exec('CREATE TABLE [内部标签打印任务] (id TEXT PRIMARY KEY)');
    await expect(database.validateRestoredDatabaseSchema(db)).rejects.toThrow('内部标签打印任务 缺少字段: task_json');

    sqlite.exec('DROP TABLE [内部标签打印任务]');
    sqlite.exec('ALTER TABLE [内部标签包装] RENAME TO [测试保留的内部标签包装]');
    for (const table of ['出库明细', '入库记录', '拆包记录', '盘点记录', '销售退货记录']) {
      sqlite.exec(`UPDATE [${table}] SET package_key = NULL WHERE package_key GLOB 'HLS:*'`);
    }
    for (const column of ['parent_package_key', 'root_package_key']) {
      sqlite.exec(`UPDATE [拆包记录] SET [${column}] = NULL WHERE [${column}] GLOB 'HLS:*'`);
    }
    await expect(database.validateRestoredDatabaseSchema(db)).resolves.toBeUndefined();

    sqlite.prepare('INSERT INTO [出库明细] (id, model, scanned_at, package_key) VALUES (?, ?, ?, ?)')
      .run('HLS-BACKUP-FIXTURE', '测试物料', '2026-11-11', internalLabelPackageKey('BACKUPFIXTURE1'));
    await expect(database.validateRestoredDatabaseSchema(db)).rejects.toThrow('备份含内部标签作业记录');
  } finally {
    sqlite.exec('ROLLBACK TO internal_backup_fixture; RELEASE internal_backup_fixture');
  }
});

it('protects return-linked binding codes transactionally and permits supplier-only and normalized-code edits', async () => {
  const source = { ...returnMaterial('BINDING-LINK-SOURCE', 'BINDING-LINK-TRACE'),
    model: 'BINDING-LINK-MODEL', version: 'V1', inventory_code: 'BINDING-LINK-A' };
  const bindingId = await database.addInventoryBinding({ scan_model: source.model, version: source.version,
    inventory_code: source.inventory_code, supplier: '原供应商' });
  await database.addMaterialWithOrder(source, source.customer_name, warehouse);
  const incoming = { ...source, id: 'BINDING-LINK-RETURN', order_no: 'RETURN-BINDING-LINK' };
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const resale = { ...source, id: 'BINDING-LINK-RESALE', order_no: 'RESALE-BINDING-LINK', quantity: 20 };
  await database.addMaterialWithOrder(resale, resale.customer_name, warehouse);

  await expect(database.updateInventoryBinding(bindingId, {
    inventory_code: 'BINDING-LINK-B', supplier: '不应保存的供应商',
  })).rejects.toThrow('已关联销售退货');
  expect((await database.getAllInventoryBindings()).find(row => row.id === bindingId))
    .toMatchObject({ inventory_code: source.inventory_code, supplier: '原供应商' });
  expect((await database.getMaterial(source.id))?.inventory_code).toBe(source.inventory_code);
  expect((await database.getMaterial(resale.id))?.inventory_code).toBe(source.inventory_code);
  expect((await database.getSalesReturnById(incoming.id))?.inventory_code).toBe(source.inventory_code);
  expect(await database.getReturnedTraceAllowance(source.traceNo, source.inventory_code, warehouse.id))
    .toEqual({ quantity: 80, hasHistory: true });

  await database.updateInventoryBinding(bindingId, { supplier: '新供应商' });
  await database.updateInventoryBinding(bindingId, { inventory_code: ' binding-link-a ' });
  expect((await database.getAllInventoryBindings()).find(row => row.id === bindingId))
    .toMatchObject({ inventory_code: 'binding-link-a', supplier: '新供应商' });
  await database.addMaterialWithOrder({ ...resale, id: 'BINDING-LINK-RESALE-TWO',
    order_no: 'RESALE-BINDING-LINK-TWO', inventory_code: 'binding-link-a', quantity: 80 }, resale.customer_name, warehouse);
  expect((await database.getReturnedTraceAllowance(source.traceNo, source.inventory_code, warehouse.id)).quantity).toBe(0);
});

it('protects unknown-source return codes when adding bindings and still fills missing codes for compatible and unlinked history', async () => {
  const incoming = { ...returnMaterial('BINDING-UNKNOWN-RETURN', 'BINDING-UNKNOWN-TRACE'),
    model: 'BINDING-UNKNOWN-MODEL', version: '', inventory_code: 'BINDING-UNKNOWN-A' };
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  await expect(database.addInventoryBinding({ scan_model: incoming.model, version: '',
    inventory_code: 'BINDING-UNKNOWN-B' })).rejects.toThrow('已关联销售退货');
  expect((await database.getAllInventoryBindings()).some(row => row.scan_model === incoming.model)).toBe(false);
  await database.addInventoryBinding({ scan_model: incoming.model, version: '', inventory_code: incoming.inventory_code });

  const unlinked = { ...material, id: 'BINDING-UNLINKED-SOURCE', model: 'BINDING-UNLINKED-MODEL',
    inventory_code: '', traceNo: 'BINDING-UNLINKED-TRACE', order_no: 'IO-BINDING-UNLINKED' };
  await database.addMaterialWithOrder(unlinked, '客户 A', warehouse);
  const bindingId = await database.addInventoryBinding({ scan_model: unlinked.model, version: '', inventory_code: 'BINDING-UNLINKED-A' });
  expect((await database.getMaterial(unlinked.id))?.inventory_code).toBe('BINDING-UNLINKED-A');
  await database.updateInventoryBinding(bindingId, { inventory_code: 'BINDING-UNLINKED-B' });
  expect((await database.getMaterial(unlinked.id))?.inventory_code).toBe('BINDING-UNLINKED-B');
});

it('does not duplicate persisted business rows when legacy bindings differ only by case or whitespace', async () => {
  const scan = { ...material, id: 'LEGACY-JOIN-SOURCE', order_no: 'IO-LEGACY-JOIN',
    model: 'LEGACY-JOIN-MODEL', version: 'V1', inventory_code: 'LEGACY-JOIN-A', traceNo: 'LEGACY-JOIN-TRACE', quantity: 40 };
  await database.addMaterialWithOrder(scan, '客户 A', warehouse);
  const insert = sqlite.prepare('INSERT INTO [物料绑定] (id, scan_model, version, inventory_code, supplier, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('LEGACY-JOIN-ONE', scan.model, scan.version, scan.inventory_code, '供应商 A', '2026-10-15');
  insert.run('LEGACY-JOIN-TWO', ' legacy-join-model ', ' v1 ', 'LEGACY-JOIN-B', '供应商 B', '2026-10-15');
  expect(await database.getMaterialsByOrder(scan.order_no, warehouse.id))
    .toEqual([expect.objectContaining({ id: scan.id, inventory_code: scan.inventory_code, quantity: 40 })]);
  expect((await database.getOutboundExportRows(warehouse.id)).filter(row => row.order_no === scan.order_no))
    .toEqual([expect.objectContaining({ inventory_code: scan.inventory_code, quantity: 40 })]);

  const missingCode = { ...scan, id: 'LEGACY-JOIN-MISSING', order_no: 'IO-LEGACY-JOIN-MISSING',
    inventory_code: '', traceNo: 'LEGACY-JOIN-MISSING-TRACE' };
  await database.addMaterialWithOrder(missingCode, '客户 A', warehouse);
  expect(await database.getMaterialsByOrder(missingCode.order_no, warehouse.id))
    .toEqual([expect.objectContaining({ id: missingCode.id, inventory_code: null, quantity: 40 })]);
  expect((await database.getOutboundExportRows(warehouse.id)).filter(row => row.order_no === missingCode.order_no))
    .toEqual([expect.objectContaining({ inventory_code: '', quantity: 40 })]);

  const split = await database.saveUnpackOperation({ material: scan, shippedQuantity: 20,
    remainingQuantity: 20, newTraceNo: 'LEGACY-JOIN-TRACE-1' });
  const labels = await database.getUnpackPrintTaskRecords(split.pairId);
  expect(labels).toHaveLength(2);
  expect(labels.map(row => row.supplier)).toEqual([null, null]);
  // 历史接口按一次拆包展示一条 shipped 记录，打印任务接口保留成对标签。
  expect((await database.getUnpackHistoryByMaterialId(scan.id))).toHaveLength(1);
});

it('resolves same-code normalized duplicate bindings once without losing distinct physical scans', async () => {
  const insert = sqlite.prepare('INSERT INTO [物料绑定] (id, scan_model, version, inventory_code, supplier, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('LEGACY-SAME-ONE', 'LEGACY-SAME-MODEL', '', 'LEGACY-SAME-A', '同一供应商', '2026-10-15');
  insert.run('LEGACY-SAME-TWO', ' legacy-same-model ', ' ', 'legacy-same-a', '同一供应商', '2026-10-15');
  const scan = { ...material, order_no: 'IO-LEGACY-SAME', model: 'LEGACY-SAME-MODEL',
    version: '', inventory_code: '', traceNo: '', quantity: 10 };
  await database.addMaterialWithOrder({ ...scan, id: 'LEGACY-SAME-SCAN-ONE' }, '客户 A', warehouse);
  await database.addMaterialWithOrder({ ...scan, id: 'LEGACY-SAME-SCAN-TWO' }, '客户 A', warehouse);
  const rows = await database.getMaterialsByOrder(scan.order_no, warehouse.id);
  expect(rows).toHaveLength(2);
  expect(rows.map(row => row.inventory_code?.toUpperCase())).toEqual(['LEGACY-SAME-A', 'LEGACY-SAME-A']);
  expect((await database.getOutboundExportRows(warehouse.id)).filter(row => row.order_no === scan.order_no))
    .toHaveLength(2);
});

it.each(['source', 'resale'] as const)('protects %s links even when the return label uses a different model', async kind => {
  const code = `BINDING-CROSS-${kind}-A`;
  const source = { ...returnMaterial(`BINDING-CROSS-${kind}-SOURCE`, `BINDING-CROSS-${kind}-TRACE`),
    inventory_code: code, model: `BINDING-CROSS-${kind}-SOURCE-MODEL`, version: '' };
  await database.addMaterialWithOrder(source, '客户 A', warehouse);
  const incoming = { ...source, id: `BINDING-CROSS-${kind}-RETURN`, order_no: `RETURN-CROSS-${kind}`,
    model: `BINDING-CROSS-${kind}-RETURN-MODEL` };
  await database.saveSalesReturnWithOrder({ material: incoming, requiredQuantity: 100 });
  const resale = { ...source, id: `BINDING-CROSS-${kind}-RESALE`, order_no: `RESALE-CROSS-${kind}`,
    model: `BINDING-CROSS-${kind}-RESALE-MODEL`, quantity: 20 };
  await database.addMaterialWithOrder(resale, '客户 B', warehouse);
  const target = kind === 'source' ? source : resale;
  const bindingId = await database.addInventoryBinding({ scan_model: target.model, version: '', inventory_code: code });
  await expect(database.updateInventoryBinding(bindingId, { inventory_code: `BINDING-CROSS-${kind}-B` }))
    .rejects.toThrow('已关联销售退货');
  expect((await database.getMaterial(target.id))?.inventory_code).toBe(code);
});


it('rejects a trace saved after the scan precheck and rolls back the whole receipt', async () => {
  const original = { ...receipt, id: 'PRECHECK-OLD', inbound_no: 'PRECHECK-OTHER', traceNo: 'Precheck-Trace' };
  expect(await database.checkInboundTraceNoExists(original.traceNo)).toBe(false);
  await database.addInboundRecord(original);
  expect(await database.checkInboundTraceNoExists(' precheck-trace ')).toBe(true);
  const good = { ...receipt, id: 'PRECHECK-NEW', inbound_no: 'PRECHECK-CURRENT', traceNo: 'PRECHECK-GOOD' };
  const duplicate = { ...good, id: 'PRECHECK-DUPLICATE', traceNo: ' precheck-trace ' };
  await expect(database.addInboundRecordsBatch([good, duplicate])).rejects.toThrow('已入库');
  expect(await database.getInboundRecordsByNo(good.inbound_no)).toHaveLength(0);
  expect(await database.getInboundRecordsByNo(original.inbound_no)).toEqual([expect.objectContaining({ id: original.id })]);
});

it('keeps equal inbound numbers at the same warehouse separate by account', async () => {
  const first = { ...receipt, id: 'IN-SCOPE-A', inbound_no: 'IN-SHARED-SCOPE', traceNo: 'IN-TRACE-A',
    erp_account_key: 'shanghai-chipmunk', inventory_code: 'IC.A' };
  const second = { ...first, id: 'IN-SCOPE-B', traceNo: 'IN-TRACE-B',
    erp_account_key: 'wuxi-duneng', inventory_code: 'IC.B' };
  await database.addInboundRecordsBatch([first], { completionStatus: 'complete', expectedSavedIds: [] });
  await database.addInboundRecordsBatch([second], { completionStatus: 'partial', expectedSavedIds: [] });
  const summaries = (await database.getInboundDocumentSummaries()).filter(item => item.inbound_no === first.inbound_no);
  expect(summaries.map(item => item.erp_account_key).sort()).toEqual(['shanghai-chipmunk', 'wuxi-duneng']);
  await database.updateInboundDocumentSyncStatus(first.inbound_no, first.warehouse_id, 'success',
    'account-a.xlsx', undefined, first.erp_account_key);
  expect(await database.getInboundRecordsByNo(first.inbound_no, first.warehouse_id, first.erp_account_key))
    .toEqual([expect.objectContaining({ id: first.id, sync_status: 'success' })]);
  expect(await database.getInboundRecordsByNo(second.inbound_no, second.warehouse_id, second.erp_account_key))
    .toEqual([expect.objectContaining({ id: second.id, sync_status: 'pending' })]);
  await database.deleteInboundDocument(first.inbound_no, first.warehouse_id, first.erp_account_key);
  expect(await database.getInboundRecordsByNo(second.inbound_no, second.warehouse_id))
    .toEqual([expect.objectContaining({ id: second.id })]);
});

it('persists partial receipts across restart, appends once and locks a fully completed document', async () => {
  const first = { ...receipt, id: 'PARTIAL-FIRST', inbound_no: 'PARTIAL-RESUME', quantity: 60, traceNo: 'PARTIAL-T1' };
  const second = { ...first, id: 'PARTIAL-SECOND', quantity: 40, traceNo: 'PARTIAL-T2' };
  await database.addInboundRecordsBatch([first], { completionStatus: 'partial', expectedSavedIds: [] });
  await database.reinitializeDatabase();
  expect((await database.getInboundRecordsByNo(first.inbound_no))[0].completion_status).toBe('partial');
  expect((await database.getInboundDocumentSummaries()).find(row => row.inbound_no === first.inbound_no))
    .toMatchObject({ completion_status: 'partial', total_quantity: 60 });
  await expect(database.addInboundRecordsBatch([second], { completionStatus: 'complete', expectedSavedIds: [] }))
    .rejects.toThrow('发生变化');
  sqlite.exec("CREATE TEMP TRIGGER fail_receipt_completion BEFORE UPDATE OF completion_status ON [入库记录] WHEN NEW.inbound_no = 'PARTIAL-RESUME' AND NEW.completion_status = 'complete' BEGIN SELECT RAISE(ABORT, 'completion write failed'); END;");
  await expect(database.addInboundRecordsBatch([second], { completionStatus: 'complete', expectedSavedIds: [first.id] }))
    .rejects.toThrow('completion write failed');
  expect(await database.getInboundRecordsByNo(first.inbound_no)).toEqual([expect.objectContaining({ id: first.id, completion_status: 'partial' })]);
  sqlite.exec('DROP TRIGGER fail_receipt_completion');
  await database.addInboundRecordsBatch([second], { completionStatus: 'complete', expectedSavedIds: [first.id] });
  await database.addInboundRecordsBatch([second], { completionStatus: 'complete', expectedSavedIds: [first.id] });
  const records = await database.getInboundRecordsByNo(first.inbound_no);
  expect(records).toHaveLength(2);
  expect(records.every(row => row.completion_status === 'complete')).toBe(true);
  expect(records.reduce((sum, row) => sum + row.quantity, 0)).toBe(100);
  await expect(database.addInboundRecordsBatch([{ ...second, id: 'PARTIAL-THIRD', traceNo: 'PARTIAL-T3' }],
    { completionStatus: 'partial', expectedSavedIds: [first.id, second.id] })).rejects.toThrow('已入库完成');
});


it('isolates outbound history by warehouse across dates and excludes sales returns', async () => {
  const a = { id: 'HISTORY-A', name: '历史仓库 A' };
  const b = { id: 'HISTORY-B', name: '历史仓库 B' };
  for (const [id, wh, date] of [['HISTORY-A-OLD', a, '2025-01-02'], ['HISTORY-A-NEW', a, '2026-10-31'], ['HISTORY-B-ONLY', b, '2026-10-31']] as const) {
    await database.addMaterialWithOrder({ ...material, id, order_no: 'IO-' + id,
      warehouse_id: wh.id, warehouse_name: wh.name, traceNo: id, scanned_at: date }, '历史客户', wh);
  }
  await database.saveSalesReturnWithOrder({ material: { ...returnMaterial('HISTORY-RETURN', 'HISTORY-RETURN-TRACE'),
    warehouse_id: a.id, warehouse_name: a.name }, requiredQuantity: 100 });
  expect((await database.getOutboundExportRows(a.id)).map(row => row.order_no).sort())
    .toEqual(['IO-HISTORY-A-NEW', 'IO-HISTORY-A-OLD']);
  expect((await database.getOutboundExportRows(b.id)).map(row => row.order_no))
    .toEqual(['IO-HISTORY-B-ONLY']);
});


it('reads saved receipt accounts for compact metadata without guessing from warehouse names', async () => {
  const row = { ...receipt, id: 'ACCOUNT-METADATA-A', inbound_no: 'ACCOUNT-METADATA', erp_account_key: 'shanghai-chipmunk' };
  await database.addInboundRecordsBatch([row]);
  expect((await database.getInboundDocumentSummaries()).find(item => item.inbound_no === row.inbound_no))
    .toMatchObject({ erp_account_keys: 'shanghai-chipmunk' });
});

it('finds trace numbers on outbound scans, split labels, and returns while respecting order scope', async () => {
  const a = { id: 'TRACE-SEARCH-A', name: '追溯查询 A' };
  const b = { id: 'TRACE-SEARCH-B', name: '追溯查询 B' };
  const orderNo = 'IO-2025-01-02-77';
  const source = { ...material, id: 'TRACE-SEARCH-SOURCE', order_no: orderNo,
    warehouse_id: a.id, warehouse_name: a.name, traceNo: 'FIND-PACK_%', sourceNo: 'ONLY-BOX-FOR-SEARCH' };
  const split = await database.saveUnpackOperation({
    operationId: 'TRACE-SEARCH-SPLIT', material: source,
    createMaterial: { material: source, customerName: '追溯测试客户', warehouse: a },
    shippedQuantity: 1000, remainingQuantity: 1500, newTraceNo: 'FIND-PACK_%-1',
  });
  await database.addMaterialWithOrder({ ...source, id: 'TRACE-SEARCH-OTHER-WAREHOUSE', traceNo: 'FIND-PACK-OTHER',
    warehouse_id: b.id, warehouse_name: b.name }, '另一仓库客户', b);
  sqlite.prepare('UPDATE [出库单] SET created_at = ? WHERE order_no = ? AND warehouse_id = ?')
    .run('2025/01/02 09:00', orderNo, a.id);

  const search = (searchText: string, warehouseId?: string, timeFilter: 'all' | 'today' = 'all') =>
    database.getQueryFilteredOrders({ searchType: 'trace', searchText, warehouseId, timeFilter });
  const aOrders = await search('  find-pack_%  ');
  expect(aOrders).toHaveLength(1);
  expect(aOrders[0]).toMatchObject({ order_no: orderNo, warehouse_id: a.id, customer_name: '追溯测试客户' });
  expect(aOrders[0].traceMatches?.map(match => match.traceNo).sort()).toEqual([
    source.traceNo, split.shippedRecord.new_traceNo, split.remainingRecord.new_traceNo,
  ]);
  expect(await search(split.shippedRecord.new_traceNo, a.id)).toEqual([expect.objectContaining({
    traceMatches: [{ materialId: source.id, model: source.model, batch: source.batch, traceNo: split.shippedRecord.new_traceNo }],
  })]);
  expect(await search('FIND-PACK_%', b.id)).toEqual([]);
  expect(await search('FIND-PACK_%', a.id, 'today')).toEqual([]);
  expect(await search(source.sourceNo, a.id)).toEqual([]);

  const bothWarehouses = await search('find-pack');
  expect(bothWarehouses.map(order => order.warehouse_id).sort()).toEqual([a.id, b.id]);
  expect(bothWarehouses.find(order => order.warehouse_id === b.id)?.traceMatches?.[0]?.traceNo).toBe('FIND-PACK-OTHER');

  const legacyOrderNo = 'IO-2025-01-02-78';
  const legacyId = 'TRACE-SEARCH-LEGACY';
  await database.addMaterialWithOrder({ ...source, id: legacyId, order_no: legacyOrderNo,
    traceNo: split.shippedRecord.new_traceNo }, '旧记录客户', a);
  sqlite.prepare('UPDATE [出库明细] SET warehouse_id = NULL WHERE id = ?').run(legacyId);
  expect((await search(split.shippedRecord.new_traceNo, a.id)).map(order => order.order_no).sort())
    .toEqual([orderNo, legacyOrderNo]);

  const returned = { ...returnMaterial('TRACE-SEARCH-RETURN', 'FIND-RETURN-PACK'),
    warehouse_id: a.id, warehouse_name: a.name };
  await database.saveSalesReturnWithOrder({ material: returned, requiredQuantity: 100 });
  expect(await search('find-return-pack', a.id)).toEqual([expect.objectContaining({
    order_no: returned.order_no, operation_type: 'sales_return',
    traceMatches: [expect.objectContaining({ materialId: returned.id, traceNo: returned.traceNo })],
  })]);
});

it('matches complete batch numbers literally in outbound and sales return history', async () => {
  const a = { id: 'EXACT-BATCH-A', name: '批次查询 A' };
  const b = { id: 'EXACT-BATCH-B', name: '批次查询 B' };
  const orderNo = 'IO-2025-01-03-71';
  for (const [id, order_no, batch, wh] of [
    ['BATCH-HIT', orderNo, '  Exact_%  ', a],
    ['BATCH-OTHER-WH', orderNo, 'EXACT_%2', b],
    ['BATCH-SIMILAR', 'IO-2025-01-03-72', 'EXACT_%2', a],
    ['BATCH-WILDCARD', 'IO-2025-01-03-73', 'EXACT-A1', a],
  ] as const) {
    await database.addMaterialWithOrder({ ...material, id, order_no, batch, traceNo: id,
      warehouse_id: wh.id, warehouse_name: wh.name }, '批次测试客户', wh);
  }
  const returned = { ...returnMaterial('BATCH-RETURN', 'BATCH-RETURN-TRACE'), batch: 'Exact_%',
    warehouse_id: a.id, warehouse_name: a.name };
  await database.saveSalesReturnWithOrder({ material: returned, requiredQuantity: 100 });

  const search = (searchText: string, warehouseId?: string) =>
    database.getQueryFilteredOrders({ searchType: 'batch', searchText, warehouseId });
  expect(await search('  exact_%  ')).toEqual(expect.arrayContaining([
    expect.objectContaining({ order_no: orderNo, warehouse_id: a.id }),
    expect.objectContaining({ order_no: returned.order_no, warehouse_id: a.id, operation_type: 'sales_return' }),
  ]));
  expect(await search('  exact_%  ')).toHaveLength(2);
  expect(await search('exact_%', b.id)).toEqual([]);
  expect(await search('exact_')).toEqual([]);
});


it('filters and paginates only unassigned suppliers while preserving model/code/extra-version search', async () => {
  const prefix = 'UNASSIGNED-SUPPLIER-';
  const ids: string[] = [];
  for (const [suffix, supplier] of [['NULL', undefined], ['EMPTY', ''], ['SPACE', ''], ['ASSIGNED', 'Existing supplier']] as const) {
    ids.push(await database.addInventoryBinding({ scan_model: `${prefix}${suffix}`, inventory_code: `${prefix}CODE-${suffix}`,
      versions: suffix === 'NULL' ? ['PRIMARY', 'Unassigned-extra-alias'] : ['PRIMARY'], supplier }));
  }
  sqlite.prepare('UPDATE [物料绑定] SET supplier = ? WHERE id = ?').run('', ids[1]);
  sqlite.prepare('UPDATE [物料绑定] SET supplier = ? WHERE id = ?').run(' \t\n\u3000', ids[2]);
  const query = (page: number) => database.getInventoryBindingsPage({
    supplierStatus: 'unassigned', keyword: prefix, page, pageSize: 1,
  });
  const first = await query(1);
  const second = await query(2);
  const last = await query(99);
  expect(first).toMatchObject({ total: 3, page: 1, pageSize: 1 });
  expect(second).toMatchObject({ total: 3, page: 2 });
  expect(last).toMatchObject({ total: 3, page: 3 });
  expect(new Set([...first.items, ...second.items, ...last.items].map(item => item.id))).toEqual(new Set(ids.slice(0, 3)));
  expect((await database.getInventoryBindingsPage({ supplierStatus: 'unassigned', keyword: 'Unassigned-extra-alias' })).items)
    .toEqual([expect.objectContaining({ id: ids[0], versions: ['PRIMARY', 'Unassigned-extra-alias'] })]);
  expect((await database.getInventoryBindingsPage({ supplierStatus: 'unassigned', keyword: `${prefix}CODE-SPACE` })).items)
    .toEqual([expect.objectContaining({ id: ids[2] })]);
  expect((await database.getInventoryBindingsPage({ supplierStatus: 'unassigned', keyword: `${prefix}CODE-ASSIGNED` })).total).toBe(0);
  expect((await database.getInventoryBindingsPage({ keyword: prefix })).total).toBe(4);
});

it('assigns only an empty supplier and preserves binding identity, all versions and historical rows', async () => {
  const id = await database.addInventoryBinding({ scan_model: 'SUPPLIER-ONLY-PRESERVE', inventory_code: 'SUPPLIER-ONLY-CODE',
    versions: ['V1', 'V2', 'V3'], description: 'Keep original description' });
  const supplierId = await database.addInventorySupplier('Assigned catalogue supplier');
  const rowBefore = sqlite.prepare('SELECT * FROM [物料绑定] WHERE id = ?').get(id);
  const aliasesBefore = sqlite.prepare('SELECT * FROM [物料绑定版本] WHERE binding_id = ? ORDER BY rowid').all(id);
  const historyBefore = sqlite.prepare('SELECT * FROM [出库明细] ORDER BY id').all();
  await database.assignInventoryBindingSupplier(id, supplierId);
  expect(sqlite.prepare('SELECT * FROM [物料绑定] WHERE id = ?').get(id))
    .toEqual({ ...rowBefore, supplier: 'Assigned catalogue supplier' });
  expect(sqlite.prepare('SELECT * FROM [物料绑定版本] WHERE binding_id = ? ORDER BY rowid').all(id)).toEqual(aliasesBefore);
  expect(sqlite.prepare('SELECT * FROM [出库明细] ORDER BY id').all()).toEqual(historyBefore);
  expect((await database.getInventoryBindingsPage({ supplierStatus: 'unassigned', keyword: 'SUPPLIER-ONLY-CODE' })).total).toBe(0);
  expect((await database.getInventorySuppliers()).find(item => item.id === supplierId)?.binding_count).toBe(1);
  await expect(database.assignInventoryBindingSupplier(id, supplierId)).rejects.toThrow('已分配');
});

it('rejects stale/deleted assignment targets and rolls back write failures without changing aliases', async () => {
  const id = await database.addInventoryBinding({ scan_model: 'SUPPLIER-STALE', inventory_code: 'SUPPLIER-STALE-CODE', versions: ['V1', 'V2'] });
  const supplierId = await database.addInventorySupplier('Supplier stale validation');
  const aliasesBefore = sqlite.prepare('SELECT * FROM [物料绑定版本] WHERE binding_id = ? ORDER BY rowid').all(id);
  await expect(database.assignInventoryBindingSupplier(id, 'MISSING-SUPPLIER')).rejects.toThrow('已不存在');
  expect((await database.getInventoryBindingByCode('SUPPLIER-STALE-CODE'))?.supplier).toBeUndefined();
  mockSupplierAssignmentFailure = true;
  try { await expect(database.assignInventoryBindingSupplier(id, supplierId)).rejects.toThrow('Simulated supplier assignment failure'); }
  finally { mockSupplierAssignmentFailure = false; }
  expect((await database.getInventoryBindingByCode('SUPPLIER-STALE-CODE'))?.supplier).toBeUndefined();
  expect(sqlite.prepare('SELECT * FROM [物料绑定版本] WHERE binding_id = ? ORDER BY rowid').all(id)).toEqual(aliasesBefore);
  mockBeforeWriteTransaction = () => {
    sqlite.prepare('UPDATE [物料绑定] SET supplier = ? WHERE id = ?').run('Assigned concurrently', id);
  };
  await expect(database.assignInventoryBindingSupplier(id, supplierId)).rejects.toThrow('已分配');
  expect((await database.getInventoryBindingByCode('SUPPLIER-STALE-CODE'))?.supplier).toBe('Assigned concurrently');
  await database.deleteInventoryBinding(id);
  await expect(database.assignInventoryBindingSupplier(id, supplierId)).rejects.toThrow('已不存在');
});

it('serializes competing assignments so exactly one supplier wins without overwriting', async () => {
  const id = await database.addInventoryBinding({ scan_model: 'SUPPLIER-RACE', inventory_code: 'SUPPLIER-RACE-CODE' });
  const a = await database.addInventorySupplier('Supplier race A');
  const b = await database.addInventorySupplier('Supplier race B');
  const results = await Promise.allSettled([
    database.assignInventoryBindingSupplier(id, a), database.assignInventoryBindingSupplier(id, b),
  ]);
  expect(results.filter(item => item.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(item => item.status === 'rejected')).toHaveLength(1);
  expect((await database.getInventoryBindingByCode('SUPPLIER-RACE-CODE'))?.supplier).toBe('Supplier race A');
});

it('loads every version of only the scanned model for reprints', async () => {
  const model = 'REPRINT-SCOPE';
  const ids: string[] = [];
  try {
    ids.push(await database.addInventoryBinding({ scan_model: model, version: 'A', versions: ['A', 'B'], inventory_code: 'SCOPE-1' }));
    ids.push(await database.addInventoryBinding({ scan_model: model, version: 'C', inventory_code: 'SCOPE-2' }));
    ids.push(await database.addInventoryBinding({ scan_model: model + 'X', version: 'A', inventory_code: 'SCOPE-3' }));
    const read = jest.spyOn(mockAdapter, 'getAllAsync');
    try {
      const result = await database.getInventoryBindingsByModel(' reprint-scope ');
      expect(result.map(row => row.inventory_code).sort()).toEqual(['SCOPE-1', 'SCOPE-2']);
      expect(result.find(row => row.inventory_code === 'SCOPE-1')?.versions).toEqual(['A', 'B']);
      const lookup = read.mock.calls.find(([sql]) => sql.includes('TRIM(scan_model)'))!;
      const plan = sqlite.prepare('EXPLAIN QUERY PLAN ' + lookup[0]).all(...(lookup[1] || []));
      expect(plan.some(row => String(row.detail).includes('idx_inventory_bindings_model_version'))).toBe(true);
      expect(read.mock.calls.some(([, args]) => args?.includes(ids[2]))).toBe(false);
    } finally {
      read.mockRestore();
    }
  } finally {
    for (const id of ids) await database.deleteInventoryBinding(id);
  }
});

it.each(['inbound', 'inventory'] as const)('atomically deletes a %s detail and invalidates only its document receipt', async kind => {
  const inbound = kind === 'inbound';
  const no = 'DELETE-DETAIL-SYNC';
  const table = inbound ? '[入库记录]' : '[盘点记录]';
  const remove = inbound ? database.deleteInboundRecord : database.deleteInventoryCheckRecord;
  const scopes = [
    { id: 'A', warehouse_id: warehouse.id, erp_account_key: account },
    { id: 'B', warehouse_id: warehouse.id, erp_account_key: account },
    { id: 'OTHER-W', warehouse_id: 'OTHER-W', erp_account_key: account },
  ];
  if (inbound) scopes.push({ id: 'OTHER-ACCOUNT', warehouse_id: warehouse.id, erp_account_key: 'wuxi-duneng' });
  for (const scope of scopes) {
    const id = no + scope.id;
    if (inbound) {
      await database.addInboundRecordsBatch([{ ...receipt, ...scope, id, inbound_no: no, traceNo: id }]);
      await database.updateInboundDocumentSyncStatus(no, scope.warehouse_id, 'success', 'old.xlsx', undefined, scope.erp_account_key);
    } else {
      await database.addInventoryCheckRecordsBatch([{ ...common, ...scope, id, check_no: no, scan_model: 'X',
        check_type: 'whole', check_date: '2026-11-26', erp_quantity: 2 }]);
      await database.updateInventoryCheckDocumentSyncStatus(no, scope.warehouse_id, 'success', 'old.xlsx');
    }
  }
  const state = (suffix: string) => sqlite.prepare(
    `SELECT sync_status, sync_file_name, synced_at, sync_message FROM ${table} WHERE id = ?`,
  ).get(no + suffix);
  const original = state('A');
  sqlite.exec(`CREATE TEMP TRIGGER fail_detail_status BEFORE UPDATE OF sync_status ON ${table}
    BEGIN SELECT RAISE(ABORT, 'simulated status failure'); END`);
  try {
    await expect(remove(no + 'B')).rejects.toThrow('simulated status failure');
    expect(state('B')).toMatchObject({ sync_status: 'success', sync_file_name: 'old.xlsx' });
    expect(state('A')).toEqual(original);
  } finally {
    sqlite.exec('DROP TRIGGER fail_detail_status');
  }
  await remove(no + 'B');
  expect(state('B')).toBeUndefined();
  expect(state('A')).toEqual({ sync_status: 'pending', sync_file_name: null, synced_at: null, sync_message: null });
  expect(state('OTHER-W')).toMatchObject({ sync_status: 'success', sync_file_name: 'old.xlsx' });
  if (inbound) expect(state('OTHER-ACCOUNT')).toMatchObject({ sync_status: 'success', sync_file_name: 'old.xlsx' });
  await remove(no + 'B');
  await remove(no + 'A');
  expect(state('A')).toBeUndefined();
});

it('keeps the inbound identity and advances its version only for committed changes within one warehouse and account', async () => {
  const no = 'II-ARCHIVE-PARTIAL';
  const rows = ['A', 'B', 'C'].map(id => ({ ...receipt, inbound_no: no, id: no + id, traceNo: no + id }));
  const read = () => database.getInboundArchiveSnapshot(no, warehouse.id, account);
  const partial = { completionStatus: 'partial' as const, expectedSavedIds: [] };
  await database.addInboundRecordsBatch(rows.slice(0, 2), partial);
  const first = (await read())!;
  expect(first.archive.inboundArchiveRevision).toBe(1);
  expect(first.records).toHaveLength(2);
  expect(first.sharedFileName).toBe(false);
  await database.addInboundRecordsBatch(rows.slice(0, 2), partial);
  expect((await read())?.archive).toEqual(first.archive);
  await database.addInboundRecordsBatch([
    { ...rows[0], id: no + 'other', traceNo: '', erp_account_key: 'other' },
    { ...rows[0], id: no + 'warehouse', traceNo: '', warehouse_id: 'another' },
  ]);
  expect((await read())?.sharedFileName).toBe(true);
  for (const [warehouseId, key] of [[warehouse.id, 'other'], ['another', account]]) {
    const other = await database.getInboundArchiveSnapshot(no, warehouseId, key);
    expect(other?.records).toHaveLength(1);
    expect(other?.archive.inboundArchiveId).not.toBe(first.archive.inboundArchiveId);
  }
  mockFailAfterWrite = sql => sql.includes('UPDATE [入库归档登记]');
  await database.addInboundRecordsBatch([rows[2]], {
    completionStatus: 'complete', expectedSavedIds: rows.slice(0, 2).map(row => row.id),
  });
  expect((await read())?.archive).toEqual({ ...first.archive, inboundArchiveRevision: 2 });
  await database.deleteInboundRecord(rows[2].id);
  await database.reinitializeDatabase();
  const next = (await read())!;
  expect(next.archive).toEqual({ ...first.archive, inboundArchiveRevision: 3 });
  expect(inboundSyncContentVersion(next.records)).toBe(inboundSyncContentVersion(first.records));
  const acknowledge = (version: string) => database.updateInboundDocumentSyncStatus(no, warehouse.id,
    'success', 'in.xlsx', undefined, account, first.records.map(row => row.id), version);
  await expect(acknowledge(inboundSyncContentVersion(first.records, first.archive))).rejects.toThrow('单据明细已变化');
  await acknowledge(inboundSyncContentVersion(next.records, next.archive));
  expect((await read())?.archive).toEqual(next.archive);
  await database.deleteInboundDocument(no, warehouse.id, account);
  expect(await read()).toBeNull();
  await database.addInboundRecord(rows[0]);
  expect((await read())?.archive).toEqual({ ...first.archive, inboundArchiveRevision: 4 });
});

it('registers pre-archive receipts under separate scopes once on upgrade', async () => {
  const no = 'II-ARCHIVE-LEGACY';
  await database.addInboundRecordsBatch([
    { ...receipt, id: no + '1', inbound_no: no, traceNo: '', erp_account_key: undefined },
    { ...receipt, id: no + '2', inbound_no: no, traceNo: '', erp_account_key: '' },
    { ...receipt, id: no + '3', inbound_no: no, traceNo: '' },
  ]);
  sqlite.prepare('DELETE FROM [入库归档登记] WHERE inbound_no = ?').run(no);
  sqlite.exec("DELETE FROM [系统配置] WHERE key = 'inbound_document_registry_v1'");
  await database.reinitializeDatabase();
  const legacy = await database.getInboundArchiveSnapshot(no, warehouse.id, '');
  const current = await database.getInboundArchiveSnapshot(no, warehouse.id, account);
  expect(legacy?.records).toHaveLength(2);
  expect(legacy?.archive.inboundArchiveId).toMatch(/^[0-9a-f]{32}$/);
  expect(current?.archive.inboundArchiveId).not.toBe(legacy?.archive.inboundArchiveId);
  await database.reinitializeDatabase();
  expect((await database.getInboundArchiveSnapshot(no, warehouse.id, ''))?.archive).toEqual(legacy?.archive);
});

it('invalidates only changed inbound documents and rejects stale receipts for unchanged record IDs', async () => {
  const inboundNo = 'II-RECEIPT-CONTENT';
  const model = 'INBOUND-RECEIPT-BINDING';
  const bindingId = await database.addInventoryBinding({ scan_model: model, inventory_code: 'RECEIPT-V1', version: '' });
  const row = { ...receipt, inbound_no: inboundNo, traceNo: '' };
  await database.addInboundRecordsBatch([
    { ...row, id: 'RECEIPT-BINDING', inventory_code: 'RECEIPT-V1', scan_model: model },
    { ...row, id: 'RECEIPT-OTHER-MODEL', inventory_code: 'OTHER', scan_model: 'OTHER' },
    { ...row, id: 'RECEIPT-OTHER-ACCOUNT', erp_account_key: 'other', inventory_code: 'OTHER', scan_model: 'OTHER' },
  ]);
  const read = () => database.getInboundRecordsByNo(inboundNo, warehouse.id, account);
  const originalRows = await read();
  const ids = originalRows.map(item => item.id);
  const originalVersion = inboundSyncContentVersion(originalRows);
  const originalArchive = (await database.getInboundArchiveSnapshot(inboundNo, warehouse.id, account))!.archive;
  const write = (status: 'success' | 'failed', version: string, fileName?: string) =>
    database.updateInboundDocumentSyncStatus(inboundNo, warehouse.id, status, fileName, 'timeout', account, ids, version);
  await write('success', originalVersion, 'old.xlsx');
  await database.updateInboundDocumentSyncStatus(inboundNo, warehouse.id, 'success', 'other.xlsx', undefined, 'other');

  await database.updateInventoryBinding(bindingId, { inventory_code: 'RECEIPT-V2' });
  expect((await database.getInboundArchiveSnapshot(inboundNo, warehouse.id, account))?.archive)
    .toEqual({ ...originalArchive, inboundArchiveRevision: originalArchive.inboundArchiveRevision + 1 });
  const changedRows = await read();
  expect(changedRows.map(item => item.id)).toEqual(ids);
  expect(changedRows.every(item => item.sync_status === 'pending' && item.sync_file_name == null && item.synced_at == null)).toBe(true);
  expect(changedRows.find(item => item.id === 'RECEIPT-BINDING')?.inventory_code).toBe('RECEIPT-V2');
  await expect(write('success', originalVersion, 'old.xlsx')).rejects.toThrow('单据明细已变化');
  const currentVersion = inboundSyncContentVersion(changedRows);
  await write('success', currentVersion, 'new.xlsx');
  await expect(write('failed', originalVersion)).rejects.toThrow('单据明细已变化');
  await write('failed', currentVersion);
  expect((await read()).every(item => item.sync_status === 'success' && item.sync_file_name === 'new.xlsx')).toBe(true);
  expect(await database.getInboundRecordsByNo(inboundNo, warehouse.id, 'other')).toEqual([
    expect.objectContaining({ sync_status: 'success', sync_file_name: 'other.xlsx' }),
  ]);
});

it('rechecks legacy inbound fallback codes when a generic binding changes or is deleted', async () => {
  const no = 'II-RECEIPT-LEGACY-FALLBACK';
  const model = 'INBOUND-RECEIPT-LEGACY-MODEL';
  const binding = await database.addInventoryBinding({ scan_model: model, inventory_code: 'LEGACY-RECEIPT-V1', version: '' });
  await database.addInboundRecord({ ...receipt, id: no, inbound_no: no, scan_model: model, inventory_code: '',
    version: 'UNBOUND-VERSION', traceNo: '' });
  const read = () => database.getInboundRecordsByNo(no, warehouse.id, account);
  const acknowledge = async () => database.updateInboundDocumentSyncStatus(
    no, warehouse.id, 'success', 'legacy.xlsx', undefined, account, [no], inboundSyncContentVersion(await read()),
  );
  expect(await read()).toEqual([expect.objectContaining({ inventory_code: 'LEGACY-RECEIPT-V1' })]);
  await acknowledge();
  await database.updateInventoryBinding(binding, { description: '说明更新' });
  expect(await read()).toEqual([expect.objectContaining({ sync_status: 'success', sync_file_name: 'legacy.xlsx' })]);
  await database.updateInventoryBinding(binding, { inventory_code: 'LEGACY-RECEIPT-V2' });
  expect(await read()).toEqual([expect.objectContaining({ inventory_code: 'LEGACY-RECEIPT-V2', sync_status: 'pending', sync_file_name: null })]);
  await acknowledge();
  await database.deleteInventoryBinding(binding);
  expect(await read()).toEqual([expect.objectContaining({ inventory_code: '', sync_status: 'pending', sync_file_name: null })]);
});

it('keeps old inbound details readable without assigning one of several conflicting binding codes', async () => {
  const no = 'II-LEGACY-CONFLICTING-CODE';
  const model = 'INBOUND-LEGACY-CONFLICTING-CODE';
  const insert = sqlite.prepare(`INSERT INTO [物料绑定]
    (id, scan_model, version, inventory_code, created_at) VALUES (?, ?, ?, ?, '2026-09-01')`);
  insert.run(`${no}-A`, model, 'V1', 'CONFLICTING-A');
  insert.run(`${no}-B`, model.toLowerCase(), 'v1', 'CONFLICTING-B');
  insert.run(`${no}-DEFAULT`, model, '', 'CONFLICTING-DEFAULT');
  for (const [suffix, code] of [['missing', ''], ['stored', 'HISTORICAL-CODE']]) {
    await database.addInboundRecord({ ...receipt, id: `${no}-${suffix}`, inbound_no: no,
      scan_model: model, version: 'V1', inventory_code: code, traceNo: '' });
  }

  expect(await database.getInboundRecordsByNo(no, warehouse.id, account)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: `${no}-missing`, inventory_code: '' }),
    expect.objectContaining({ id: `${no}-stored`, inventory_code: 'HISTORICAL-CODE' }),
  ]));
});

it('groups stock code case variants consistently in inbound and count summaries, preserving stored details', async () => {
  const model = 'MIXED-STOCK-TEST';
  const codes = ['Pro.TEST.00', 'PRO.TEST.00'];
  for (const [index, inventory_code] of codes.entries()) {
    const row = { ...common, scan_model: model, inventory_code, quantity: index ? 7 : 1 };
    await database.addInboundRecord({ ...row, inbound_no: model, in_date: '2026-12-22' });
    await database.addInventoryCheckRecord({ ...row, check_no: model, check_type: 'whole', check_date: '2026-12-22' });
  }
  for (const summaries of [
    await database.getInboundExportSummaryRows(warehouse.id),
    await database.getInventoryCheckExportSummaryRows(warehouse.id),
  ]) {
    const rows = summaries.filter(row => row.scan_model === model);
    expect(rows).toMatchObject([{ total_quantity: 8 }]);
    expect(codes).toContain(rows[0].inventory_code);
  }
  for (const records of [
    await database.getInboundRecordsByNo(model, warehouse.id, account),
    await database.getInventoryCheckRecordsByNo(model, warehouse.id),
  ]) {
    expect(records.map(row => row.inventory_code).sort()).toEqual([...codes].sort());
  }
});

it('preserves count-time codes, ERP snapshots and sync receipts after ordinary bindings change', async () => {
  const model = 'COUNT-SNAPSHOT-BINDING';
  const no = 'COUNT-SNAPSHOT';
  const id = await database.addInventoryBinding({ scan_model: model, inventory_code: 'SNAP-A', version: '' });
  for (const code of ['SNAP-A', '']) {
    await database.addInventoryCheckRecord({ ...common, inventory_code: code, scan_model: model, check_no: no,
      check_type: 'whole', erp_quantity: 15, check_date: '2026-11-29' });
  }
  await database.updateInventoryCheckDocumentSyncStatus(no, warehouse.id, 'success', 'original.xlsx');
  await database.updateInventoryBinding(id, { inventory_code: 'SNAP-B' });
  const rows = await database.getInventoryCheckRecordsByNo(no, warehouse.id);
  expect(rows.map(row => row.inventory_code || '').sort()).toEqual(['', 'SNAP-A']);
  expect(rows.every(row => row.erp_quantity === 15 && row.sync_file_name === 'original.xlsx')).toBe(true);
  const exported = (await database.getInventoryCheckExportSummaryRows(warehouse.id)).filter(row => row.scan_model === model);
  expect(exported.map(row => row.inventory_code).sort()).toEqual(['', 'SNAP-A']);
  expect((await database.getInventoryBindingsByModel(model))[0].inventory_code).toBe('SNAP-B');
});

it('reserves count numbers after deletion and retains their archive identities after restart', async () => {
  const no = await database.generateCheckNo(warehouse.id);
  const id = await database.getInventoryCheckArchiveId(no, warehouse.id);
  await database.addInventoryCheckRecord({ ...common, scan_model: 'NUMBER', check_no: no,
    check_type: 'whole', check_date: '2026-11-29' });
  await database.deleteInventoryCheckDocument(no, warehouse.id);
  await database.reinitializeDatabase();
  expect(await database.getInventoryCheckArchiveId(no, warehouse.id)).toBe(id);
  const other = await database.generateCheckNo('NUMBER-OTHER');
  expect(Number(other.split('-').pop())).toBeGreaterThan(Number(no.split('-').pop()));
  expect(await database.getInventoryCheckArchiveId(other, 'NUMBER-OTHER')).not.toBe(id);
});

it('registers existing count documents when opening a pre-registry database', async () => {
  const no = 'PD-LEGACY-REGISTRY';
  const row = { ...common, scan_model: 'LEGACY', check_no: no, check_type: 'whole' as const, check_date: '2026-11-26' };
  await database.addInventoryCheckRecordsBatch([{ ...row, id: 'REGISTRY-1' }, { ...row, id: 'REGISTRY-2' }]);
  sqlite.prepare('DELETE FROM [盘点单号登记] WHERE check_no = ?').run(no);
  sqlite.exec("DELETE FROM [系统配置] WHERE key = 'inventory_document_registry_v1'");
  await database.reinitializeDatabase();
  const id = await database.getInventoryCheckArchiveId(no, warehouse.id);
  expect(id).toMatch(/^[a-f0-9]{32}$/);
  await database.reinitializeDatabase();
  expect(await database.getInventoryCheckArchiveId(no, warehouse.id)).toBe(id);
  expect(await database.getInventoryCheckRecordsByNo(no, warehouse.id)).toHaveLength(2);
});

it('adds a starting revision to an existing archive registry without changing its identity', async () => {
  const no = 'PD-ARCHIVE-MIGRATION';
  const id = await database.addInventoryCheckRecord({ ...common, scan_model: 'ARCHIVE', check_no: no,
    check_type: 'whole', check_date: '2026-11-29' });
  const archiveId = await database.getInventoryCheckArchiveId(no, warehouse.id);
  sqlite.exec('ALTER TABLE [盘点单号登记] DROP COLUMN archive_revision');
  await database.reinitializeDatabase();
  expect(await database.getInventoryCheckArchiveSnapshot(no, warehouse.id, [id])).toEqual({
    inventoryArchiveId: archiveId, inventoryArchiveRevision: 1,
  });
});

it('keeps a stable archive revision on retries and advances it when a saved count loses a row', async () => {
  const no = 'PD-ARCHIVE-REVISION';
  const row = { ...common, scan_model: 'ARCHIVE', check_no: no, check_type: 'whole' as const, check_date: '2026-11-29' };
  const records = [{ ...row, id: 'ARCHIVE-ROW-A' }, { ...row, id: 'ARCHIVE-ROW-B' }];
  const { ids } = await database.addInventoryCheckRecordsBatch(records);
  const original = await database.getInventoryCheckArchiveSnapshot(no, warehouse.id, ids);
  expect((await database.addInventoryCheckRecordsBatch(records)).reusedExisting).toBe(true);
  expect(await database.getInventoryCheckArchiveSnapshot(no, warehouse.id, ids)).toEqual(original);
  await database.deleteInventoryCheckRecord(ids[1]);
  await database.reinitializeDatabase();
  await expect(database.getInventoryCheckArchiveSnapshot(no, warehouse.id, ids)).rejects.toThrow('单据明细已变化');
  expect(await database.getInventoryCheckArchiveSnapshot(no, warehouse.id, [ids[0]])).toEqual({
    ...original, inventoryArchiveRevision: original.inventoryArchiveRevision + 1,
  });
});

it('reopens only the affected completed ERP receipt and allows its missing package to be scanned again', async () => {
  const no = 'II-REOPEN-COMPLETE';
  const rows = ['REOPEN-A', 'REOPEN-B'].map(id => ({ ...receipt, id, traceNo: id, inbound_no: no }));
  await database.addInboundRecordsBatch(rows, { completionStatus: 'complete', expectedSavedIds: [] });
  await database.deleteInboundRecord(rows[1].id);
  expect(await database.getInboundRecordsByNo(no, warehouse.id, account))
    .toEqual([expect.objectContaining({ id: rows[0].id, completion_status: 'partial', sync_status: 'pending' })]);
  await database.addInboundRecordsBatch([rows[1]], { completionStatus: 'complete', expectedSavedIds: [rows[0].id] });
  expect((await database.getInboundRecordsByNo(no, warehouse.id, account)).map(row => row.completion_status))
    .toEqual(['complete', 'complete']);
});

it('keeps the ERP warehouses available for vouchers while permitting deletion of ordinary empty warehouses', async () => {
  const { ERP_ACCOUNTS } = require('../erpAccounts') as typeof import('../erpAccounts');
  const previousDefault = await database.getDefaultWarehouse();
  const defaultId = await database.addWarehouse({ name: '删除测试默认仓', is_default: true });
  const added: string[] = [defaultId];
  try {
    for (const { expectedWarehouseName } of ERP_ACCOUNTS) {
      const existing = (await database.getAllWarehouses()).find(item => item.name === expectedWarehouseName);
      const id = existing?.id ?? await database.addWarehouse({ name: expectedWarehouseName });
      if (!existing) added.push(id);
      await expect(database.deleteWarehouse(id)).rejects.toThrow('ERP');
      expect(await database.getAllWarehouses()).toContainEqual(expect.objectContaining({ id, is_default: false }));
    }
    await expect(database.deleteWarehouse(defaultId)).rejects.toThrow('默认仓库');
    const ordinary = await database.addWarehouse({ name: '可删除普通空仓' });
    await database.deleteWarehouse(ordinary);
    expect((await database.getAllWarehouses()).some(row => row.id === ordinary)).toBe(false);
  } finally {
    for (const id of added) sqlite.prepare('DELETE FROM [仓库] WHERE id = ?').run(id);
    if (previousDefault) await database.updateWarehouse(previousDefault.id, { is_default: true });
  }
});

it('treats punctuation literally in each material binding search field and paginates the same matches', async () => {
  const literal = 'ZX!_%';
  for (const [suffix, text] of [['match', literal], ['decoy', 'ZX!1A']]) {
    await database.addInventoryBinding({ scan_model: text + '-M', inventory_code: 'PUN-M-' + suffix });
    await database.addInventoryBinding({ scan_model: 'PUN-C-' + suffix, inventory_code: text + '-C' });
    await database.addInventoryBinding({ scan_model: 'PUN-V-' + suffix, inventory_code: 'PUN-V-' + suffix, version: text });
    await database.addInventoryBinding({ scan_model: 'PUN-2-' + suffix, inventory_code: 'PUN-2-' + suffix, versions: ['A', text] });
    await database.addInventoryBinding({ scan_model: 'PUN-S-' + suffix, inventory_code: 'PUN-S-' + suffix, supplier: text });
  }
  for (const keyword of [literal.toLowerCase(), '_%', '!_%']) {
    const items = await database.getInventoryBindingsPage({ keyword, pageSize: 1000 });
    expect(items.items.filter(row => row.inventory_code.includes('decoy') || row.inventory_code === 'ZX!1A-C')).toEqual([]);
    expect(items.items.filter(row => row.inventory_code.includes('match') || row.inventory_code === literal + '-C')).toHaveLength(5);
  }
  const lastPage = await database.getInventoryBindingsPage({ keyword: literal, supplierStatus: 'unassigned', pageSize: 3, page: 2 });
  expect(lastPage).toMatchObject({ total: 4, page: 2 });
  expect(lastPage.items).toHaveLength(1);
});

it('applies accepted sync status only to the exact set of saved document rows', async () => {
  const no = 'RECEIPT-SNAPSHOT';
  const row = { ...receipt, inbound_no: no, id: 'RECEIPT-IN', traceNo: 'UNIQUE-RECEIPT-IN' };
  await database.addInboundRecordsBatch([row]);
  await database.addInventoryCheckRecordsBatch([{ ...common, id: 'RECEIPT-COUNT', check_no: no,
    scan_model: 'MODEL', check_type: 'whole', actual_quantity: 1, quantity: 1,
    check_date: '2026-11-26', erp_quantity: 1 }]);
  try {
    const inboundStatus = (ids: string[]) => database.updateInboundDocumentSyncStatus(no, warehouse.id, 'success', 'in.xlsx', undefined, account, ids);
    const countStatus = (ids: string[]) => database.updateInventoryCheckDocumentSyncStatus(no, warehouse.id, 'success', 'count.xlsx', undefined, ids);
    await expect(inboundStatus(['OTHER'])).rejects.toThrow('单据明细已变化');
    await expect(countStatus(['RECEIPT-COUNT', 'REMOVED'])).rejects.toThrow('单据明细已变化');
    expect((await database.getInboundRecordsByNo(no, warehouse.id, account))[0].sync_status).not.toBe('success');
    expect((await database.getInventoryCheckRecordsByNo(no, warehouse.id))[0].sync_status).not.toBe('success');
    await inboundStatus([row.id]);
    await countStatus(['RECEIPT-COUNT']);
    const before = (await database.getInventoryCheckRecordsByNo(no, warehouse.id))[0];
    await database.updateInventoryCheckDocumentSyncStatus(no, warehouse.id, 'failed', undefined, 'read failed');
    await database.updateInventoryCheckDocumentSyncStatus(no, warehouse.id, 'failed', undefined, 'late failure', ['RECEIPT-COUNT']);
    await database.updateInboundDocumentSyncStatus(no, warehouse.id, 'failed', undefined, 'read failed', account);
    expect((await database.getInventoryCheckRecordsByNo(no, warehouse.id))[0]).toMatchObject({
      sync_status: 'success', synced_at: before.synced_at, sync_file_name: 'count.xlsx',
    });
    expect((await database.getInboundRecordsByNo(no, warehouse.id, account))[0].sync_file_name).toBe('in.xlsx');
    expect((await database.getInventoryCheckRecordsByNo(no, warehouse.id))[0].sync_file_name).toBe('count.xlsx');
  } finally {
    await database.deleteInboundDocument(no, warehouse.id, account);
    await database.deleteInventoryCheckDocument(no, warehouse.id);
  }
});
