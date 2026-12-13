/** Shared by the sample picker, configured rule parser and scanner preflight. */
export const QR_BRACKET_PAIRS: readonly string[] = [
  '{}', '()', '[]', '<>', '【】', '（）', '《》', '«»', '「」', '『』', '［］', '｛｝', '〈〉',
];

export function getBracketPairFromSeparator(separator: string) {
  const [left, right, ...rest] = Array.from(separator);
  return left && right && left !== right && !rest.length ? { left, right } : null;
}

export function matchesBracketPair(content: string, left: string, right: string): boolean {
  const text = content.trim();
  return text.startsWith(left) && text.endsWith(right) && text.includes(right + left);
}

// Only a complete calendar date can consume two extra separators. No searching
// through an arbitrary run of numbers or across a neighbouring quantity.
export function isRuleDate(yearPart: string, monthPart: string, dayPart: string, separator: string): boolean {
  if (separator !== '/' && separator !== '-' && separator !== '.') return false;
  const year = yearPart.trim().match(/(?:^|[\s:：=#])(\d{4})$/)?.[1];
  const month = monthPart.trim().match(/^\d{1,2}$/)?.[0];
  const day = dayPart.trim().match(/^(\d{1,2})(?=$|\s|T\d{2}:\d{2})/)?.[1];
  if (!year || !month || !day || Number(year) < 1900 || Number(year) > 2200) return false;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() + 1 === Number(month) && date.getUTCDate() === Number(day);
}

export function joinRuleDateParts(parts: string[], separator: string): string[] {
  if (parts.length < 3 || !['/', '-', '.'].includes(separator)) return parts;
  const joined: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i + 2 < parts.length && isRuleDate(parts[i], parts[i + 1], parts[i + 2], separator)) {
      joined.push(parts.slice(i, i + 3).map(part => part.trim()).join(separator));
      i += 2;
    } else joined.push(parts[i]);
  }
  return joined.length === parts.length ? parts : joined;
}

// A labelled segment is unambiguous before the user has assigned its field.
// Never infer a prefix from an arbitrary slash in a part number.
export const isSplitLabelPrefix = (first: string, second: string, separator: string) =>
  separator === '/' && /^(?:P\/N|D\/C|S\/N)\s*[:：=]/i.test(first.trim() + '/' + second.trim());

export function joinSamplePrefixParts(parts: string[], separator: string): string[] {
  if (separator !== '/') return parts;
  const joined: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i + 1 < parts.length && isSplitLabelPrefix(parts[i], parts[i + 1], separator)) {
      joined.push(parts[i] + separator + parts[++i]);
    } else joined.push(parts[i]);
  }
  return joined.length === parts.length ? parts : joined;
}
