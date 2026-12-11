import { bindingMatchesVersion, getBindingVersions } from './bindingVersions';

export type InventoryBindingIdentity = {
  scan_model?: string | null;
  version?: string | null;
  versions?: readonly string[];
  inventory_code?: string | null;
};

export const normalizeInboundModel = (value?: string | null): string =>
  (value || '').trim();

export const normalizeInboundVersion = (value?: string | null): string =>
  (value || '').trim();

export const buildInboundModelKey = (model?: string | null): string =>
  normalizeInboundModel(model).toUpperCase();

export const buildInboundModelVersionKey = (
  model?: string | null,
  version?: string | null
): string =>
  `${buildInboundModelKey(model)}\u0001${normalizeInboundVersion(version).toUpperCase()}`;

export const resolveInventoryBindingFromSnapshot = (
  bindings: readonly InventoryBindingIdentity[],
  model?: string | null,
  version?: string | null
): { inventoryCode: string; isAmbiguous: boolean } => {
  const modelKey = buildInboundModelKey(model);
  if (!modelKey) {
    return { inventoryCode: '', isAmbiguous: false };
  }

  const exactCodes = new Map<string, string>();
  const defaultCodes = new Map<string, string>();
  for (const binding of bindings) {
    if (normalizeInboundModel(binding.scan_model).toUpperCase() !== modelKey) {
      continue;
    }

    const inventoryCode = (binding.inventory_code || '').trim();
    if (!inventoryCode) {
      continue;
    }

    const codes = bindingMatchesVersion(binding, version) ? exactCodes
      : getBindingVersions(binding).length === 0 ? defaultCodes : null;
    // Match SQLite's ASCII case folding and keep the first code's original spelling.
    const codeKey = inventoryCode.replace(/[a-z]/g, letter => letter.toUpperCase());
    if (codes && !codes.has(codeKey)) {
      codes.set(codeKey, inventoryCode);
    }
  }

  const codes = exactCodes.size ? exactCodes : defaultCodes;
  return {
    inventoryCode: codes.size === 1 ? codes.values().next().value ?? '' : '',
    isAmbiguous: codes.size > 1,
  };
};

// An old inbound row with no stored code stays readable even if the bindings conflict.
export const resolveInboundInventoryCodeFromBindings = (
  bindings: readonly InventoryBindingIdentity[],
  model?: string | null,
  version?: string | null
): string => resolveInventoryBindingFromSnapshot(bindings, model, version).inventoryCode;

export const deduplicateInboundRowsById = <T extends { id?: string | null }>(
  records: readonly T[]
): T[] => {
  const seenIds = new Set<string>();

  return records.filter((record) => {
    const id = (record.id || '').trim();
    if (!id) {
      return true;
    }
    if (seenIds.has(id)) {
      return false;
    }
    seenIds.add(id);
    return true;
  });
};
