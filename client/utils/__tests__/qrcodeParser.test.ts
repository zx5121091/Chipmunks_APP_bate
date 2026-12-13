jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { detectRule, parseWithRule, type QRCodeRule } from '../database';
import { isQRCode, shouldWaitForQRCodeContinuation } from '../qrcodeParser';

const ruleFor = (separator: string, terminator?: string): QRCodeRule => ({
  id: 'pair', name: '成对字段', description: '', separator, terminator,
  fieldOrder: ['model', 'quantity', 'batch'], isActive: true, created_at: '', updated_at: '',
});

describe('物料码进入作业页', () => {
  it.each(['【】', '（）', '《》', '«»', '{}', '[]', '()', '<>'])('识别 %s 包裹的连续字段', async pair => {
    const [left, right] = Array.from(pair);
    const raw = left + ['ABC123', '3000', 'LOTA'].join(right + left) + right;
    const rule = ruleFor(pair);
    expect(isQRCode(raw)).toBe(true);
    expect(isQRCode(raw, [rule])).toBe(true);
    expect(shouldWaitForQRCodeContinuation(raw, [rule])).toBe(false);
    await expect(detectRule(raw, [rule])).resolves.toEqual(rule);
    expect(parseWithRule(raw, rule).standardFields).toEqual({ model: 'ABC123', quantity: '3000', batch: 'LOTA' });
  });

  it('按对应规则去掉结束符再检查自定义包裹，不改原文', async () => {
    const rule = ruleFor('⟦⟧', 'END');
    const raw = '⟦ABC123⟧⟦3000⟧⟦LOTA⟧END\r\n';
    expect(isQRCode(raw, [rule])).toBe(true);
    expect(isQRCode('⟦ABC123⟧⟦3000⟧END\r\n', [rule])).toBe(true);
    expect(shouldWaitForQRCodeContinuation('⟦ABC123⟧⟦3000⟧END\r\n', [rule])).toBe(true);
    await expect(detectRule(raw, [rule])).resolves.toEqual(rule);
    expect(parseWithRule(raw, rule).standardFields.batch).toBe('LOTA');
  });

  it('首次扫描有多段内容的单侧分隔码可以进入未匹配提示', () => {
    const raw = 'B}A250825029}TPT75176A-VS1R}MSOP8}250825A64}3000}2535}TAPD12026N}250825A64005N}MSL3}3040000136-BDA}CN}JP}';
    expect(isQRCode(raw)).toBe(true);
    expect(isQRCode('ABC@@LOT@@3000')).toBe(true);
    expect(isQRCode('ABC}LOT}')).toBe(false);
    expect(isQRCode('ABC}LOT}', [ruleFor('}')])).toBe(true);
  });

  it.each(['123\r\n', '123\t', 'ABC-123-XY', 'IC.00000305.01', 'ABC 123 XY', 'A_B_100',
    'ABC+LOT+3000', 'A@B', 'https://host/part?a=123', 'sftp://host/path'])('不因候选放行普通条码或网址 %j', raw => {
    expect(isQRCode(raw, [ruleFor('/'), ruleFor('【】')])).toBe(false);
  });
});
