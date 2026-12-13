jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import { InventoryBindingConflictError, type QRCodeRule } from '../database';
import {
  buildRuleConflictDiagnostic,
  formatRuleConflictDiagnostic,
} from '../ruleConflictDiagnosis';

const baseRule: QRCodeRule = {
  id: 'rule-a',
  name: '规则 A',
  description: '',
  separator: '/',
  fieldOrder: ['model', 'batch', 'quantity'],
  isActive: true,
  created_at: '',
  updated_at: '',
};

describe('rule conflict diagnosis', () => {
  it('shows both quantities when a calendar day is also interpreted as the quantity', async () => {
    const alternate = { ...baseRule, id: 'long', name: '五段', fieldOrder: ['model', 'batch', 'package', 'quantity', 'traceNo'] };
    const date = { ...baseRule, fieldOrder: ['model', 'productionDate', 'quantity'] };
    const diagnostic = await buildRuleConflictDiagnostic('ABC/2026/07/11/3000', [date, alternate],
      { lookupInventoryCode: async () => null });
    const text = formatRuleConflictDiagnostic(diagnostic!);
    expect(text).toContain('数量：11');
    expect(text).toContain('数量：3000');
    expect(text).toContain('本次未录入');
  });

  it('only diagnoses candidates that are truly tied by normal rule priority', async () => {
    const ruleB: QRCodeRule = {
      ...baseRule,
      id: 'rule-b',
      name: '规则 B',
      fieldOrder: ['batch', 'model', 'quantity'],
    };
    const diagnostic = await buildRuleConflictDiagnostic('MODEL-A/LOT-B/100', [baseRule, ruleB], {
      lookupInventoryCode: async (model) => model === 'MODEL-A' ? 'IC.000001' : null,
      isInventoryCodeInCurrentDocument: (inventoryCode) => inventoryCode === 'IC.000001',
    });

    expect(diagnostic).toEqual({
      candidates: [
        {
          ruleId: 'rule-a',
          ruleName: '规则 A',
          model: 'MODEL-A',
          version: '',
          inventoryCode: 'IC.000001',
          isInCurrentDocument: true,
        },
        {
          ruleId: 'rule-b',
          ruleName: '规则 B',
          model: 'LOT-B',
          version: '',
          inventoryCode: null,
          isInCurrentDocument: null,
        },
      ],
      hiddenCandidateCount: 0,
    });
  });

  it('does not present a diagnostic when normal priority already selected one rule', async () => {
    const specific: QRCodeRule = {
      ...baseRule,
      id: 'specific',
      name: '带前缀规则',
      fieldPrefixes: { model: 'PN:' },
    };

    await expect(buildRuleConflictDiagnostic('PN:MODEL-A/LOT-B/100', [baseRule, specific]))
      .resolves.toBeNull();
  });

  it('shows an ambiguous binding beside the other rule candidates without assigning its code', async () => {
    const ruleB: QRCodeRule = {
      ...baseRule,
      id: 'rule-b',
      name: '规则 B',
      fieldOrder: ['batch', 'model', 'quantity'],
    };
    const diagnostic = await buildRuleConflictDiagnostic('MODEL-A/LOT-B/100', [baseRule, ruleB], {
      lookupInventoryCode: async (model) => {
        if (model === 'MODEL-A') throw new InventoryBindingConflictError('');
        return 'IC.000001';
      },
      isInventoryCodeInCurrentDocument: () => true,
    });

    expect(diagnostic?.candidates).toEqual([
      expect.objectContaining({ ruleId: 'rule-a', bindingConflict: true, inventoryCode: null, isInCurrentDocument: null }),
      expect.objectContaining({ ruleId: 'rule-b', inventoryCode: 'IC.000001', isInCurrentDocument: true }),
    ]);
    expect(formatRuleConflictDiagnostic(diagnostic!, '当前出库单')).toContain('存在冲突，请核对物料绑定');
  });

  it('states that diagnostics are read-only and never claim to auto-select a rule', async () => {
    const ruleB: QRCodeRule = {
      ...baseRule,
      id: 'rule-b',
      name: '规则 B',
      fieldOrder: ['batch', 'model', 'quantity'],
    };
    const diagnostic = await buildRuleConflictDiagnostic('MODEL-A/LOT-B/100', [baseRule, ruleB], {
      lookupInventoryCode: async () => 'IC.000001',
      isInventoryCodeInCurrentDocument: () => true,
    });

    expect(formatRuleConflictDiagnostic(diagnostic!, '当前出库单')).toContain('系统不会自动选择规则');
    expect(formatRuleConflictDiagnostic(diagnostic!, '当前出库单')).toContain('当前出库单：包含该存货编码');
  });
});
