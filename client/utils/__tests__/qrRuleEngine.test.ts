jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { detectRule, QRCodeRuleConflictError, type QRCodeRule } from '../database';
import {
  analyzeQRCodeRuleDetection, getQRCodeRuleValueSpans, getRuleBusinessIssue,
  inspectQRCodeRule, parseWithRule, splitContentByRule,
} from '../qrRuleEngine';
import { rewriteLabelQrQuantity } from '../labelQrQuantity';
import { suggestRuleSeparators } from '../ruleConditions';

const rule = (separator: string, fields: string[], extras: Partial<QRCodeRule> = {}): QRCodeRule => ({
  id: fields.join('-'), name: fields.join('-'), description: '', separator, fieldOrder: fields,
  isActive: true, created_at: '', updated_at: '', ...extras,
});
const dated = ['model', 'productionDate', 'quantity'];
const short = ['model', 'batch', 'quantity'];

describe('shared QR selection and compatibility', () => {
  it.each(['/', '-'])('does not choose the day as quantity on %s, independent of list order', async separator => {
    const code = ['ABC', '2026', '07', '11', '3000'].join(separator);
    const calendar = rule(separator, dated);
    const pieces = rule(separator, ['model', 'batch', 'package', 'quantity', 'traceNo']);
    for (const rules of [[calendar, pieces], [pieces, calendar]]) {
      expect(analyzeQRCodeRuleDetection(code, rules)).toMatchObject({
        selectedRule: null, conflictReason: 'different-values',
        conflictingRules: expect.arrayContaining([calendar, pieces]),
      });
      await expect(detectRule(code, rules)).rejects.toBeInstanceOf(QRCodeRuleConflictError);
    }
    expect(parseWithRule(code, calendar).standardFields.quantity).toBe('3000');
    // A previously configured explicit mapping must still work in isolation.
    expect(parseWithRule(code, pieces).standardFields.quantity).toBe('11');
    const specific = { ...calendar, matchConditions: [{ fieldIndex: 0, keyword: 'ABC' }] };
    await expect(detectRule(code, [pieces, specific])).resolves.toBe(specific);
    const legacy = rule(separator, ['model', 'productionDate', 'ignore:1', 'ignore:2', 'quantity']);
    await expect(detectRule(code, [calendar, legacy])).resolves.toBe(legacy);
  });

  it('does not choose between different models on a field-count tiebreaker', () => {
    const other = rule('/', ['batch', 'model', 'ignore:1', 'ignore:2', 'quantity']);
    expect(analyzeQRCodeRuleDetection('ABC/2026/07/11/3000', [other, rule('/', dated)]))
      .toMatchObject({ selectedRule: null, conflictReason: 'different-values' });
  });

  it('prefers the usable ICW mapping to a generic eight-segment match with a nonnumeric quantity', async () => {
    const code = 'ICW3667B/ICW3667B 2626/SOP7L/8000PCS/WW20260429009-01/2026/07/11 SN';
    const icw = rule('/', ['model', 'version', 'package', 'quantity', 'batch', 'productionDate']);
    const other = rule('/', ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo']);
    await expect(detectRule(code, [other, icw])).resolves.toBe(icw);
    expect(parseWithRule(code, icw).standardFields).toMatchObject({
      quantity: '8000PCS', productionDate: '2026/07/11 SN', batch: 'WW20260429009-01',
    });
  });

  it('checks the original thirteen-field label even with a matching dash condition', async () => {
    const code = 'B}A250825029}TPT75176A-VS1R}MSOP8}250825A64}3000}2535}TAPD12026N}250825A64005N}MSL3}3040000136-BDA}CN}JP}';
    const brace = rule('}', ['ignore:1', 'ignore:2', 'model', 'package', 'batch', 'quantity',
      'productionDate', 'ignore:3', 'traceNo', 'ignore:4', 'ignore:5', 'ignore:6', 'ignore:7']);
    const dash = rule('-', short, { matchConditions: [{ fieldIndex: 0, operator: 'startsWith', keyword: 'B' }] });
    await expect(detectRule(code, [dash, brace])).resolves.toBe(brace);
    expect(parseWithRule(code, brace).standardFields).toMatchObject({ model: 'TPT75176A-VS1R', package: 'MSOP8', quantity: '3000' });
    expect(rewriteLabelQrQuantity(code, brace, 123).sourceQr).toBe(
      code.replace('}3000}', '}123}').replace('250825A64005N}', '250825A64005N-1}'));
  });

  it.each([
    [';', 'ABC;2026;07;11;3000;98765'],
    ['/', 'ABC/2026/02/29/3000'], ['/', 'ABC/2026/02/31/3000/98765'],
    ['/', 'ABC/2026/01/013/3000'], ['/', 'ABC/ID2026/01/01/3000'],
    ['/', 'ABC/2026/07/11/3000/98765'], ['-', 'ABC-2026-07-11-3000-98765'],
  ])('rejects ambiguous or impossible date merges with %s in %s', (sep, code) => {
    expect(inspectQRCodeRule(code, rule(sep, short)).matched).toBe(false);
  });

  it('keeps leap day, configured date prefixes and a neighbouring empty field', () => {
    const r = rule('/', [...dated, 'sourceNo'], { fieldPrefixes: { productionDate: 'D' } });
    const code = 'ABC/D2024/02/29/3000/';
    expect(inspectQRCodeRule(code, r)).toMatchObject({ matched: true, values: ['ABC', '2024/02/29', '3000', ''] });
    expect(rewriteLabelQrQuantity(code, r, 42).sourceQr).toBe('ABC/D2024/02/29/42/');
  });

  it('keeps explicit field prefixes, sample boundaries, and source offsets together', () => {
    const raw = 'P/N:ABC/LOT:B1/QTY:3000/D/C:2026/07/11';
    const r = rule('/', [...short, 'productionDate'], {
      fieldPrefixes: { model: 'P/N:', batch: 'LOT:', quantity: 'QTY:', productionDate: 'D/C:' },
    });
    expect(suggestRuleSeparators(raw).find(item => item.value === '/')?.fieldCount).toBe(4);
    expect(splitContentByRule(raw, rule('/', []))).toEqual(['P/N:ABC', 'LOT:B1', 'QTY:3000', 'D/C:2026/07/11']);
    expect(inspectQRCodeRule(raw, r)).toMatchObject({ matched: true, values: ['ABC', 'B1', '3000', '2026/07/11'] });
    expect(rewriteLabelQrQuantity(raw, r, 45).sourceQr).toBe(raw.replace('3000', '45'));
    const old = rule('/', ['ignore:1', 'model', 'batch', 'quantity']);
    expect(splitContentByRule('P/N:ABC/LOT:B1/QTY:3000', old)).toEqual(['P', 'N:ABC', 'LOT:B1', 'QTY:3000']);
  });

  it('preserves arbitrary configured prefixes and space-padded delimiters', () => {
    const r = rule('/', short, { fieldPrefixes: { model: 'X/Y/Z:' } });
    expect(inspectQRCodeRule('X/Y/Z:ABC/LOT/3000', r).values).toEqual(['ABC', 'LOT', '3000']);
    const padded = rule(' / ', short);
    expect(rewriteLabelQrQuantity('M/AB / LOT / 3000', padded, 90).sourceQr).toBe('M/AB / LOT / 90');
  });

  it.each(['', '/'])('keeps an existing split P/N mapping when the same scan includes a date and ending %j', ending => {
    const raw = 'P/N:ABC/2026/07/11/3000' + ending;
    const old = rule('/', ['ignore:1', ...dated], { fieldPrefixes: { model: 'N:' } });
    const current = rule('/', dated, { fieldPrefixes: { model: 'P/N:' } });
    expect(inspectQRCodeRule(raw, old)).toMatchObject({ matched: true, values: ['P', 'ABC', '2026/07/11', '3000'] });
    expect(inspectQRCodeRule(raw, current)).toMatchObject({ matched: true, values: ['ABC', '2026/07/11', '3000'] });
    for (const r of [old, current]) expect(rewriteLabelQrQuantity(raw, r, 45).sourceQr).toBe(raw.replace('3000', '45'));
  });

  it.each(['\t', ' ', '\r\n', '\u00a0', '\u3000'])('preserves required boundary slots for %j', sep => {
    const r = rule(sep, ['model', 'quantity', 'sourceNo']);
    const raw = ['ABC', '3000', ''].join(sep);
    expect(inspectQRCodeRule(raw, r)).toMatchObject({ matched: true, values: ['ABC', '3000', ''] });
    expect(rewriteLabelQrQuantity(raw, r, 45).sourceQr).toBe(raw.replace('3000', '45'));
    expect(splitContentByRule(sep + 'ABC' + sep + '3000', rule(sep, ['ignore:1', 'model', 'quantity'])))
      .toEqual(['', 'ABC', '3000']);
    expect(splitContentByRule(raw, rule(sep, ['model', 'quantity']))).toEqual(['ABC', '3000']);
  });

  it('only tolerates extra padding for the confirmed B + seven-field Renmao format', () => {
    const raw = 'B  810411G01000101 MOT3114G PDFN5*6 ZYA.C 5000 20261022 0005';
    const r = rule(' ', ['ignore:1', 'version', 'model', 'package', 'batch', 'quantity', 'productionDate', 'sourceNo'],
      { matchConditions: [{ fieldIndex: 0, operator: 'equals', keyword: 'B' }] });
    expect(inspectQRCodeRule(raw, r).matched).toBe(true);
    expect(parseWithRule(raw, r).standardFields.quantity).toBe('5000');
    expect(getQRCodeRuleValueSpans(raw, r).map(span => raw.slice(span.start, span.end))).toEqual(raw.split(' ').filter(Boolean));
    expect(rewriteLabelQrQuantity(raw, r, 6).sourceQr).toBe(raw.replace('5000', '6'));
    expect(inspectQRCodeRule(raw, { ...r, matchConditions: [] }).matched).toBe(false);
    expect(splitContentByRule('ABC  3000', rule(' ', short))).toEqual(['ABC', '', '3000']);
  });

  it('retains query-only rules, clear quantity errors and explicit prefix priority', async () => {
    const query = rule(';', ['model', 'batch']);
    await expect(detectRule('ABC;LOT', [query])).resolves.toBe(query);
    expect(getRuleBusinessIssue('ABC;LOT', query, ['ABC', 'LOT'])).toContain('查询');
    const r = rule(';', ['model', 'quantity']);
    await expect(detectRule('ABC;3,000PCS', [r])).resolves.toBe(r);
    const prefixed = rule(';', ['model', 'quantity'], { fieldPrefixes: { model: 'PN:' } });
    await expect(detectRule('PN:ABC;100', [r, prefixed])).resolves.toBe(prefixed);
    expect(getRuleBusinessIssue('ABC;100', r, ['ABC', '100'])).toBeNull();
  });

  it('does not substitute the lot number for an invalid quantity in an explicit supplier rule', async () => {
    const raw = 'PN:ABC;3,000PCS;98765';
    const supplier = rule(';', ['model', 'quantity', 'batch'], { fieldPrefixes: { model: 'PN:' } });
    await expect(detectRule(raw, [rule(';', short), supplier])).resolves.toBe(supplier);
    const inspection = inspectQRCodeRule(raw, supplier);
    expect(getRuleBusinessIssue(raw, supplier, inspection.values)).toContain('无法入账');
  });
});
