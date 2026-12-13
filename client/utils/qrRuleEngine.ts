import type { InventoryBinding, QRCodeRule } from './database';
import { bindingMatchesVersion, getBindingVersions } from './bindingVersions';
import { DONGWEI_SUPPLIER } from './dongweiLabel';
import { isInternalLabelInput } from './internalLabelCode';
import { migrateLegacyRuleFields } from './legacyRuleFields';
import { parseQuantity } from './quantity';
import { evaluateRuleConditions, isIgnoredRuleField } from './ruleConditions';
import { stripRuleTerminator } from './ruleTerminator';
import { getBracketPairFromSeparator, isRuleDate, isSplitLabelPrefix, matchesBracketPair } from './qrSeparators';

/** Used after lookup by model. Transactions still read bindings on their own writer connection. */
export function hasDongweiBinding(bindings: readonly InventoryBinding[], version?: string): boolean {
  const exact = bindings.filter(binding => bindingMatchesVersion(binding, version));
  const matching = exact.length ? exact : bindings.filter(binding => getBindingVersions(binding).length === 0);
  const codes = new Set(matching.map(binding => binding.inventory_code.trim().toUpperCase()));
  return codes.size === 1 && !codes.has('') && matching.every(binding => binding.supplier?.trim() === DONGWEI_SUPPLIER);
}

/** Business readiness is separate from structural validity. A query-only rule is still legal. */
export function getRuleBusinessIssue(content: string, rule: QRCodeRule, values: readonly string[]): string | null {
  if (isInternalLabelInput(content)) return '内部标签保留前缀 HLS~，请核对标签类型';
  const model = rule.fieldOrder.indexOf('model');
  if (model < 0) return '型号字段尚未分配';
  if (!values[model]?.trim()) return '型号为空，无法用于作业';
  const quantity = rule.fieldOrder.indexOf('quantity');
  if (quantity < 0) return '未配置数量，仅可用于查询';
  if (parseQuantity(values[quantity]) === null) return '数量不是有效的正整数，业务扫码将无法入账';
  return null;
}

type QRCodeSplitRule = Pick<QRCodeRule, 'separator' | 'fieldOrder' | 'fieldPrefixes' | 'terminator' | 'supplierName' | 'matchConditions'>;
type Token = { value: string; start: number; end: number };

const renmaoFields = ['version', 'model', 'package', 'batch', 'quantity', 'productionDate', 'sourceNo'];

// A space placeholder is meaningful in ordinary rules. Only the established
// Renmao B + seven non-empty fields layout allows padding between values.
function allowsRenmaoPadding(rule: QRCodeSplitRule, tokens: Token[]): boolean {
  return rule.separator === ' ' && tokens[0]?.value === 'B' && rule.fieldOrder.length === 8 &&
    isIgnoredRuleField(rule.fieldOrder[0]) &&
    renmaoFields.every((field, i) => rule.fieldOrder[i + 1] === field) &&
    (rule.supplierName === '广东仁懋电子有限公司' ||
      rule.matchConditions?.some(c => c?.fieldIndex === 0 && c.operator === 'equals' && c.keyword === 'B') === true);
}

function tokenize(content: string, start: number, end: number, separator: string): Token[] {
  const tokens: Token[] = [];
  let cursor = start;
  while (cursor <= end) {
    const next = separator ? content.indexOf(separator, cursor) : -1;
    const stop = next >= 0 && next + separator.length <= end ? next : end;
    tokens.push({ value: content.slice(cursor, stop).trim(), start: cursor, end: stop });
    if (stop === end) break;
    cursor = stop + separator.length;
  }
  return tokens;
}

function trimSurplusTail(tokens: Token[], count: number) {
  while (count && tokens.length > count && tokens[tokens.length - 1].value === '') tokens.pop();
  return tokens;
}

function mergeTokens(tokens: Token[], start: number, count: number, separator: string): Token {
  const group = tokens.slice(start, start + count);
  return { start: group[0].start, end: group[count - 1].end, value: group.map(token => token.value).join(separator) };
}

/** One pass. A merge must have positive evidence at this position, not simply make the count fit. */
function joinProtectedFields(tokens: Token[], rule: QRCodeSplitRule, content: string, protectPrefixes = true): Token[] {
  const fields: Token[] = [];
  const sep = rule.separator;
  for (let i = 0; i < tokens.length; i++) {
    let token = tokens[i];
    const prefix = rule.fieldPrefixes?.[rule.fieldOrder[fields.length]];
    if (protectPrefixes && prefix && sep && prefix.includes(sep)) {
      const length = getConfiguredFieldPrefixMatchLength(content.slice(token.start), prefix);
      if (length !== null) {
        const first = i;
        while (i + 1 < tokens.length && tokens[i].end < token.start + length) i++;
        if (i > first) token = mergeTokens(tokens, first, i - first + 1, sep);
      }
    } else if (protectPrefixes && i + 1 < tokens.length && isSplitLabelPrefix(token.value, tokens[i + 1].value, sep)) {
      token = mergeTokens(tokens, i, 2, sep);
      i++;
    }
    if (i + 2 < tokens.length && isRuleDate(stripConfiguredFieldPrefix(token.value, prefix),
      tokens[i + 1].value, tokens[i + 2].value, sep)) {
      token = mergeTokens([token, tokens[i + 1], tokens[i + 2]], 0, 3, sep);
      i += 2;
    }
    fields.push(token);
  }
  return fields;
}

/** Parsing and quantity editing share the same boundaries, including original character offsets. */
function getFieldTokens(content: string, rule: QRCodeSplitRule, editing = false): Token[] {
  const separator = rule.separator;
  const count = rule.fieldOrder.length;
  const stripped = stripRuleTerminator(content, rule.terminator === separator ? undefined : rule.terminator).content;
  const text = stripped.trim();
  let start = stripped.length - stripped.trimStart().length;
  let end = start + text.length;
  const pair = getBracketPairFromSeparator(separator);
  let delimiter = separator;
  if (pair && matchesBracketPair(text, pair.left, pair.right)) {
    start += pair.left.length;
    end -= pair.right.length;
    delimiter = pair.right + pair.left;
  }
  let tokens = tokenize(stripped, start, end, delimiter);
  if (editing && tokens.length > 256) throw new Error('二维码分段过多，无法安全修改数量。');
  if (!count) return joinProtectedFields(tokens, rule, stripped);
  // Keep an exact legacy layout (including separate year/month/day slots).
  // For tab/space-separated records, recover the required empty boundary fields
  // before dropping scanner whitespace. Never shift an already exact record.
  if (tokens.length < count && delimiter && !delimiter.trim() && text) {
    while (start >= delimiter.length && stripped.slice(start - delimiter.length, start) === delimiter) start -= delimiter.length;
    while (stripped.startsWith(delimiter, end)) end += delimiter.length;
    tokens = tokenize(stripped, start, end, delimiter);
  }
  if (tokens.length <= count) return tokens;
  // Preserve empty fields after a protected date: a terminal separator may be a required slot.
  const exact = trimSurplusTail([...tokens], count);
  if (exact.length === count) return exact;
  if (allowsRenmaoPadding(rule, tokens)) {
    const compact = tokens.filter(token => token.value);
    if (compact.length === count) return compact;
  }
  // Some existing slash rules deliberately assign P and N:... separately.
  // Preserve that layout if protecting only the calendar date already fits it.
  if (separator === '/' && tokens.some((token, i) => i + 1 < tokens.length &&
    isSplitLabelPrefix(token.value, tokens[i + 1].value, separator))) {
    const previous = trimSurplusTail(joinProtectedFields(tokens, rule, stripped, false), count);
    if (previous.length === count && previous.every((token, i) => {
      const prefix = rule.fieldPrefixes?.[rule.fieldOrder[i]];
      return !prefix?.trim() || doesConfiguredFieldPrefixMatch(token.value, prefix);
    })) return previous;
  }
  return trimSurplusTail(joinProtectedFields(tokens, rule, stripped), count);
}

export const splitContentByRule = (content: string, rule: QRCodeSplitRule): string[] =>
  getFieldTokens(content, rule).map(token => token.value);

const getConfiguredFieldPrefixMatchLength = (value: string, prefix?: string): number | null => {
  const normalizedPrefix = prefix?.replace(/\s+/g, '').toLowerCase();
  if (!normalizedPrefix) {
    return null;
  }

  let consumedLength = 0;
  let normalizedHead = '';

  while (consumedLength < value.length && normalizedHead.length < normalizedPrefix.length) {
    const char = value[consumedLength];
    consumedLength += 1;

    if (!/\s/.test(char)) {
      normalizedHead += char.toLowerCase();
    }
  }

  return normalizedHead === normalizedPrefix ? consumedLength : null;
};

const doesConfiguredFieldPrefixMatch = (value: string, prefix?: string): boolean => {
  return getConfiguredFieldPrefixMatchLength(value, prefix) !== null;
};

export interface QRCodeRuleValueSpan {
  field: string;
  value: string;
  start: number;
  end: number;
}

/** Read-only offsets for editing a scanned label without rebuilding its formatting. */
export const getQRCodeRuleValueSpans = (content: string, originalRule: QRCodeRule): QRCodeRuleValueSpan[] => {
  const rule = migrateLegacyRuleFields(originalRule);
  if (!rule.separator || !rule.fieldOrder.length) {
    throw new Error('解析规则缺少分隔符或字段，无法定位标签内容。');
  }
  const tokens = getFieldTokens(content, rule, true);
  if (tokens.length !== rule.fieldOrder.length) {
    throw new Error('二维码字段数量与解析规则不一致，无法安全修改数量。');
  }
  return rule.fieldOrder.map((field, index) => {
    const token = tokens[index];
    let valueStart = token.start;
    let valueEnd = token.end;
    let sourceValue = content.slice(valueStart, valueEnd);
    valueStart += sourceValue.length - sourceValue.trimStart().length;
    valueEnd = valueStart + sourceValue.trim().length;
    sourceValue = content.slice(valueStart, valueEnd);
    const prefixLength = getConfiguredFieldPrefixMatchLength(sourceValue, rule.fieldPrefixes?.[field]);
    if (prefixLength !== null) {
      valueStart += prefixLength;
      sourceValue = content.slice(valueStart, valueEnd);
      valueStart += sourceValue.length - sourceValue.trimStart().length;
      valueEnd = valueStart + sourceValue.trim().length;
    }
    return { field, value: stripConfiguredFieldPrefix(token.value, rule.fieldPrefixes?.[field]), start: valueStart, end: valueEnd };
  });
};

// 编辑器和实时识别共用这段判断，保证诊断结果与实际扫码一致。
export const inspectQRCodeRule = (content: string, rule: QRCodeRule) => {
  rule = migrateLegacyRuleFields(rule);
  const parts = splitContentByRule(content, rule);
  const errors: string[] = [];
  if (!content.trim()) errors.push('样本内容为空');
  if (!rule.separator) errors.push('分隔符未设置');
  if (/^(?:https?|s?ftp):\/\//i.test(content.trimStart())) {
    errors.push('网址不作为物料二维码解析');
  }
  if (rule.fieldOrder.length < 2) errors.push('至少需要配置2段字段');
  if (parts.length !== rule.fieldOrder.length) {
    errors.push(`需要${rule.fieldOrder.length}段，实际${parts.length}段`);
  }
  rule.fieldOrder.forEach((field, index) => {
    const prefix = rule.fieldPrefixes?.[field];
    if (prefix?.trim() && !doesConfiguredFieldPrefixMatch(parts[index] ?? '', prefix)) {
      errors.push(`第${index + 1}段前缀不匹配：${prefix}`);
    }
  });
  const conditions = evaluateRuleConditions(parts,
    rule.matchConditions === undefined ? [] : rule.matchConditions,
    rule.conditionMode === undefined ? 'all' : rule.conditionMode);
  errors.push(...conditions.errors);
  if (Array.isArray(rule.matchConditions) && rule.matchConditions.some(condition =>
    condition && condition.fieldIndex >= rule.fieldOrder.length)) {
    errors.push('识别条件位置超出规则字段范围');
  }
  return { parts, errors, specificity: conditions.specificity, matched: errors.length === 0,
    values: parts.map((part, index) => stripConfiguredFieldPrefix(part, rule.fieldPrefixes?.[rule.fieldOrder[index]])),
  };
};

type RuleDetectionCandidate = {
  rule: QRCodeRule;
  model: string;
  quantity: number | null;
  fieldCount: number;
  matchConditionCount: number;
  separatorLength: number;
  matchedPrefixCount: number;
  matchedTerminatorLength: number;
};

export interface QRCodeRuleDetectionAnalysis {
  /** 所有通过分隔符、段数、前缀及手动条件校验的规则。 */
  matchedRules: QRCodeRule[];
  /** 实际参与最终优先级选择的规则；带识别条件的候选优先于普通候选。 */
  consideredRules: QRCodeRule[];
  /** 同优先级冲突或型号、数量有歧义时为 null。 */
  selectedRule: QRCodeRule | null;
  conflictReason?: 'different-values' | 'tie';
  conflictingRules: QRCodeRule[];
}

const compareRuleDetectionCandidates = (
  a: RuleDetectionCandidate,
  b: RuleDetectionCandidate
): number => {
  if (a.matchedPrefixCount !== b.matchedPrefixCount) {
    return b.matchedPrefixCount - a.matchedPrefixCount;
  }

  if (a.matchConditionCount !== b.matchConditionCount) {
    return b.matchConditionCount - a.matchConditionCount;
  }

  if (a.matchedTerminatorLength !== b.matchedTerminatorLength) {
    return b.matchedTerminatorLength - a.matchedTerminatorLength;
  }

  if (a.separatorLength !== b.separatorLength) {
    return b.separatorLength - a.separatorLength;
  }

  if (a.fieldCount !== b.fieldCount) {
    return b.fieldCount - a.fieldCount;
  }

  return a.rule.name.localeCompare(b.rule.name, 'zh-CN') || a.rule.id.localeCompare(b.rule.id);
};

function buildRuleDetectionCandidate(content: string, rule: QRCodeRule,
  inspection: ReturnType<typeof inspectQRCodeRule>): RuleDetectionCandidate {
  const valueOf = (field: string) => inspection.values[rule.fieldOrder.indexOf(field)];
  return {
    rule,
    model: valueOf('model')?.trim().toUpperCase() ?? '',
    quantity: parseQuantity(valueOf('quantity')),
    fieldCount: rule.fieldOrder.length,
    matchConditionCount: inspection.specificity,
    separatorLength: Array.from(rule.separator).length,
    // A failed prefix would already have disqualified this candidate.
    matchedPrefixCount: rule.fieldOrder.filter(field => rule.fieldPrefixes?.[field]?.trim()).length,
    matchedTerminatorLength: stripRuleTerminator(content, rule.terminator).matched ? rule.terminator!.length : 0,
  };
}

const sameEvidence = (a: RuleDetectionCandidate, b: RuleDetectionCandidate) =>
  a.matchedPrefixCount === b.matchedPrefixCount &&
  a.matchConditionCount === b.matchConditionCount &&
  a.matchedTerminatorLength === b.matchedTerminatorLength;

function contradictoryValues(a: RuleDetectionCandidate, b: RuleDetectionCandidate): boolean {
  return Boolean(a.model && b.model && a.model !== b.model) ||
    (a.quantity !== null && b.quantity !== null && a.quantity !== b.quantity);
}

/** Explicit prefixes, conditions and endings retain their priority. Separator
 * length or field count alone cannot resolve competing model/quantity values. */
export function analyzeQRCodeRuleDetection(
  content: string,
  activeRules: readonly QRCodeRule[]
): QRCodeRuleDetectionAnalysis {
  const candidates: RuleDetectionCandidate[] = [];
  for (const original of activeRules) {
    const rule = migrateLegacyRuleFields(original);
    const inspection = inspectQRCodeRule(content, rule);
    if (!inspection.matched) continue;
    candidates.push(buildRuleDetectionCandidate(content, rule, inspection));
  }

  // A malformed extraction must not outrank a usable material label on
  // segment count. Keep the original conflict stop for equal-priority rules:
  // invalid data must never turn an existing tie into a silent acceptance.
  const complete = candidates.filter(item => item.model && item.quantity !== null);
  const usable = !complete.length || candidates.length < 2 ? candidates : candidates.filter(item => {
    const explicit = item.matchConditionCount || item.matchedPrefixCount || item.matchedTerminatorLength;
    // A generic mapping of the same format must not turn a bad supplier quantity
    // into a valid-looking lot number. Keep the existing business error in this case.
    if (explicit && complete.some(other => other.rule.separator === item.rule.separator)) return true;
    return (!item.rule.fieldOrder.includes('model') || item.model) &&
      (!item.rule.fieldOrder.includes('quantity') || item.quantity !== null);
  });
  const conditioned = usable.filter(item => item.matchConditionCount > 0);
  const considered = conditioned.length ? conditioned : usable;
  const sorted = [...considered].sort(compareRuleDetectionCandidates);
  const best = sorted[0];
  const peers = best ? sorted.filter(item => sameEvidence(item, best)) : [];
  const different = peers.some(item => contradictoryValues(item, best));
  const tied = best ? candidates.filter(item => sameEvidence(item, best) &&
    item.separatorLength === best.separatorLength && item.fieldCount === best.fieldCount) : [];
  const conflicts = different ? peers : tied.length > 1 ? tied.sort(compareRuleDetectionCandidates) : [];
  const consideredSet = new Set([...considered, ...conflicts]);
  return {
    matchedRules: candidates.map(item => item.rule),
    consideredRules: candidates.filter(item => consideredSet.has(item)).map(item => item.rule),
    selectedRule: conflicts.length ? null : best?.rule ?? null,
    conflictingRules: conflicts.map(item => item.rule),
    ...(conflicts.length ? { conflictReason: different ? 'different-values' as const : 'tie' as const } : {}),
  };
}

const stripConfiguredFieldPrefix = (value: string, prefix?: string): string => {
  const consumedLength = getConfiguredFieldPrefixMatchLength(value, prefix);
  if (consumedLength === null) {
    return value;
  }

  return value.slice(consumedLength).trim();
};

// 使用规则解析二维码内容
export const parseWithRule = (
  content: string,
  rule: QRCodeRule
): {
  standardFields: Record<string, string>;
  customFields: Record<string, string>;
} => {
  rule = migrateLegacyRuleFields(rule);
  const parts = splitContentByRule(content, rule);

  // 提取标准字段和自定义字段
  const standardFields: Record<string, string> = {};
  const customFields: Record<string, string> = {};

  rule.fieldOrder.forEach((fieldName, index) => {
    if (isIgnoredRuleField(fieldName)) return;
    if (index < parts.length) {
      const parsedValue = stripConfiguredFieldPrefix(parts[index], rule.fieldPrefixes?.[fieldName]);
      standardFields[fieldName] = parsedValue;
    }
  });

  return { standardFields, customFields };
};
