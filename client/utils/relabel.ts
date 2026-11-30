import { detectRule, getActiveRules, getQRCodeRuleValueSpans, parseWithRule, type QRCodeRuleValueSpan } from '@/utils/database';
import type { LabelReprintTask, LabelReprintRecord } from '@/utils/labelReprint';
import { parseQuantity } from '@/utils/quantity';

export type RelabelField = QRCodeRuleValueSpan & { caption: string; initial: string; suffix: string };
export type RelabelDraft = { source: LabelReprintTask; fields: RelabelField[] };
const captions: Record<string, string> = {
  model: '型号', version: '版本', batch: '批次', package: '封装', quantity: 'QTY',
  productionDate: 'D/C', traceNo: '追溯码', sourceNo: '箱号',
};

export function openRelabel(source: LabelReprintTask): RelabelDraft {
  if (source.internalPackageId || !source.quantityEditContext) throw new Error('请扫描供应商原标签');
  const spans = getQRCodeRuleValueSpans(source.sourceQr, source.quantityEditContext.rule);
  const apm = ['珠海极海半导体有限公司', '珠海领芯科技有限公司'].includes(source.supplier);
  const names: Record<string, string> = apm ? { ...captions, model: 'DEVICE', batch: 'LOT NO', package: 'PKG',
    version: /^\d{12}$/.test(source.version) ? 'P/N' : 'VER', productionDate: 'DATE', traceNo: 'T/C', sourceNo: 'BOX ID' } : captions;
  const seen = new Set<string>();
  const fields = spans.map((span, index) => {
    if (captions[span.field] && seen.has(span.field)) throw new Error('解析规则有重复字段，无法确定要修改的位置');
    seen.add(span.field);
    const digits = span.field === 'quantity' ? /^\d+/.exec(span.value)?.[0] : undefined;
    return { ...span, caption: names[span.field] || `第 ${index + 1} 段`, initial: digits ?? span.value,
      suffix: digits ? span.value.slice(digits.length) : '' };
  });
  return { source, fields };
}

/** Increment a terminal decimal or alphabetic sequence without numeric precision loss. */
export function nextRelabelSerial(value: string): string {
  const match = /(?:\d+|[A-Z]+|[a-z]+)$/.exec(value);
  if (!match) throw new Error('编号末尾需要是数字或英文字母');
  const digits = [...match[0]];
  const numeric = /\d/.test(digits[0]);
  const first = numeric ? '0' : digits[0] >= 'a' ? 'a' : 'A';
  const last = numeric ? '9' : first === 'a' ? 'z' : 'Z';
  let carry = true;
  for (let i = digits.length - 1; i >= 0 && carry; i--) {
    carry = digits[i] === last;
    digits[i] = carry ? first : String.fromCharCode(digits[i].charCodeAt(0) + 1);
  }
  return value.slice(0, match.index) + (carry ? numeric ? '1' : first : '') + digits.join('');
}

export function relabelRows(draft: RelabelDraft, values: string[], serial: boolean, countText: string) {
  if (values.length !== draft.fields.length) throw new Error('标签字段不完整');
  const count = serial ? Number(countText) : 1;
  if (serial && (!/^\d{1,2}$/.test(countText) || count < 1 || count > 99)) throw new Error('请输入 1 至 99 份');
  const indexes = draft.fields.flatMap(({ field }, i) => (field === 'traceNo' || field === 'sourceNo') && values[i] ? [i] : []);
  if (serial && !indexes.length) throw new Error('此标签没有追溯码或箱号');
  const rows = [values];
  while (rows.length < count) {
    const next = [...rows[rows.length - 1]];
    for (const i of indexes) {
      try { next[i] = nextRelabelSerial(next[i]); }
      catch { throw new Error(`${draft.fields[i].caption} 末尾需要是数字或英文字母`); }
    }
    rows.push(next);
  }
  return rows;
}

export async function buildRelabelRecords(draft: RelabelDraft, values: string[], serial: boolean, count: string) {
  const rows = relabelRows(draft, values, serial, count);
  const rules = await getActiveRules();
  const records: LabelReprintRecord[] = [];
  for (const [index, row] of rows.entries()) {
    try {
      let qr = draft.source.sourceQr;
      const expected = row.map((value, i) => value + draft.fields[i].suffix);
      for (let i = row.length - 1; i >= 0; i--) {
        const span = draft.fields[i];
        if (row[i] !== span.initial) qr = qr.slice(0, span.start) + expected[i] + qr.slice(span.end);
      }
      const rule = await detectRule(qr, rules);
      if (!rule || rule.id !== draft.source.quantityEditContext?.rule.id) throw new Error('二维码未匹配原解析规则，请检查修改的字段');
      const actual = getQRCodeRuleValueSpans(qr, rule);
      if (actual.length !== expected.length || actual.some((s, i) => s.field !== draft.fields[i].field || s.value !== expected[i])) {
        throw new Error('二维码字段回读不一致，请检查分隔符和字段内容');
      }
      const f = parseWithRule(qr, rule).standardFields;
      const quantity = parseQuantity(f.quantity);
      if (!f.model?.trim() || quantity === null) throw new Error('型号不能为空，数量须为正整数');
      records.push({ ...draft.source.record, model: f.model, batch: f.batch || '', version: f.version || '',
        production_date: f.productionDate || '', quantity, trace_no: f.traceNo || '', source_no: f.sourceNo || '',
        package: f.package || '', source_qr: qr });
    } catch (error) {
      throw new Error(`第 ${index + 1} 份：${error instanceof Error ? error.message : '标签校验失败'}`);
    }
  }
  return records;
}
