import { getActiveRules, parseWithRule, type QRCodeRule } from '../database';
import { type LabelReprintTask } from '../labelReprint';
import { buildRelabelRecords, nextRelabelSerial, openRelabel, relabelRows } from '../relabel';

jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../database', () => {
  const actual = jest.requireActual('../database');
  return { ...actual, getActiveRules: jest.fn() };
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
  const records = await buildRelabelRecords(draft, values, true, '99');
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
