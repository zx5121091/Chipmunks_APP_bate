import { getActiveRules, getInventoryBindingsByModel, getInventorySupplierById, parseWithRule, type InventoryBinding, type QRCodeRule } from '../database';
import { type LabelReprintTask } from '../labelReprint';
import { buildRelabelRecords, nextRelabelSerial, openRelabel, relabelRows } from '../relabel';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../database', () => {
  const actual = jest.requireActual('../database');
  return { ...actual, getActiveRules: jest.fn(), getInventoryBindingsByModel: jest.fn(), getInventorySupplierById: jest.fn() };
});
const geehy = '珠海极海半导体有限公司';
const leadcore = '珠海领芯科技有限公司';
const lookup = jest.mocked(getInventoryBindingsByModel);
const binding = (model: string, supplier: string, code: string, ...versions: string[]): InventoryBinding => ({
  id: code, scan_model: model, supplier, inventory_code: code, versions, created_at: '',
});
beforeEach(() => {
  lookup.mockReset().mockResolvedValue([]);
});
const apm = ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo'];
const makeDraft = (raw: string, fields = apm, separator = '/', supplier = '珠海极海半导体有限公司') => {
  const rule: QRCodeRule = { id: 'r', name: 'fixture', description: '', isActive: true, separator, fieldOrder: fields, created_at: '', updated_at: '' };
  jest.mocked(getActiveRules).mockResolvedValue([rule]);
  const parsed = parseWithRule(raw, rule).standardFields;
  return openRelabel({ sourceQr: raw, supplier, model: parsed.model, version: parsed.version || '',
    quantityEditContext: { rule, fields: parsed }, record: { supplier, qr_field_count: separator === ';' ? fields.length : undefined },
  } as LabelReprintTask);
};
it.each([
  ['BT212607170031-3', 'BT212607170031-4'], ['BT212607170031', 'BT212607170032'],
  ['ZAVTXH3KPS.09', 'ZAVTXH3KPS.10'], ['A', 'B'], ['AA', 'AB'], ['AZ', 'BA'], ['ZZ', 'AAA'],
  ['99999999999999999999', '100000000000000000000'],
])('increments only the final sequence of %s', (input, expected) => expect(nextRelabelSerial(input)).toBe(expected));

it('edits the Geehy model and date and reads back the QR and its two synchronized serial fields across 99 sets', async () => {
  const draft = makeDraft('APM32F402TBU7/CYAR3/QFN36/81121310001/478/2527/BT212607170031-3/ZAVTXH3KPS.02');
  const values = draft.fields.map(f => f.initial);
  values[0] = 'NEW-MODEL'; values[5] = '2201';
  lookup.mockResolvedValue([binding('NEW-MODEL', geehy, 'IC.NEW')]);
  const records = await buildRelabelRecords(draft, values, true, '99');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(records).toHaveLength(99);
  expect(records[0]).toMatchObject({ supplier: draft.source.supplier, model: values[0], production_date: '2201', quantity: 478 });
  expect(records[0].source_qr).toBe('NEW-MODEL/CYAR3/QFN36/81121310001/478/2201/BT212607170031-3/ZAVTXH3KPS.02');
  for (const [i, record] of records.entries()) {
    expect(record.trace_no).toBe('BT212607170031-' + (3 + i));
    expect(record.source_no).toBe('ZAVTXH3KPS.' + String(i + 2).padStart(2, '0'));
    expect(record.source_qr.split('/').slice(6)).toEqual([record.trace_no, record.source_no]);
  }
  expect(() => relabelRows(draft, values, true, '100')).toThrow('99');
  values[1] = 'LOT/EXTRA';
  await expect(buildRelabelRecords(draft, values, false, '')).rejects.toThrow('第 1 份');
});

it.each([
  [geehy, 'APM32F103CBT6', leadcore, 'LX32F103CBT6'],
  [leadcore, 'LX32F103CBT6', geehy, 'APM32F103CBT6'],
  [geehy, 'APM32F103CBT6', leadcore, 'APM8S007F4P6-R'],
  [leadcore, 'LX32F003F6P6', leadcore, '32F407RGT6'],
])('switches %s %s to the bound supplier %s of %s for all copies', async (from, original, to, model) => {
  const draft = makeDraft(`${original}/LOT/QFN36/V1/20/2527/T-1/BOX-1`, apm, '/', from);
  draft.source.record = { ...draft.source.record, inventory_code: 'IC.OLD' };
  const values = draft.fields.map(f => f.initial);
  values[0] = model;
  lookup.mockResolvedValue([binding(model, to, 'IC.DEFAULT'), binding(model, to, 'IC.NEW', 'V0', 'v1')]);
  const records = await buildRelabelRecords(draft, values, true, '3');
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(lookup).toHaveBeenCalledWith(model);
  expect(records).toHaveLength(3);
  records.forEach((record, i) => expect(record).toMatchObject({
    model, supplier: to, inventory_code: 'IC.NEW', version: 'V1',
    source_qr: `${model}/LOT/QFN36/V1/20/2527/T-${i + 1}/BOX-${i + 1}`,
  }));
  expect(draft.source.record).toMatchObject({ supplier: from, inventory_code: 'IC.OLD' });
});

it('keeps the edited 12-digit P/N, matches alternative versions and rechecks version-only edits', async () => {
  const draft = makeDraft('LX32F103CBT6/LOT/QFN36/801204300050/20/2527/T/BOX', apm, '/', leadcore);
  const values = draft.fields.map(f => f.initial);
  lookup.mockResolvedValue([
    binding(values[0], leadcore, 'IC.ONE', '801204300050'),
    binding(values[0], leadcore, 'IC.TWO', '812204300025', '811208500002'),
  ]);
  values[3] = '811208500002';
  const [record] = await buildRelabelRecords(draft, values, false, '');
  expect(record).toMatchObject({ inventory_code: 'IC.TWO', version: '811208500002', source_qr: values.join('/') });
  values[3] = '801204300036';
  await expect(buildRelabelRecords(draft, values, false, '')).rejects.toThrow('P/N');
  lookup.mockResolvedValue([binding(values[0], leadcore, 'IC.GENERIC')]);
  await expect(buildRelabelRecords(draft, values, false, '')).resolves.toMatchObject([
    { inventory_code: 'IC.GENERIC', version: '801204300036', source_qr: values.join('/') },
  ]);
});

it.each<[string, InventoryBinding[], string]>([
  ['missing', [], '未绑定'],
  ['empty supplier', [binding('NEW', '', 'IC.A')], '供应商'],
  ['another version has the only supplier', [binding('NEW', '', 'IC.A', 'V1'), binding('NEW', geehy, 'IC.B', 'V2')], '供应商'],
  ['conflicting suppliers', [binding('NEW', geehy, 'IC.A', 'V1'), binding('NEW', leadcore, 'IC.B', 'V2')], '多个供应商'],
  ['conflicting codes', [binding('NEW', geehy, 'IC.A'), binding('NEW', geehy, 'IC.B')], '多个存货编码'],
  ['other template', [binding('NEW', '珠海博雅科技股份有限公司', 'IC.A')], '极海'],
  ['wrong version', [binding('NEW', leadcore, 'IC.A', 'V2')], '版本'],
])('rejects %s before staging and never reuses the source supplier', async (_, rows, reason) => {
  const draft = makeDraft('OLD/LOT/QFN36/V1/20/2527/T/BOX');
  const values = draft.fields.map(f => f.initial);
  values[0] = 'NEW';
  lookup.mockResolvedValue(rows);
  await expect(buildRelabelRecords(draft, values, false, '')).rejects.toThrow(reason);
});

it('does not bypass a supplier linked explicitly to the QR rule', async () => {
  const draft = makeDraft('OLD/LOT/QFN36/V1/20/2527/T/BOX');
  draft.source.quantityEditContext!.rule.supplierId = 'original';
  jest.mocked(getInventorySupplierById).mockResolvedValueOnce({ id: 'original', name: geehy, binding_count: 1, created_at: '' });
  const values = draft.fields.map(f => f.initial);
  values[0] = 'NEW';
  lookup.mockResolvedValue([binding('NEW', leadcore, 'IC.A')]);
  await expect(buildRelabelRecords(draft, values, false, '')).rejects.toThrow('供应商');
});

it('keeps date-only edits and unrelated templates on the original print path', async () => {
  for (const supplier of [geehy, '南京沁恒微电子股份有限公司']) {
    const draft = makeDraft('OLD/LOT/QFN36/V1/20/2527/T/BOX', apm, '/', supplier);
    const values = draft.fields.map(f => f.initial);
    values[5] = '2528';
    if (supplier !== geehy) values[0] = 'OTHER';
    await expect(buildRelabelRecords(draft, values, false, '')).resolves.toMatchObject([{ supplier, source_qr: values.join('/') }]);
  }
  expect(lookup).not.toHaveBeenCalled();
});
it.each([
  'Pai8301E-W5R;KD20683R1;2642HD;5;N611121460014;A;LEVEL3;3001-260915019',
  'Pai 122U31;FGN695.1;2633TC;4000;2608260410102;A;LEVEL2;3001-260826006;1;01-A0031;',
])('preserves the Rongpai variant and its original terminator', async raw => {
  const fields = ['model', 'batch', 'productionDate', 'quantity', 'traceNo', 'ignore:1', 'version', 'sourceNo'];
  if (raw.endsWith(';')) fields.push('ignore:2', 'package');
  const draft = makeDraft(raw, fields, ';', '荣湃半导体(上海)有限公司');
  const values = draft.fields.map(f => f.initial);
  values[2] = '2201HD';
  const [record] = await buildRelabelRecords(draft, values, false, '');
  expect(record.source_qr).toBe(raw.replace(raw.split(';')[2], '2201HD'));
  expect(record.qr_field_count).toBe(fields.length);
});
