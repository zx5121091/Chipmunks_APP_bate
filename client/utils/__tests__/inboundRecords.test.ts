import {
  buildInboundModelKey,
  buildInboundModelVersionKey,
  deduplicateInboundRowsById,
  normalizeInboundModel,
  normalizeInboundVersion,
  resolveInboundInventoryCodeFromBindings,
  resolveInventoryBindingFromSnapshot,
} from '../inboundRecords';

describe('inboundRecords', () => {
  it('groups model and version without being affected by spaces or letter case', () => {
    expect(buildInboundModelVersionKey(' APM32E030C8T6 ', ' b1 ')).toBe(
      buildInboundModelVersionKey('apm32e030c8t6', 'B1')
    );
    expect(normalizeInboundModel(' MODEL-A ')).toBe('MODEL-A');
    expect(normalizeInboundVersion(' V2 ')).toBe('V2');
  });

  it('keeps two versions under one model group', () => {
    expect(buildInboundModelKey(' MODEL-A ')).toBe(buildInboundModelKey('model-a'));
    expect(buildInboundModelVersionKey('MODEL-A', 'V1')).not.toBe(
      buildInboundModelVersionKey('MODEL-A', 'V2')
    );
  });

  it('prefers an exact version binding and falls back to the unversioned binding', () => {
    const bindings = [
      { scan_model: 'MODEL-A', version: '', inventory_code: 'ic.default' },
      { scan_model: 'model-a', version: 'V2', inventory_code: 'ic.v2' },
    ];

    expect(resolveInboundInventoryCodeFromBindings(bindings, ' MODEL-A ', 'v2')).toBe('ic.v2');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'model-a', 'V3')).toBe('ic.default');
  });

  it('resolves every configured version to the same code without merging actual record versions', () => {
    const bindings = [
      { scan_model: 'MODEL-A', version: 'V1', versions: ['V1', ' V2 '], inventory_code: 'ic.shared' },
    ];
    const before = JSON.stringify(bindings);

    expect(resolveInboundInventoryCodeFromBindings(bindings, 'model-a', ' v1 ')).toBe('ic.shared');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'v2')).toBe('ic.shared');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'V10')).toBe('');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', '')).toBe('');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'OTHER-MODEL', 'V2')).toBe('');
    expect(buildInboundModelVersionKey('MODEL-A', 'V1')).not.toBe(
      buildInboundModelVersionKey('MODEL-A', 'V2')
    );
    expect(JSON.stringify(bindings)).toBe(before);
  });

  it('uses a generic binding only after all configured versions have been checked', () => {
    const bindings = [
      { scan_model: 'MODEL-A', versions: [], inventory_code: 'ic.default' },
      { scan_model: 'MODEL-A', version: 'V1', versions: ['V1', '', ' V2 '], inventory_code: 'ic.shared' },
    ];

    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'V2')).toBe('ic.shared');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'V10')).toBe('ic.default');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', '')).toBe('ic.default');
  });

  it('leaves old inbound rows without a stored code readable when exact aliases conflict', () => {
    const bindings = [
      { scan_model: ' MODEL-A ', versions: ['V1', 'V2'], inventory_code: 'ic.one' },
      { scan_model: 'model-a', version: ' v2 ', inventory_code: 'ic.two' },
      { scan_model: 'MODEL-A', version: '', inventory_code: 'ic.default' },
    ];

    expect(resolveInventoryBindingFromSnapshot(bindings, 'MODEL-A', ' V2 '))
      .toEqual({ inventoryCode: '', isAmbiguous: true });
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'V2')).toBe('');
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A', 'V3')).toBe('ic.default');
  });

  it('preserves the code spelling of an unambiguous exact match despite conflicting generic bindings', () => {
    const bindings = [
      { scan_model: 'MODEL-A', version: '', inventory_code: 'ic.one' },
      { scan_model: 'model-a', versions: [], inventory_code: 'ic.two' },
      { scan_model: 'MODEL-A', version: 'V1', inventory_code: ' ic.shared ' },
      { scan_model: 'MODEL-A', version: 'v1', inventory_code: 'IC.SHARED' },
    ];

    expect(resolveInventoryBindingFromSnapshot(bindings, 'MODEL-A', 'V1'))
      .toEqual({ inventoryCode: 'ic.shared', isAmbiguous: false });
    expect(resolveInventoryBindingFromSnapshot(bindings, 'MODEL-A', 'V2'))
      .toEqual({ inventoryCode: '', isAmbiguous: true });
    expect(resolveInboundInventoryCodeFromBindings(bindings, 'MODEL-A')).toBe('');
  });

  it('removes duplicate query rows with the same database id only', () => {
    const records = [
      { id: 'row-1', quantity: 100 },
      { id: 'row-1', quantity: 100 },
      { id: 'row-2', quantity: 100 },
      { id: '', quantity: 100 },
      { id: '', quantity: 100 },
    ];

    expect(deduplicateInboundRowsById(records)).toHaveLength(4);
  });
});
