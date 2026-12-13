import {
  getBracketPairFromSeparator, isRuleDate, joinRuleDateParts, joinSamplePrefixParts, matchesBracketPair, QR_BRACKET_PAIRS,
} from './qrSeparators';
import { parseQuantity } from './quantity';

export { joinRuleDateParts };

export const CONDITION_OPERATORS = {
  contains: '包含',
  equals: '等于',
  startsWith: '开头是',
  endsWith: '结尾是',
} as const;

export type ConditionOperator = keyof typeof CONDITION_OPERATORS;

export type RuleConditionMode = 'all' | 'any' | 'mixed';
export type RuleConditionGroup = 'all' | 'any';

export const isRuleConditionMode = (value: unknown): value is RuleConditionMode =>
  value === 'all' || value === 'any' || value === 'mixed';

export const isRuleConditionGroup = (value: unknown): value is RuleConditionGroup =>
  value === 'all' || value === 'any';

export interface RuleConditionInput {
  fieldIndex: number;
  keyword: string;
  operator?: ConditionOperator;
  group?: RuleConditionGroup;
}

/** Missing mode/group intentionally retain the historical all-conditions behavior. */
export const evaluateRuleConditions = (
  parts: readonly string[],
  conditions: readonly RuleConditionInput[],
  mode: RuleConditionMode = 'all',
): { matched: boolean; errors: string[]; specificity: number } => {
  const configurationErrors: string[] = [];
  if (!isRuleConditionMode(mode)) configurationErrors.push('识别条件逻辑无效');
  if (!Array.isArray(conditions)) {
    return { matched: false, errors: [...configurationErrors, '识别条件配置无效'], specificity: 0 };
  }
  conditions.forEach((condition, index) => {
    if (!condition || !Number.isInteger(condition.fieldIndex) || condition.fieldIndex < 0 ||
        typeof condition.keyword !== 'string' || !condition.keyword.trim() ||
        (condition.operator !== undefined && !isConditionOperator(condition.operator)) ||
        (condition.group !== undefined && !isRuleConditionGroup(condition.group))) {
      configurationErrors.push(`第${index + 1}个识别条件配置无效`);
    }
  });
  if (configurationErrors.length) return { matched: false, errors: configurationErrors, specificity: 0 };

  const mandatory = mode === 'any' ? []
    : mode === 'mixed' ? conditions.filter(condition => condition.group !== 'any') : conditions;
  const alternatives = mode === 'any' ? conditions
    : mode === 'mixed' ? conditions.filter(condition => condition.group === 'any') : [];
  const matches = (condition: RuleConditionInput) => parts[condition.fieldIndex] !== undefined &&
    matchesRuleCondition(parts[condition.fieldIndex], condition);
  const description = (condition: RuleConditionInput) =>
    `第${condition.fieldIndex + 1}段不满足“${CONDITION_OPERATORS[condition.operator ?? 'contains']} ${condition.keyword}”`;
  const errors = mandatory.filter(condition => !matches(condition)).map(description);
  if (alternatives.length && !alternatives.some(matches)) {
    errors.push(`任选条件至少需要满足一项：${alternatives.map(description).join('；')}`);
  }
  return {
    matched: errors.length === 0,
    errors,
    // Adding OR branches broadens a rule; it never adds specificity or ranking points.
    specificity: mandatory.length + (alternatives.length ? 1 : 0),
  };
};

export const isConditionOperator = (value: unknown): value is ConditionOperator =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(CONDITION_OPERATORS, value);

export const matchesRuleCondition = (
  value: string,
  condition: { keyword: string; operator?: ConditionOperator },
): boolean => {
  const text = value.trim().toLowerCase();
  const keyword = condition.keyword.trim().toLowerCase();
  if (!keyword) return false;
  switch (condition.operator ?? 'contains') {
    case 'contains': return text.includes(keyword);
    case 'equals': return text === keyword;
    case 'startsWith': return text.startsWith(keyword);
    case 'endsWith': return text.endsWith(keyword);
    default: return false;
  }
};

export const isIgnoredRuleField = (field: string): boolean => /^ignore:\d+$/.test(field);

export const nextIgnoredRuleField = (fields: readonly string[]): string => {
  let id = 1;
  while (fields.includes(`ignore:${id}`)) id++;
  return `ignore:${id}`;
};

// 只给明确的标签和值边界预填前缀。P/N:、PART NO.: 等标签内部可以有标点。
export const suggestRuleFieldPrefix = (value: string, mainSeparator: string): string => {
  const match = value.trim().match(/^\p{L}[\p{L}\s./_-]{0,31}([:：=#]|<>)(?=\s*\S)/u);
  if (!match || Array.from(match[1]).some(marker => mainSeparator.includes(marker))) return '';
  return match[0];
};

// 加号、括号等也可能属于型号或封装，保持完整原值，只供编辑器提示。
export const suggestOptionalRuleFieldPrefix = (value: string, mainSeparator: string): string => {
  if (suggestRuleFieldPrefix(value, mainSeparator)) return '';
  const text = String(value ?? '').trim();
  const characters = Array.from(text);
  const separatorCharacters = new Set(Array.from(mainSeparator || ''));
  let fallbackCandidate = '';

  for (let index = 1; index < characters.length - 1 && index <= 32; index += 1) {
    const marker = characters[index];
    if (/^[\p{L}\p{N}\s/._-]$/u.test(marker) || separatorCharacters.has(marker)) continue;

    const before = characters.slice(0, index).join('');
    if (/\p{L}/u.test(before) && !/\p{N}/u.test(before)) fallbackCandidate = before + marker;
  }

  return fallbackCandidate;
};

export const visualizeScanCharacters = (value: string): string => Array.from(value).map(char => {
  const labels: Record<string, string> = {
    ' ': '【空格】', '\r': '【CR】', '\n': '【LF】\n', '\t': '【TAB】',
    '\x1D': '【GS】', '\x1E': '【RS】', '\x04': '【EOT】', '\u00a0': '【不换行空格】', '\u3000': '【全角空格】',
  };
  if (labels[char]) return labels[char];
  const code = char.codePointAt(0)!;
  return code < 32 || code === 127 || code === 0x200b || code === 0xfeff || /\p{Zs}/u.test(char)
    ? `【U+${code.toString(16).toUpperCase().padStart(4, '0')}】` : char;
}).join('');

// 编辑器按原值选中和保存分隔符。显示名只用于界面和规则说明，不反向解析。
const separatorLabels = new Map<string, string>([
  ['/', '/'], ['|', '|'], [',', ','], ['*', '*'], ['#', '#'], [' ', '空格'], [';', ';'], [':', ':'],
  ['\r', '回车'], ['\n', '换行'], ['\r\n', '回车换行'], ['\t', '制表符'],
  ['\x1D', 'GS'], ['\x1E', 'RS'],
  ['{}', '{…}'], ['()', '(…)'], ['[]', '[…]'], ['<>', '<…>'],
]);

export const RULE_SEPARATOR_PRESETS: readonly string[] = Array.from(separatorLabels.keys());

export const displayRuleSeparator = (separator: string): string =>
  separatorLabels.get(separator) ?? visualizeScanCharacters(separator).replace(/\n/g, '');

export interface RuleSeparatorSuggestion { value: string; label: string; fieldCount: number }

const commonSeparators = [
  '\r\n', '\n', '\r', '\t', '\x1D', '\x1E', '\x1F', '\u200b', '\u00a0', '\u3000',
  '||', '|', ';', '&', '#', '*', '/', ',', ':', '%', ' ', '-', '_', '+', '=',
];
const modelSymbols = new Set(['-', '_', '+', '=']);
const skipInference = new Set([...commonSeparators, '.', '"', "'"]);

// 每个连续符号串只算一个边界，同时保留单符号候选，以便处理真实空段。
const inferSampleSeparators = (text: string, configured: readonly string[]) => {
  const counts = new Map<string, number>();
  const count = (separator: string) => counts.set(separator, (counts.get(separator) ?? 0) + 1);
  for (const run of text.match(/[\p{P}\p{S}]+/gu) ?? []) {
    for (const char of new Set(run)) {
      if (!skipInference.has(char)) count(char);
    }
    // 只推荐编辑器支持的长度，避免把成对包裹格式的接缝（例如 }{）当成分隔符。
    if (run.length >= 2 && run.length <= 3 && !QR_BRACKET_PAIRS.some(pair =>
      Array.from(pair).some(char => run.includes(char)))) count(run);
  }
  for (const padded of text.match(/ [\p{P}\p{S}] /gu) ?? []) count(padded);

  const candidates = new Set<string>();
  for (const [value, occurrences] of counts) {
    const pair = QR_BRACKET_PAIRS.find(item => item.includes(value));
    if (pair) {
      if (text.includes(pair[0] === value ? pair[1] : pair[0])) continue;
    } else if (occurrences < 2) continue;
    if (configured.some(item => item && item !== value && item.includes(value) && text.includes(item))) continue;
    candidates.add(value);
  }
  return candidates;
};

// 只用于排序。多个字段以 PN:、QTY: 等开头时，优先保留这些标签，不能直接按段数排序。
const separatorScore = (fields: string[], value: string, text: string, joinedDate: boolean) => {
  const populated = fields.filter(field => /[\p{L}\p{N}]/u.test(field));
  const labels = populated.filter(field => suggestRuleFieldPrefix(field, value)).length;
  const hasQuantity = populated.some(field => parseQuantity(field) !== null);
  const hasDate = joinedDate || populated.some(field => {
    const delimiter = field.match(/^\d{4}([./-])/)?.[1];
    if (!delimiter) return false;
    const [year, month, day] = field.split(delimiter);
    return !!day && isRuleDate(year, month, day, delimiter);
  });
  // 反复出现的「空格 + 符号 + 空格」能完整保留 M/AB 中的斜杠。
  const padded = value.length === 3 && value.startsWith(' ') && value.endsWith(' ');
  return populated.length + (labels >= 2 ? labels : 0) + Number(hasQuantity) + Number(hasDate) + (padded ? 2 : 0)
    + Number(text.endsWith(value)) - Number(populated.length < fields.length);
};

export const suggestRuleSeparators = (content: string, configured: readonly string[] = []): RuleSeparatorSuggestion[] => {
  if (!content.trim() || /^(?:https?|s?ftp):\/\//i.test(content.trimStart())) return [];
  const text = content.trim();
  const inferred = inferSampleSeparators(text, configured);
  const separators = [...QR_BRACKET_PAIRS, ...commonSeparators, ...configured, ...inferred];
  const suggestions = [...new Set(separators)].flatMap(value => {
    if (!value) return [];
    if ((value === '\n' || value === '\r') && text.includes('\r\n') && !text.replace(/\r\n/g, '').includes(value)) return [];
    if (value === '|' && text.includes('||') && !text.replace(/\|\|/g, '').includes('|')) return [];

    const pair = getBracketPairFromSeparator(value);
    const wrapped = !!pair && matchesBracketPair(text, pair.left, pair.right);
    let parts: string[];
    let joinedDate = false;
    if (wrapped) {
      parts = text.slice(pair.left.length, -pair.right.length).split(pair.right + pair.left);
    } else {
      if (!text.includes(value) || (QR_BRACKET_PAIRS.includes(value) && !configured.includes(value))) return [];
      const rawParts = joinSamplePrefixParts(text.split(value), value);
      parts = joinRuleDateParts(rawParts, value);
      joinedDate = parts !== rawParts;
    }
    while (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop();
    if (parts.length < 2 || parts.length > 128) return [];
    const fields = parts.map(part => part.trim());
    if (inferred.has(value) && fields.filter(Boolean).length < 2 && !configured.includes(value)) return [];

    // 横线、下划线等常见于单个型号。只有尾段看起来像数量时才额外给出次选。
    const weak = modelSymbols.has(value) && !joinedDate;
    if (weak && !configured.includes(value)) {
      const last = fields[fields.length - 1];
      if (fields.filter(Boolean).length < 3 || last.length < 2 || parseQuantity(last) === null) return [];
    }
    const score = weak ? 1 : separatorScore(fields, value, text, joinedDate);
    return [{ value, label: displayRuleSeparator(value), fieldCount: fields.length, wrapped, score }];
  });

  suggestions.sort((a, b) => Number(b.wrapped) - Number(a.wrapped) || b.score - a.score);
  return suggestions.slice(0, 8).map(({ value, label, fieldCount }) => ({ value, label, fieldCount }));
};
