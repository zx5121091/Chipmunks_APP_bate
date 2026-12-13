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

/**
 * 从已拆分的单段样本中提取候选前缀。
 * 不依赖供应商或字段名称预设：优先使用 :、：、= 等明确的“标签和值”边界，
 * 不把型号中常见的 /、-、.、_ 当成前缀边界。编辑阶段仅作预填建议，仍可手动修改。
 */
export const suggestRuleFieldPrefix = (value: string, mainSeparator: string): string => {
  const text = String(value ?? '').trim();
  const characters = Array.from(text);
  const separatorCharacters = new Set(Array.from(mainSeparator || ''));
  const preferredMarkers = new Set([':', '：', '=', '#']);
  const ambiguousMarkers = new Set(['/', '-', '.', '_']);
  let preferredCandidate = '';
  let fallbackCandidate = '';

  for (let index = 1; index < characters.length - 1; index += 1) {
    const marker = characters[index];
    if (/^[\p{L}\p{N}\s]$/u.test(marker) || separatorCharacters.has(marker)) continue;

    const before = characters.slice(0, index).join('').trim();
    const after = characters.slice(index + 1).join('').trim();
    const looksLikeFieldLabel = before.length > 0
      && before.length <= 32
      && /\p{L}/u.test(before)
      && !/\p{N}/u.test(before);
    if (!looksLikeFieldLabel || !after) continue;

    const candidate = characters.slice(0, index + 1).join('').trim();
    // 冒号类边界可正确处理 P/N:、PART NO.:、D/C: 等前缀中的内部符号。
    if (preferredMarkers.has(marker)) preferredCandidate = candidate;
    // 没有明确边界时，只对相对少见的符号做保守建议；型号内 /、-、.、_ 一律不猜。
    else if (!ambiguousMarkers.has(marker)) fallbackCandidate = candidate;
  }

  return preferredCandidate || fallbackCandidate;
};

export const visualizeScanCharacters = (value: string): string => Array.from(value).map(char => {
  const labels: Record<string, string> = {
    ' ': '【空格】', '\r': '【CR】', '\n': '【LF】\n', '\t': '【TAB】',
    '\x1D': '【GS】', '\x1E': '【RS】', '\x04': '【EOT】', '\u00a0': '【不换行空格】',
  };
  if (labels[char]) return labels[char];
  const code = char.codePointAt(0)!;
  return code < 32 || code === 127 || code === 0x200b || code === 0xfeff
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

export const joinRuleDateParts = (parts: string[], separator: string): string[] => {
  if ((separator !== '/' && separator !== '-') || parts.length < 3) return parts;

  const joined: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const year = parts[index].trim().match(/(?:^|[\s:：=#])(\d{4})$/)?.[1];
    const month = parts[index + 1]?.trim().match(/^\d{1,2}$/)?.[0];
    const day = parts[index + 2]?.trim().match(/^(\d{1,2})(?=$|\s)/)?.[1];
    if (year && month && day && Number(year) >= 1900 && Number(year) <= 2200) {
      const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
      if (date.getUTCFullYear() === Number(year) && date.getUTCMonth() + 1 === Number(month) && date.getUTCDate() === Number(day)) {
        joined.push(parts.slice(index, index + 3).map(part => part.trim()).join(separator));
        index += 2;
        continue;
      }
    }
    joined.push(parts[index]);
  }
  return joined.length === parts.length ? parts : joined;
};

export const suggestRuleSeparators = (content: string, configured: readonly string[] = []): RuleSeparatorSuggestion[] => {
  if (!content.trim() || /^(?:https?|s?ftp):\/\//i.test(content.trimStart())) return [];
  const text = content.trim();
  const brackets = ['{}', '()', '[]', '<>'];
  const separators = [...brackets, '\r\n', '\n', '\r', '\t', '\x1D', '\x1E', '||', '|', ';', '&', '#', '*', '/', ',', ':', '%', '-', ' ', ...configured];
  // 候选项只表示可能的格式，型号或规格里的标点也可能被拆开。
  return [...new Set(separators)].flatMap((value, priority) => {
    if (!value) return [];
    if ((value === '\n' || value === '\r') && text.includes('\r\n') && !text.replace(/\r\n/g, '').includes(value)) return [];
    if (value === '|' && text.includes('||') && !text.replace(/\|\|/g, '').includes('|')) return [];
    let parts: string[];
    if (brackets.includes(value)) {
      if (!text.startsWith(value[0]) || !text.endsWith(value[1]) || !text.includes(value[1] + value[0])) return [];
      parts = text.slice(1, -1).split(value[1] + value[0]);
    } else {
      const rawParts = text.split(value);
      parts = joinRuleDateParts(rawParts, value);
      // 横线常用于型号和批次。没有识别到横线日期时，只显示已配置的横线分隔符。
      if (value === '-' && parts === rawParts && !configured.includes(value)) return [];
    }
    while (parts.length > 1 && !parts[parts.length - 1].trim()) parts.pop();
    if (parts.length < 2 || parts.length > 128) return [];
    return [{ value, label: displayRuleSeparator(value), fieldCount: parts.length, priority }];
  }).sort((a, b) => a.priority - b.priority).slice(0, 8)
    .map(({ value, label, fieldCount }) => ({ value, label, fieldCount }));
};
