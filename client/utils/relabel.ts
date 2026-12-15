import {
  detectRule, getActiveRules, getInventoryBindingsByModel, getQRCodeRuleValueSpans, parseWithRule,
  type QRCodeRule, type QRCodeRuleValueSpan,
} from '@/utils/database';
import { bindingMatchesVersion, getBindingVersions } from '@/utils/bindingVersions';
import { resolveInventoryBindingFromSnapshot } from '@/utils/inboundRecords';
import { getApmLabelTemplate, resolveLabelReprintSupplier, type LabelReprintTask, type LabelReprintRecord } from '@/utils/labelReprint';
import { parseQuantity } from '@/utils/quantity';
import { assertRuleSupplierForScan, RuleSupplierValidationError } from '@/utils/ruleSupplierValidation';

export type RelabelField = QRCodeRuleValueSpan & { caption: string; initial: string; suffix: string };
export type RelabelDraft = { source: LabelReprintTask; fields: RelabelField[] };
const captions: Record<string, string> = {
  model: '型号', version: '版本', batch: '批次', package: '封装', quantity: 'QTY',
  productionDate: 'D/C', traceNo: '追溯码', sourceNo: '箱号',
};

// Mirror the helper's choice between a printed P/N and a version with a separate P/N.
export const isApmPartNumber = (version: string) => /^\d{12}$/.test(version);

export function openRelabel(source: LabelReprintTask): RelabelDraft {
  if (source.internalPackageId || !source.quantityEditContext) throw new Error('请扫描供应商原标签');
  const spans = getQRCodeRuleValueSpans(source.sourceQr, source.quantityEditContext.rule);
  const apm = getApmLabelTemplate(source.supplier);
  const names: Record<string, string> = apm ? { ...captions, model: 'DEVICE', batch: 'LOT NO', package: 'PKG',
    version: isApmPartNumber(source.version) ? 'P/N' : 'VER', productionDate: 'DATE', traceNo: 'T/C', sourceNo: 'BOX ID' } : captions;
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

export type RelabelTarget = {
  supplier: string;
  inventoryCode: string;
  unverifiedPartNumber: boolean;
};

export function needsRelabelTarget(source: LabelReprintTask, model: string, version: string) {
  return !!getApmLabelTemplate(source.supplier) && (model !== source.model || version !== source.version);
}

/** Both the editor and the final QR readback resolve the same binding, without changing the source task. */
export async function resolveRelabelTarget(model: string, version: string, rule?: QRCodeRule): Promise<RelabelTarget> {
  if (!model.trim()) throw new Error('请输入型号');
  const bindings = await getInventoryBindingsByModel(model.trim()).catch(() => {
    throw new Error('暂时无法查询物料绑定，请重试');
  });
  if (!bindings.length) throw new Error('该型号尚未绑定，请先绑定物料');
  const supplier = resolveLabelReprintSupplier(model, bindings);
  if (!getApmLabelTemplate(supplier)) throw new Error('仅支持极海与珠海领芯之间改标');

  const exact = bindings.filter(row => bindingMatchesVersion(row, version));
  const matching = exact.length ? exact : bindings.filter(row => !getBindingVersions(row).length);
  const explicitPartNumber = isApmPartNumber(version);
  if (!matching.length) throw new Error(`${explicitPartNumber ? 'P/N' : '版本'} 与该型号不匹配，请核对物料绑定`);
  // A supplier on a different version must never fill an empty supplier on the selected row.
  if (matching.some(row => !row.supplier?.trim())) throw new Error('当前版本未绑定供应商，请补全物料绑定');
  const material = resolveInventoryBindingFromSnapshot(matching, model, version);
  if (material.isAmbiguous) throw new Error('该型号对应多个存货编码，请核对物料绑定');
  if (!material.inventoryCode) throw new Error('该型号尚未绑定存货编码');
  try {
    await assertRuleSupplierForScan({ rule: rule ?? null, materialSupplier: supplier });
  } catch (error) {
    if (error instanceof RuleSupplierValidationError) throw new Error(error.title + '，请核对解析规则');
    throw new Error('暂时无法核对规则供应商，请重试');
  }
  return { supplier, inventoryCode: material.inventoryCode, unverifiedPartNumber: explicitPartNumber && !exact.length };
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

export async function buildRelabelRecords(
  draft: RelabelDraft, values: string[], serial: boolean, count: string, preview?: RelabelTarget,
) {
  const rows = relabelRows(draft, values, serial, count);
  const rules = await getActiveRules();
  const records: LabelReprintRecord[] = [];
  let target: RelabelTarget | undefined;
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
      // Only trace/box numbers advance. Freeze one checked target for the whole batch and its retries.
      if (index === 0 && needsRelabelTarget(draft.source, f.model, f.version || '')) {
        target = await resolveRelabelTarget(f.model, f.version || '', rule);
        if (preview && (preview.supplier !== target.supplier || preview.inventoryCode !== target.inventoryCode
          || preview.unverifiedPartNumber !== target.unverifiedPartNumber)) {
          throw new Error('物料绑定已变化，请核对模板和 P/N 后重试');
        }
      }
      records.push({ ...draft.source.record, model: f.model, batch: f.batch || '', version: f.version || '',
        ...(target && { supplier: target.supplier, inventory_code: target.inventoryCode }),
        production_date: f.productionDate || '', quantity, trace_no: f.traceNo || '', source_no: f.sourceNo || '',
        package: f.package || '', source_qr: qr });
    } catch (error) {
      throw new Error(`第 ${index + 1} 份：${error instanceof Error ? error.message : '标签校验失败'}`);
    }
  }
  return records;
}
