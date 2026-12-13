import { useState } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Keyboard, Text, TouchableOpacity } from 'react-native';
import { RuleSamplePanel } from '../RuleSamplePanel';
import { RuleOptionPicker } from '../RuleOptionPicker';
import { FIELD_LABELS, parseWithRule, type QRCodeRule } from '@/utils/database';
import { isIgnoredRuleField, nextIgnoredRuleField } from '@/utils/ruleConditions';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@/hooks/useTheme', () => ({ useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }) }));
jest.mock('@/utils/feedback', () => ({ feedbackCancel: jest.fn(), feedbackConfirm: jest.fn() }));
jest.mock('@expo/vector-icons', () => ({ Feather: 'Icon' }));
jest.mock('@/components/Screen', () => ({ Screen: 'Screen' }));
jest.mock('@/components/AppModalHeader', () => ({ AppModalHeader: 'Header' }));

const base: QRCodeRule = {
  id: 'draft', name: 'Sample', description: '', separator: '/', fieldOrder: [],
  isActive: true, created_at: '', updated_at: '',
};
let root: TestRenderer.ReactTestRenderer;
const latest = (): QRCodeRule => root.root.findByType(RuleSamplePanel).props.rule;
function Harness({ sample, initial = base, rules = [], onCloseFlow }: {
  sample: string; initial?: QRCodeRule; rules?: QRCodeRule[]; onCloseFlow?: () => void;
}) {
  const [rule, setRule] = useState(initial);
  return <RuleSamplePanel sample={sample} onSampleChange={() => undefined} rule={rule} rules={rules}
    configurationError="" fieldLabel={field => isIgnoredRuleField(field) ? '忽略此段' : FIELD_LABELS[field]}
    onCloseFlow={onCloseFlow}
    onSeparatorSelect={separator => setRule(current => ({ ...current, separator }))}
    onAssign={(index, field, count) => setRule(current => {
      const fieldOrder = [...current.fieldOrder];
      while (fieldOrder.length < count) fieldOrder.push(nextIgnoredRuleField(fieldOrder));
      fieldOrder[index] = field === '__ignore__'
        ? isIgnoredRuleField(fieldOrder[index]) ? fieldOrder[index] : nextIgnoredRuleField(fieldOrder)
        : field;
      return { ...current, fieldOrder };
    })} />;
}
const button = (label: string) => root.root.findAllByType(TouchableOpacity)
  .find(item => item.props.accessibilityLabel === label)!;
const picker = () => root.root.findByType(RuleOptionPicker);
const press = async (label: string) => {
  expect(button(label).props.disabled).not.toBe(true);
  await act(async () => { button(label).props.onPress(); });
};
const choose = async (value: string) => {
  expect(picker().props.options.find((option: { value: string }) => option.value === value)?.disabled).not.toBe(true);
  await act(async () => { picker().props.onSelect(value); });
};
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); });
afterEach(async () => { if (root) await act(async () => { root.unmount(); }); jest.restoreAllMocks(); });

const renderedText = () => root.root.findAllByType(Text)
  .map(node => Array.isArray(node.props.children) ? node.props.children.join('') : node.props.children)
  .join('\n');
const passed = () => root.root.findAllByProps({ accessibilityLabel: '匹配通过' }).length > 0;

it.each([
  [';3000', ['model', 'quantity'], '型号为空'],
  ['ABC;3,000PCS', ['model', 'quantity'], '数量不是有效的正整数'],
  ['ABC;QTY:3000', ['model', 'quantity'], '确认数量前缀“QTY:”'],
  ['ABC;LOT', ['model', 'batch'], '仅可用于查询'],
  ['LOT;3000', ['batch', 'quantity'], '型号字段尚未分配'],
  ['HLS~ABC;3000', ['model', 'quantity'], '内部标签保留前缀'],
] as const)('shows a business warning instead of a pass when %s only matches the structure', async (sample, fields, issue) => {
  const initial = { ...base, separator: ';', fieldOrder: [...fields] };
  await act(async () => { root = TestRenderer.create(<Harness sample={sample} initial={initial} />); });
  expect(renderedText()).toContain('格式匹配');
  expect(renderedText()).toContain(issue);
  expect(passed()).toBe(false);
});

it('accepts a configured quantity prefix and keeps unconfirmed model text', async () => {
  const initial = { ...base, separator: ';', fieldOrder: ['model', 'package', 'quantity'], fieldPrefixes: { quantity: 'QTY:' } };
  await act(async () => { root = TestRenderer.create(<Harness sample="PA+12;SOP(EP)8;QTY:3000" initial={initial} />); });
  expect(renderedText()).toContain('已保留“PA+”');
  expect(renderedText()).toContain('已保留“SOP(EP)”');
  expect(renderedText()).not.toContain('确认数量前缀');
  expect(passed()).toBe(true);
});

it('hides the success check when another matching rule prevents automatic selection', async () => {
  const initial = { ...base, fieldOrder: ['model', 'batch', 'quantity'] };
  const existing = { ...initial, id: 'another', name: '其他规则', fieldOrder: ['model', 'package', 'quantity'] };
  await act(async () => { root = TestRenderer.create(<Harness sample="ABC/LOT/3000" initial={initial} rules={[existing]} />); });
  expect(renderedText()).toContain('扫码无法自动区分');
  expect(passed()).toBe(false);
});

it('warns when a different layout reads the day of a date as quantity', async () => {
  const initial = { ...base, fieldOrder: ['model', 'productionDate', 'quantity'] };
  const existing = { ...base, id: 'long', name: '五段规则', fieldOrder: ['model', 'batch', 'package', 'quantity', 'traceNo'] };
  await act(async () => { root = TestRenderer.create(<Harness sample="ABC/2026/07/11/3000" initial={initial} rules={[existing]} />); });
  expect(renderedText()).toContain('型号或数量不同');
  expect(renderedText()).toContain('五段规则');
  expect(passed()).toBe(false);
});

it('confirms the separator then assigns every segment continuously without using the lower field selector', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  const sample = 'MODEL;LOT;PKG;V1;100;2026-09-17;TRACE;BOX;unused;unused2';
  await act(async () => { root = TestRenderer.create(<Harness sample={sample} />); });
  expect(button('设置第1段字段').props.disabled).toBe(true);
  await press('拆分并逐段分配');
  expect(picker().props.title).toBe('确认分隔符');
  expect(latest().separator).toBe('/');
  await choose(';');
  const fields = ['model', 'batch', 'package', 'version', 'quantity', 'productionDate', 'traceNo', 'sourceNo', '__ignore__', '__ignore__'];
  for (let index = 0; index < fields.length; index++) {
    expect(picker().props.title).toBe(`第${index + 1} / 10段`);
    expect(picker().props.detail).toBe(sample.split(';')[index]);
    if (index) expect(picker().props.options.find((option: { value: string }) => option.value === 'model').disabled).toBe(true);
    await choose(fields[index]);
  }
  expect(root.root.findAllByType(RuleOptionPicker).filter(node => node.props.visible !== false)).toHaveLength(0);
  expect(latest().fieldOrder.slice(0, 8)).toEqual(fields.slice(0, 8));
  expect(latest().fieldOrder.slice(8).every(isIgnoredRuleField)).toBe(true);
  expect(parseWithRule(sample, latest()).standardFields).toMatchObject({ model: 'MODEL', batch: 'LOT', quantity: '100', sourceNo: 'BOX' });
  expect(dismiss).toHaveBeenCalled();
});

it('recommends a lone closing brace over embedded model hyphens and maps exactly 13 segments', async () => {
  const sample = 'B}A250825029}TPT75176A-VS1R}MSOP8}250825A64}3000}2535}TAPD12026N}250825A64005N}MSL3}3040000136-BDA}CN}JP}';
  const dashRule = { ...base, id: 'dash', separator: '-', fieldOrder: ['model', 'quantity'] };
  await act(async () => { root = TestRenderer.create(<Harness sample={sample} rules={[dashRule]} />); });
  const texts = () => root.root.findAllByType(Text).map(node => node.props.children);
  expect(texts()).toContain('推荐分隔符：} · 13段');
  expect(texts()).toContain('点「拆分并逐段分配」确认分隔符');
  expect(texts()).not.toContain('当前分隔符未拆出多段，请确认分隔符');
  await press('拆分并逐段分配');
  expect(picker().props.options[0]).toMatchObject({ value: '}', label: '} · 13段（推荐）' });
  expect(latest().separator).toBe('/');
  await choose('}');
  expect(texts()).toContain('拆分结果 · 13段');
  expect(texts()).not.toContain('分隔符待确认');
  const parts = ['B', 'A250825029', 'TPT75176A-VS1R', 'MSOP8', '250825A64', '3000', '2535',
    'TAPD12026N', '250825A64005N', 'MSL3', '3040000136-BDA', 'CN', 'JP'];
  const assignments: Record<number, string> = { 3: 'model', 4: 'package', 6: 'quantity' };
  for (const [index, part] of parts.entries()) {
    expect(picker().props.title).toBe(`第${index + 1} / 13段`);
    expect(picker().props.detail).toBe(part);
    await choose(assignments[index + 1] ?? '__ignore__');
  }
  expect(picker().props.visible).toBe(false);
  expect(latest().separator).toBe('}');
  expect(latest().fieldOrder).toHaveLength(13);
  expect(latest().fieldOrder.filter(isIgnoredRuleField)).toHaveLength(10);
  expect(parseWithRule(sample, latest()).standardFields).toEqual({
    model: 'TPT75176A-VS1R', package: 'MSOP8', quantity: '3000',
  });
});

it.each([
  ['/', ['ICW3667B', 'ICW3667B 2626', 'SOP7L', '8000PCS', 'WW20260429009-01', '2026/07/11 SN']],
  ['-', ['ICW3667B', 'ICW3667B 2626', 'SOP7L', '8000PCS', 'WW20260429009', '2026-01-01 SN']],
] as const)('keeps the whole date during new rule mapping with separator %s', async (separator, parts) => {
  const sample = parts.join(separator);
  await act(async () => { root = TestRenderer.create(<Harness sample={sample} />); });
  await press('拆分并逐段分配');
  expect(picker().props.options).toContainEqual(expect.objectContaining({
    value: separator, label: `${separator} · 6段（推荐）`,
  }));
  await choose(separator);
  const fields = ['model', '__ignore__', 'package', 'quantity', 'batch', 'productionDate'];
  for (const [index, field] of fields.entries()) {
    expect(picker().props.title).toBe(`第${index + 1} / 6段`);
    expect(picker().props.detail).toBe(parts[index]);
    await choose(field);
  }
  expect(latest().fieldOrder).toEqual(['model', expect.stringMatching(/^ignore:\d+$/), 'package', 'quantity', 'batch', 'productionDate']);
  expect(parseWithRule(sample, latest()).standardFields).toEqual({
    model: parts[0], package: parts[2], quantity: parts[3], batch: parts[4], productionDate: parts[5],
  });
});

it('uses the lower action to return from field selection and the header close for the full editor flow', async () => {
  const onCloseFlow = jest.fn();
  await act(async () => { root = TestRenderer.create(<Harness sample="A/B/C" onCloseFlow={onCloseFlow} />); });
  await act(async () => { button('设置第1段字段').props.onPress(); });
  expect(picker().props.visible).toBe(true);
  expect(picker().props.onPrevious).toEqual(expect.any(Function));
  await act(async () => { picker().props.onPrevious(); });
  expect(picker().props.visible).toBe(false);

  await act(async () => { button('设置第1段字段').props.onPress(); });
  await act(async () => { picker().props.onClose(); });
  expect(onCloseFlow).toHaveBeenCalledTimes(1);
  root.unmount();
});

it('supports backtracking, dismissing mid-flow, and editing the second or third segment directly', async () => {
  await act(async () => { root = TestRenderer.create(<Harness sample="MODEL;LOT;100" />); });
  await press('拆分并逐段分配');
  await choose(';');
  await choose('model');
  await act(async () => { picker().props.onPrevious(); });
  expect(picker().props.title).toBe('第1 / 3段');
  await act(async () => { picker().props.onPrevious(); });
  expect(picker().props.title).toBe('确认分隔符');
  await choose(';');
  expect(picker().props.options.find((option: { value: string }) => option.value === 'model').disabled).toBe(false);
  await choose('model');
  await act(async () => { picker().props.onClose(); });
  await press('设置第2段字段');
  await choose('batch');
  expect(root.root.findAllByType(RuleOptionPicker).filter(node => node.props.visible !== false)).toHaveLength(0);
  await press('设置第3段字段');
  await choose('quantity');
  expect(latest().fieldOrder).toEqual(['model', 'batch', 'quantity']);
});

it('offers percent splitting and maps ten data segments without inventing an eleventh field for the ending', async () => {
  const sample = 'NSI6801EB-DSWFR%H20B55%2634%1000%SOW6%NSI2636068%F%NSI2636068X39%S%NSI6801EB-DSWFRC%';
  await act(async () => { root = TestRenderer.create(<Harness sample={sample} />); });
  await press('拆分并逐段分配');
  expect(picker().props.title).toBe('确认分隔符');
  expect(picker().props.options).toEqual([{ value: '%', label: '% · 10段（推荐）', disabled: false }]);
  await choose('%');
  const fields = ['model', '__ignore__', '__ignore__', 'quantity', '__ignore__', '__ignore__', '__ignore__', '__ignore__', '__ignore__', '__ignore__'];
  for (let index = 0; index < fields.length; index++) {
    expect(picker().props.title).toBe(`第${index + 1} / 10段`);
    expect(picker().props.detail).toBe(sample.split('%')[index]);
    await choose(fields[index]);
  }
  expect(latest().separator).toBe('%');
  expect(latest().fieldOrder).toHaveLength(10);
  expect(parseWithRule(sample, latest()).standardFields).toEqual({ model: 'NSI6801EB-DSWFR', quantity: '1000' });
  expect(root.root.findAllByType(RuleOptionPicker).filter(node => node.props.visible !== false)).toHaveLength(0);
});

it('preserves an empty middle segment and a configured empty last field while mapping percent labels', async () => {
  const initial = { ...base, separator: '%', fieldOrder: ['model', 'ignore:1', 'quantity', 'sourceNo'] };
  await act(async () => { root = TestRenderer.create(<Harness sample="MODEL%%100%" initial={initial} />); });
  await press('设置第4段字段');
  expect(picker().props.detail).toBe('');
  await choose('sourceNo');
  expect(latest().fieldOrder).toEqual(initial.fieldOrder);
  expect(parseWithRule('MODEL%%100%', latest()).standardFields).toEqual({ model: 'MODEL', quantity: '100', sourceNo: '' });
});

it('includes a manually configured separator and keeps empty middle segments and ignored identifiers', async () => {
  const initial = { ...base, separator: '~', fieldOrder: ['model', 'ignore:8', 'quantity'] };
  await act(async () => { root = TestRenderer.create(<Harness sample="MODEL~~100" initial={initial} />); });
  await press('拆分并逐段分配');
  await choose('~');
  await choose('model');
  expect(picker().props.detail).toBe('');
  await choose('__ignore__');
  await choose('quantity');
  expect(latest().fieldOrder).toEqual(initial.fieldOrder);
});

it('keeps sample field assignment while leaving the detailed diagnostics in the standalone entry', async () => {
  await act(async () => { root = TestRenderer.create(<Harness sample="MODEL/100" initial={{ ...base, fieldOrder: ['model', 'quantity'] }} />); });
  expect(button('设置第1段字段')).toBeDefined();
  expect(root.root.findAllByType(TouchableOpacity).some(item => item.props.accessibilityLabel === '解析诊断')).toBe(false);
  expect(root.root.findAllByProps({ accessibilityLabel: '显示隐藏字符' })).toHaveLength(0);
});

it('does not offer a non-responsive mapping dialog when a terminator removes the split content', async () => {
  await act(async () => { root = TestRenderer.create(<Harness sample="MODEL;END" initial={{ ...base, terminator: ';END' }} />); });
  await press('拆分并逐段分配');
  await choose(';');
  expect(root.root.findAllByType(RuleOptionPicker).filter(node => node.props.visible !== false)).toHaveLength(0);
  expect(button('设置第1段字段').props.disabled).toBe(true);
});

it('shows a non-blocking sample recommendation for matching structures before a sample is entered', async () => {
  const existing: QRCodeRule = {
    ...base,
    id: 'existing',
    name: 'Existing',
    fieldOrder: ['model', 'batch', 'quantity'],
  };
  const initial: QRCodeRule = {
    ...base,
    fieldOrder: ['model', 'package', 'quantity'],
  };

  await act(async () => { root = TestRenderer.create(<Harness sample="" initial={initial} rules={[existing]} />); });
  const textContent = (value: unknown): string => Array.isArray(value)
    ? value.map(textContent).join('')
    : String(value ?? '');
  expect(root.root.findAllByType(Text).some(item =>
    textContent(item.props.children).includes('发现相同分隔符和段数的规则：Existing')
  )).toBe(true);
});
