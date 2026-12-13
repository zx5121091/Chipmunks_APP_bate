jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { analyzeQRCodeRuleDetection, detectRule, inspectQRCodeRule, parseWithRule, type QRCodeRule } from '../database';
import { parseQuantity } from '../quantity';
import { displayRuleSeparator, matchesRuleCondition, nextIgnoredRuleField, RULE_SEPARATOR_PRESETS, suggestOptionalRuleFieldPrefix,
  visualizeScanCharacters, suggestRuleFieldPrefix, suggestRuleSeparators, type ConditionOperator } from '../ruleConditions';

const rule: QRCodeRule = {
  id: 'demo', name: 'Demo', description: '', separator: '/',
  fieldOrder: ['ignore:1', 'model', 'quantity'], isActive: true, created_at: '', updated_at: '',
};

describe('rule editor diagnostics', () => {
  it('keeps preset order and uses the same names in suggestions without changing the separator', () => {
    expect(RULE_SEPARATOR_PRESETS.map(displayRuleSeparator)).toEqual([
      '/', '|', ',', '*', '#', '空格', ';', ':', '回车', '换行', '回车换行', '制表符', 'GS', 'RS',
      '{…}', '(…)', '[…]', '<…>',
    ]);
    for (const value of RULE_SEPARATOR_PRESETS) {
      const content = ['{}', '()', '[]', '<>'].includes(value)
        ? `${value[0]}A${value[1]}${value[0]}10${value[1]}`
        : `A${value}10`;
      expect(suggestRuleSeparators(content, [value])).toContainEqual({
        value, label: displayRuleSeparator(value), fieldCount: 2,
      });
    }
    expect(displayRuleSeparator('||')).toBe('||');
    expect(displayRuleSeparator('constructor')).toBe('constructor');
    expect(displayRuleSeparator('|\t\n')).toBe('|【TAB】【LF】');
    expect(visualizeScanCharacters('A\tB\n')).toBe('A【TAB】B【LF】\n');
  });

  it('recommends separators for real samples without guessing fields', () => {
    expect(suggestRuleSeparators('08-Feb-26 ICW1117A50S3G SOT223 CP GQ06160 2500')[0])
      .toEqual({ value: ' ', label: '空格', fieldCount: 6 });
    expect(suggestRuleSeparators('PN:QM4051&QTY:8000 PCS&DATE:2026/08/06;')[0].value).toBe('&');
    expect(suggestRuleSeparators('A\r\nB\r\n100\r\n')).toEqual([{ value: '\r\n', label: '回车换行', fieldCount: 3 }]);
    expect(suggestRuleSeparators('A||B||100')[0]).toEqual({ value: '||', label: '||', fieldCount: 3 });
    expect(suggestRuleSeparators('{A}{100}')[0].value).toBe('{}');
    expect(suggestRuleSeparators('A~B~100', ['~'])[0].value).toBe('~');
    expect(suggestRuleSeparators('MODEL-123')).toEqual([]);
    expect(suggestRuleSeparators('https://example.com/A')).toEqual([]);
  });

  it.each(Array.from('{}[]()<>'))('recognizes %s used alone and preserves empty middle fields', separator => {
    expect(suggestRuleSeparators('A' + separator + '100')).toEqual([
      { value: separator, label: separator, fieldCount: 2 },
    ]);
    const raw = ['A', '', '100', ''].join(separator);
    expect(suggestRuleSeparators(raw)[0]).toMatchObject({ value: separator, fieldCount: 3 });
    expect(inspectQRCodeRule(raw, { ...rule, separator }).parts).toEqual(['A', '', '100']);
  });

  it.each(['{}', '[]', '()', '<>'])('keeps wrapped fields together for %s', pair => {
    const raw = ['A', 'LOT', '100'].map(part => pair[0] + part + pair[1]).join('');
    expect(suggestRuleSeparators(raw).map(item => item.value)).toEqual([pair]);
    expect(suggestRuleSeparators(raw, [pair[1]])[0]).toMatchObject({ value: pair, fieldCount: 3 });
  });

  it.each(['【】', '（）', '《》', '«»', '「」', '『』', '［］', '｛｝', '〈〉'])('recommends both sides of %s', pair => {
    const raw = ['ABC123', '3000', 'LOTA'].map(part => pair[0] + part + pair[1]).join('');
    expect(suggestRuleSeparators(raw).map(item => item.value)).toEqual([pair]);
    expect(suggestRuleSeparators(raw, [pair[1], pair])[0]).toMatchObject({ value: pair, fieldCount: 3 });
    expect(inspectQRCodeRule(raw, { ...rule, separator: pair }).parts).toEqual(['ABC123', '3000', 'LOTA']);
  });

  it('recognizes a configured custom wrapper even when it is not a preset', () => {
    expect(suggestRuleSeparators('⟦ABC⟧⟦LOT⟧⟦100⟧', ['⟦⟧'])[0]).toMatchObject({ value: '⟦⟧', fieldCount: 3 });
  });

  it.each([
    ['B 810411G01000101 MOT3114G PDFN5*6 ZYA.C 5000 20261022 0005', ' ', 8],
    ['B  810411G01000101 MOT3114G PDFN5*6 ZYA.C 5000 20261022 0005', ' ', 9],
    ['P/N:LTA8292XS8/R8,PKG:SOIC-8L,QTY:4000,D/C:J-L14,LOT:231012PJ,DATE:17-04-2023', ',', 6],
    ['BOYA MICROELECTRONICS/\r\nPART NO.:BY25Q128ESSIG(R)/\r\nPACKAGE:SOP8-208MIL/\r\nQUANTITY:4000/\r\nLOT ID:AP5G751/\r\nDATE CODE:2620/Track ID:\r\nTP260619006-00100/MSL3', '/', 8],
    ['ICW3667B/ICW3667B 2626/SOP7L/8000PCS/WW20260429009-01/2026/07/11 SN', '/', 6],
    ['ABC@2026/07/11@3000', '@', 3],
    ['P/N:ABC/LOT:B1/QTY:3000', '/', 3],
    ['M/AB / LOT / 3000', ' / ', 3],
  ] as const)('puts real field boundaries ahead of embedded punctuation for %s', (raw, value, fieldCount) => {
    expect(suggestRuleSeparators(raw, ['/', '-', ' ', '*', '\r\n'])[0]).toMatchObject({ value, fieldCount });
  });

  it.each(['@@', '::', '@_@'])('offers the repeated sequence %s and keeps the single-character alternative', value => {
    const raw = ['ABC', 'LOT', '3000', ''].join(value);
    const suggestions = suggestRuleSeparators(raw);
    expect(suggestions[0]).toMatchObject({ value, fieldCount: 3 });
    expect(suggestions.some(item => item.value === value[0] && item.fieldCount > 3)).toBe(true);
  });

  it.each(['-', '_', '+', '='])('allows %s as a fallback when repeated with a quantity', value => {
    expect(suggestRuleSeparators(['ABC', 'LOT', '3000'].join(value))[0]).toMatchObject({ value, fieldCount: 3 });
    expect(suggestRuleSeparators(['ABC', 'LOT', '3000'].join(value) + ';B;1000')[0].value).toBe(';');
  });

  it.each(['\x1F', '\u00a0', '\u3000', '\u200b'])('keeps hidden separator %j as the exact original character', value => {
    const [suggestion] = suggestRuleSeparators(['ABC', 'LOT', '3000'].join(value));
    expect(suggestion).toMatchObject({ value, fieldCount: 3 });
    expect(suggestion.label).toMatch(/【.+】/);
  });

  it('ranks repeated field boundaries ahead of embedded punctuation without changing configured rules', () => {
    const raw = 'TPT75176A-VS1R}MSOP8}3000}3040000136-BDA}';
    const expected = { value: '}', label: '}', fieldCount: 4 };
    expect(suggestRuleSeparators(raw)).toEqual([expected]);
    expect(suggestRuleSeparators(raw, ['/', '-', '}', '}'])).toEqual([
      expected, { value: '-', label: '-', fieldCount: 3 },
    ]);
    expect(suggestRuleSeparators('MODEL-LOT-100', ['-'])[0].value).toBe('-');
    expect(suggestRuleSeparators('MODEL~LOT~100')[0]).toMatchObject({ value: '~', fieldCount: 3 });
    expect(suggestRuleSeparators('型号，批次，数量，')[0]).toMatchObject({ value: '，', fieldCount: 3 });
    expect(suggestRuleSeparators('A@@B@@100', ['@@'])).toEqual([{ value: '@@', label: '@@', fieldCount: 3 }]);
    expect(suggestRuleSeparators('A~B', ['~'])[0].value).toBe('~');
  });

  it('uses the repeated ending marker to resolve short labels with an embedded hyphen or date', () => {
    for (const model of ['TPT75176A-VS1R', 'TPT-75176A-VS1R']) {
      expect(suggestRuleSeparators(model + '}3000}', ['/', '-'])[0]).toMatchObject({ value: '}', fieldCount: 2 });
    }
    expect(suggestRuleSeparators('A}2026/07/11}B}', ['/'])[0]).toMatchObject({ value: '}', fieldCount: 3 });
    expect(suggestRuleSeparators('MODEL-2026-01-01-LOT', ['-'])[0]).toMatchObject({ value: '-', fieldCount: 3 });
  });

  it('avoids guessing from model characters, isolated punctuation, empty tails and URLs', () => {
    for (const value of ['TPT75176A-VS1R', 'AB-11-CD', 'R1.0.2', 'A_B_C', 'M+N+1', 'IC@V2', 'IC(Rev)A',
      '}MODEL}', 'MODEL}}', 'https://example.com/A}B}100}', 'A}'.repeat(129)]) {
      expect(suggestRuleSeparators(value)).toEqual([]);
    }
    expect(suggestRuleSeparators('A}'.repeat(128))[0].fieldCount).toBe(128);
  });

  it('only protects complete calendar dates with the selected separator', () => {
    expect(suggestRuleSeparators('2026/07/11')).toEqual([]);
    expect(suggestRuleSeparators('MODEL/2024/2/29/LOT')[0]).toEqual({ value: '/', label: '/', fieldCount: 3 });
    expect(suggestRuleSeparators('MODEL/2026/2/29/LOT')[0].fieldCount).toBe(5);
    expect(suggestRuleSeparators('MODEL-2026-01-01-LOT')[0]).toEqual({ value: '-', label: '-', fieldCount: 3 });
    expect(suggestRuleSeparators('MODEL/ID2026/01/01/LOT')[0].fieldCount).toBe(5);
    expect(suggestRuleSeparators('MODEL/2026/01/013/LOT')[0].fieldCount).toBe(5);
    expect(suggestRuleSeparators('MODEL/DATE: 2026 / 01 / 01 SN/LOT').find(item => item.value === '/')?.fieldCount).toBe(3);
  });

  it.each(['', '%'])('recommends percent separators for the ten-segment label with ending %j', ending => {
    const content = 'NSI6801EB-DSWFR%H20B55%2634%1000%SOW6%NSI2636068%F%NSI2636068X39%S%NSI6801EB-DSWFRC' + ending;
    expect(suggestRuleSeparators(content)).toEqual([{ value: '%', label: '%', fieldCount: 10 }]);
    expect(suggestRuleSeparators(content, ['%'])).toEqual([{ value: '%', label: '%', fieldCount: 10 }]);
  });

  it('keeps empty middle segments in percent-separated recommendations and excludes URL escapes', () => {
    expect(suggestRuleSeparators('MODEL%%100%')).toEqual([{ value: '%', label: '%', fieldCount: 3 }]);
    expect(suggestRuleSeparators('https://example.com/MODEL%20LOT%20100')).toEqual([]);
  });

  it('detects generic prefix syntax without relying on field-name presets', () => {
    expect(suggestRuleFieldPrefix('PART NO.:QM4051PW', '/')).toBe('PART NO.:');
    expect(suggestRuleFieldPrefix('QTY:8000 PCS', '/')).toBe('QTY:');
    expect(suggestRuleFieldPrefix('P/N:LTC8836XS8/R8', ',')).toBe('P/N:');
    expect(suggestRuleFieldPrefix('D/C:S-O5D', ',')).toBe('D/C:');
    expect(suggestRuleFieldPrefix('LTC8836XS8/R8', ',')).toBe('');
    expect(suggestRuleFieldPrefix('CUSTOM<>VALUE', '/')).toBe('CUSTOM<>');
    expect(suggestRuleFieldPrefix('Track ID:\r\nTP260619006-00100', '/')).toBe('Track ID:');
    expect(suggestRuleFieldPrefix('QTY=3000', ';')).toBe('QTY=');
    expect(suggestOptionalRuleFieldPrefix('QTY:3000', ';')).toBe('');
    expect(suggestRuleFieldPrefix('IC:555', ':')).toBe('');

    const prefixed = {
      ...rule,
      fieldOrder: ['model', 'quantity'],
      fieldPrefixes: { model: 'PART NO.:', quantity: 'QTY:' },
    };
    const inspection = inspectQRCodeRule('PART NO.:QM4051PW;QTY:8000 PCS', {
      ...prefixed,
      separator: ';',
    });
    expect(inspection.values).toEqual(['QM4051PW', '8000 PCS']);
    expect(parseQuantity(inspection.values[1])).toBe(8000);
    expect(parseWithRule('PART NO.:QM4051PW;QTY:8000 PCS', {
      ...prefixed,
      separator: ';',
    }).standardFields).toEqual({ model: 'QM4051PW', quantity: '8000 PCS' });
  });

  it('keeps uncertain prefixes out of automatic assignment without changing saved prefixes', () => {
    const raw = 'PA+12;SOP(EP)8;3000';
    expect(suggestRuleFieldPrefix('PA+12', ';')).toBe('');
    expect(suggestRuleFieldPrefix('SOP(EP)8', ';')).toBe('');
    expect(suggestOptionalRuleFieldPrefix('PA+12', ';')).toBe('PA+');
    expect(suggestOptionalRuleFieldPrefix('SOP(EP)8', ';')).toBe('SOP(EP)');
    const saved = { ...rule, fieldOrder: ['model', 'package', 'quantity'], separator: ';' };
    expect(parseWithRule(raw, saved).standardFields).toEqual({ model: 'PA+12', package: 'SOP(EP)8', quantity: '3000' });
    expect(parseWithRule(raw, { ...saved, fieldPrefixes: { model: 'PA+', package: 'SOP(EP)' } }).standardFields)
      .toEqual({ model: '12', package: '8', quantity: '3000' });
  });
  it.each<[ConditionOperator | undefined, string, boolean]>([
    [undefined, 'XPO-123', true], ['contains', 'XPO-123', true],
    ['startsWith', 'PO-123', true], ['startsWith', 'XPO-123', false],
    ['equals', 'PO-', true], ['equals', 'PO-123', false],
    ['endsWith', '123PO-', true], ['endsWith', 'PO-123', false],
  ])('matches operator %s against %s', (operator, text, expected) => {
    expect(matchesRuleCondition(text, { operator, keyword: 'po-' })).toBe(expected);
  });

  it('keeps old contains semantics and requires every condition', async () => {
    const legacy = { ...rule, matchConditions: [{ fieldIndex: 0, keyword: 'PO-' }] };
    await expect(detectRule('XPO-123/A/100', [legacy])).resolves.toBe(legacy);
    const strict = { ...rule, matchConditions: [
      { fieldIndex: 0, keyword: 'PO-', operator: 'startsWith' as const },
      { fieldIndex: 1, keyword: 'A', operator: 'equals' as const },
    ] };
    expect(inspectQRCodeRule('XPO-123/A/100', strict).errors).toContain('第1段不满足“开头是 PO-”');
    await expect(detectRule('PO-123/AB/100', [strict])).resolves.toBeNull();
    await expect(detectRule('PO-123/A/100', [strict])).resolves.toBe(strict);
  });

  it('reports counts and prefix failures using the live detector', async () => {
    const prefixed = { ...rule, fieldPrefixes: { model: 'PN:' } };
    const diagnostic = inspectQRCodeRule('PO-1/OTHER:A/100/extra', prefixed);
    expect(diagnostic.errors).toEqual(['需要3段，实际4段', '第2段前缀不匹配：PN:']);
    await expect(detectRule('PO-1/OTHER:A/100/extra', [prefixed])).resolves.toBeNull();
    const good = inspectQRCodeRule('PO-1/PN:A/100', prefixed);
    expect(good).toMatchObject({ matched: true, values: ['PO-1', 'A', '100'] });
  });

  it('ignores local fields without losing positional conditions or polluting business data', () => {
    expect(nextIgnoredRuleField(['ignore:1', 'ignore:3'])).toBe('ignore:2');
    expect(parseWithRule('PO-1/A/100', rule)).toEqual({ standardFields: { model: 'A', quantity: '100' }, customFields: {} });
    const mixed = { ...rule, fieldOrder: ['ignore:1', 'custom:old', 'quantity'] };
    expect(parseWithRule('PO-1/A/100', mixed)).toEqual({ standardFields: { quantity: '100' }, customFields: {} });
  });

  it('exposes hidden characters without mutating the sample', () => {
    const raw = 'A \r\nB\t\x1D\x1E\x04\u200b';
    expect(visualizeScanCharacters(raw)).toBe('A【空格】【CR】【LF】\nB【TAB】【GS】【RS】【EOT】【U+200B】');
    expect(raw).toBe('A \r\nB\t\x1D\x1E\x04\u200b');
  });

  it('exposes all overlapping matches while live detection still rejects equal-priority conflicts', async () => {
    const other = { ...rule, id: 'other', name: 'Other', fieldOrder: ['ignore:1', 'batch', 'quantity'] };
    expect([rule, other].filter(item => inspectQRCodeRule('PO-1/A/100', item).matched)).toHaveLength(2);
    await expect(detectRule('PO-1/A/100', [rule, other])).rejects.toThrow('同时匹配多个解析规则');
  });

  it('uses the same live priority analysis to distinguish a prefixed rule from a broad rule', () => {
    const generic: QRCodeRule = {
      ...rule,
      id: 'generic',
      name: 'Generic',
      fieldOrder: ['model', 'batch', 'quantity'],
    };
    const prefixed: QRCodeRule = {
      ...generic,
      id: 'prefixed',
      name: 'Prefixed',
      fieldPrefixes: { model: 'PN:' },
    };

    const analysis = analyzeQRCodeRuleDetection('PN:MODEL/LOT/100', [generic, prefixed]);
    expect(analysis.matchedRules.map(item => item.id)).toEqual(['generic', 'prefixed']);
    expect(analysis.selectedRule?.id).toBe('prefixed');
    expect(analysis.conflictingRules).toEqual([]);
  });

  it('reports only truly equal-priority matches as conflicts in editor analysis', () => {
    const other: QRCodeRule = {
      ...rule,
      id: 'other',
      name: 'Other',
      fieldOrder: ['model', 'package', 'quantity'],
    };

    const analysis = analyzeQRCodeRuleDetection('MODEL/PKG/100', [
      { ...rule, fieldOrder: ['model', 'batch', 'quantity'] },
      other,
    ]);
    expect(analysis.selectedRule).toBeNull();
    expect(analysis.conflictingRules.map(item => item.name).sort()).toEqual(['Demo', 'Other']);
  });

  it('distinguishes the real eight-segment Boya layout from the broad Jihai layout by prefixes', () => {
    const jihai: QRCodeRule = {
      id: 'jihai', name: '极海半导体', description: '', separator: '/',
      fieldOrder: ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo'],
      isActive: true, created_at: '', updated_at: '',
    };
    const boya: QRCodeRule = {
      id: 'boya', name: '博雅', description: '', separator: '/',
      fieldOrder: ['ignore:1', 'model', 'package', 'quantity', 'batch', 'productionDate', 'sourceNo', 'ignore:2'],
      fieldPrefixes: {
        model: 'PART NO.:', package: 'PACKAGE:', quantity: 'QUANTITY:',
        batch: 'LOT ID:', productionDate: 'DATE CODE:', sourceNo: 'Track ID:',
      },
      isActive: true, created_at: '', updated_at: '',
    };
    const boya2: QRCodeRule = {
      ...boya,
      id: 'boya-2',
      name: '博雅_2',
      fieldOrder: ['ignore:1', 'model', 'package', 'quantity', 'batch', 'productionDate', 'ignore:2', 'sourceNo'],
    };
    const content = 'BOYA MICROELECTRONICS/PART NO.:BY25Q128ESSIG(R)/PACKAGE:SOP8-208MIL/QUANTITY:4000/LOT ID:AP5V193/DATE CODE:2632/Track ID:BY20260916001/MSL3';

    const analysis = analyzeQRCodeRuleDetection(content, [jihai, boya, boya2]);
    expect(analysis.selectedRule?.id).toBe('boya');
    expect(analysis.conflictingRules).toEqual([]);
  });

  it('reports empty input and URL exclusions, and supports a custom ending', () => {
    expect(inspectQRCodeRule('', rule).matched).toBe(false);
    expect(inspectQRCodeRule('https://A/100', rule).errors).toContain('网址不作为物料二维码解析');
    expect(inspectQRCodeRule('PO-1/A/100END\r\n', { ...rule, terminator: 'END' }))
      .toMatchObject({ matched: true, values: ['PO-1', 'A', '100'] });
  });
});
