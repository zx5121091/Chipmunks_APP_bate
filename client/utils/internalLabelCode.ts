import type { ErpAccountKey } from '@/utils/erpAccounts';

const PREFIX = 'HLS';
export const INTERNAL_LABEL_SEPARATOR = '~#~';
export const INTERNAL_LABEL_RULE_ID = 'internal-hls-v1';
export const INTERNAL_LABEL_RULE_NAME = '内部包装标签';

export interface InternalLabelCode {
  inventoryCode: string;
  quantity: number;
  packageId: string;
  revision: number;
}

export interface InternalLabelStock {
  accountKey: ErpAccountKey;
  inventoryCode: string;
  inventoryName: string;
  specification: string;
  warehouseName: string;
  warehouseCode: string;
  quantity: number;
}

export interface InternalLabelPackage extends InternalLabelStock, InternalLabelCode {
  parentPackageId?: string;
}

export function isInternalLabelInput(content: string): boolean {
  const input = content.trim();
  return input === PREFIX || input.startsWith(`${PREFIX}~`);
}

export function isInternalInventoryCode(value: string): boolean {
  return value === value.trim() && value.length > 0 && value.length <= 120 &&
    Array.from(value).every(character => character >= ' ' && character <= '~') &&
    !value.includes('"') && !value.includes(INTERNAL_LABEL_SEPARATOR);
}

export function parseInternalLabel(content: string): InternalLabelCode {
  const parts = content.trim().split(INTERNAL_LABEL_SEPARATOR);
  if (parts.length !== 5 || parts[0] !== PREFIX) {
    throw new Error('内部标签格式不完整，请重新扫描 HLS 二维码');
  }
  const [, inventoryCode, quantityText, packageId, revisionText] = parts;
  const quantity = Number(quantityText);
  const revision = Number(revisionText);
  if (!isInternalInventoryCode(inventoryCode)) throw new Error('内部标签的存货编码无效');
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || String(quantity) !== quantityText) {
    throw new Error('内部标签的数量必须是大于 0 的整数');
  }
  if (!/^[A-Z0-9]{12,32}$/.test(packageId) || !Number.isSafeInteger(revision) ||
      revision <= 0 || String(revision) !== revisionText) {
    throw new Error('内部标签的包号或版本无效');
  }
  return { inventoryCode, quantity, packageId, revision };
}

export function buildInternalLabel(code: InternalLabelCode): string {
  const result = [PREFIX, code.inventoryCode, code.quantity, code.packageId, code.revision].join(INTERNAL_LABEL_SEPARATOR);
  parseInternalLabel(result);
  return result;
}

/** Older outbound scans persisted the uppercase ERP lookup key instead of the label's original code. */
export function resolveInternalSplitInventoryCode(label: InternalLabelCode, storedCode?: string | null): string {
  if (storedCode !== label.inventoryCode && storedCode !== label.inventoryCode.toUpperCase()) {
    throw new Error('拆包记录的存货编码与内部标签登记不一致，请核对原包装');
  }
  return label.inventoryCode;
}

export const internalLabelPackageKey = (packageId: string): string => `${PREFIX}:${packageId}`;
/** Visual aid only. Matches the internal print template, never the identity used in storage. */
export const shortPackageNumber = (packageId: string) => '#' + packageId.slice(-6);
export const isInternalLabelPackageKey = (key?: string | null): boolean => key?.startsWith(`${PREFIX}:`) === true;

export const normalizeInternalLabelSpecification = (value: string): string =>
  value.normalize('NFKC').replace(/\s+/g, '').toUpperCase();

export class InternalLabelAccountMismatchError extends Error {
  constructor(message = '此内部标签不在当前账套，请切换账套后重扫') {
    super(message);
    this.name = 'InternalLabelAccountMismatchError';
  }
}

export function assertInternalLabelStockMatches(
  label: InternalLabelPackage,
  rows: readonly { inventoryCode: string; specification: string }[],
) {
  const code = label.inventoryCode.toUpperCase();
  const specification = normalizeInternalLabelSpecification(label.specification);
  const matching = rows.filter(row => row.inventoryCode.trim().toUpperCase() === code);
  const specifications = matching.map(row => normalizeInternalLabelSpecification(row.specification));
  if (!matching.length || (specification && specifications.some(value => value && value !== specification))) {
    throw new InternalLabelAccountMismatchError();
  }
  if (!specification || specifications.includes('')) {
    throw new Error('物料规格缺失，无法跨账套核对，请切换到建标账套');
  }
}
