import { UiInput } from '@/components/UiInput';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { useMemo, useState } from 'react';
import { Keyboard, StyleSheet, Text, View } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import {
  analyzeQRCodeRuleDetection,
  AVAILABLE_FIELDS,
  getQRCodeRuleSegmentCount,
  inspectQRCodeRule,
  type QRCodeRule,
} from '@/utils/database';
import {
  isIgnoredRuleField,
  suggestOptionalRuleFieldPrefix,
  suggestRuleFieldPrefix,
  suggestRuleSeparators,
} from '@/utils/ruleConditions';
import { getRuleBusinessIssue } from '@/utils/qrRuleEngine';
import { useTheme } from '@/hooks/useTheme';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { RuleOptionPicker } from './RuleOptionPicker';
import { useModalSteps } from '@/components/AppModalFlow';
import { Typography, type Theme } from '@/constants/theme';
import { getUiPrimaryLight, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

const inspectSample = (sample: string, rule: QRCodeRule) => {
  const inspection = inspectQRCodeRule(sample, rule);
  if (rule.fieldOrder.length) return inspection;
  // 未分配字段时，尾部分隔符不生成空白字段；已有配置则保留规则要求的空字段。
  const parts = [...inspection.parts];
  while (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
  return { ...inspection, parts, values: inspection.values.slice(0, parts.length) };
};

export function RuleSamplePanel({ sample, onSampleChange, rule, rules, configurationError, fieldLabel, onAssign, onSeparatorSelect, onCloseFlow }: {
  sample: string; onSampleChange: (value: string) => void; rule: QRCodeRule; rules: QRCodeRule[];
  configurationError: string; fieldLabel: (field: string) => string;
  onAssign: (index: number, field: string, count: number, rawValue: string) => void;
  onSeparatorSelect: (separator: string) => void;
  onCloseFlow?: () => void;
}) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const steps = useModalSteps<number | 'separator' | 'closed'>('closed');
  const mappingIndex = typeof steps.current === 'number' ? steps.current : null;
  const separatorPicker = steps.current === 'separator';
  const [continuousMapping, setContinuousMapping] = useState(false);
  const suggestions = useMemo(() => suggestRuleSeparators(sample, [rule.separator, ...rules.map(item => item.separator)]), [sample, rules, rule.separator]);
  const inspection = useMemo(() => sample && !configurationError ? inspectSample(sample, rule) : null,
    [sample, rule, configurationError]);
  const detection = useMemo(() => {
    if (!sample || configurationError || !rule.isActive) return null;
    return analyzeQRCodeRuleDetection(sample, [
      ...rules.filter(other => other.isActive && other.id !== rule.id),
      rule,
    ]);
  }, [sample, rules, rule, configurationError]);
  const structuralMatches = useMemo(() => {
    if (sample || configurationError || !rule.isActive || !rule.separator || rule.fieldOrder.length < 2) return [];
    const segmentCount = getQRCodeRuleSegmentCount(rule);
    return rules.filter(other => other.isActive && other.id !== rule.id &&
      other.separator === rule.separator && getQRCodeRuleSegmentCount(other) === segmentCount);
  }, [sample, rules, rule, configurationError]);
  const otherMatchedRules = detection?.matchedRules.filter(other => other.id !== rule.id) ?? [];
  const conflictingRuleNames = detection?.conflictingRules
    .filter(other => other.id !== rule.id)
    .map(other => other.name) ?? [];
  const selectedOtherRule = detection?.selectedRule && detection.selectedRule.id !== rule.id
    ? detection.selectedRule
    : null;
  const businessIssue = inspection?.matched ? getRuleBusinessIssue(sample, rule, inspection.values) : null;
  const samplePassed = inspection?.matched && !businessIssue && !selectedOtherRule && !conflictingRuleNames.length;
  const isAutomaticallyDistinguished = samplePassed && detection?.selectedRule?.id === rule.id && otherMatchedRules.length > 0;
  const quantityIndex = rule.fieldOrder.indexOf('quantity');
  const quantityPrefixSuggestion = businessIssue && inspection && quantityIndex >= 0 && !rule.fieldPrefixes?.quantity?.trim()
    ? suggestRuleFieldPrefix(inspection.parts[quantityIndex] ?? '', rule.separator)
    : '';
  const choices = AVAILABLE_FIELDS.map(field => ({ value: field, label: fieldLabel(field) }))
    .map(option => ({ ...option, disabled: rule.fieldOrder.some((field, index) => index !== mappingIndex && field === option.value) }));
  const segmentCount = inspection?.parts.length ?? 0;
  const awaitingSeparator = segmentCount < 2 && !rule.fieldOrder.length && !rule.terminator &&
    suggestions.length > 0 && suggestions[0].value !== rule.separator;
  const canMap = segmentCount >= 2 && segmentCount <= 128 && !configurationError;
  const closePicker = () => {
    steps.reset();
    setContinuousMapping(false);
  };
  const startMapping = () => {
    Keyboard.dismiss();
    setContinuousMapping(true);
    if (suggestions.length) steps.push('separator');
    else if (canMap) steps.push(0);
  };
  return (
    <View style={[styles.section, { borderColor: theme.border }]}>
      <View style={styles.heading}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>扫码样本</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="清空样本" disabled={!sample}
          onPress={() => onSampleChange('')} style={styles.iconButton}>
          <AppIcon name="trash-2" size={18} color={sample ? theme.primary : theme.textMuted} />
        </TouchableOpacity>
      </View>
      <UiInput accessibilityLabel="扫码样本内容" multiline autoCapitalize="none" autoCorrect={false}
        placeholder="扫描或粘贴原始内容" placeholderTextColor={theme.textMuted} value={sample}
        onChangeText={onSampleChange} maxLength={4096} textAlignVertical="top"
        style={styles.sample} />
      {!sample && structuralMatches.length > 0 && <View style={styles.noticeRow}>
        <AppIcon name="info" size={15} color={theme.textSecondary} />
        <Text style={[Typography.caption, { flex: 1, color: theme.textSecondary }]}>发现相同分隔符和段数的规则：{structuralMatches.map(item => item.name).join('、')}。录入扫码样本后会按真实优先级验证。</Text>
      </View>}
      {!!sample && <>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="拆分并逐段分配"
          disabled={!!configurationError || (!suggestions.length && !canMap)} onPress={startMapping}
          style={[styles.assignButton, { opacity: configurationError || (!suggestions.length && !canMap) ? 0.4 : 1 }]}>
          <AppIcon name="list" size={18} color={theme.buttonPrimaryText} />
          <Text style={[Typography.smallMedium, { color: theme.buttonPrimaryText }]}>拆分并逐段分配</Text>
        </TouchableOpacity>
          <Text style={[Typography.caption, { color: theme.textSecondary }]}>
            {suggestions.length ? `推荐分隔符：${suggestions[0].label} · ${suggestions[0].fieldCount}段` : '未发现明确分隔符，请手动设置'}
          </Text>
        {!!configurationError && <Text accessibilityRole="alert" style={{ color: theme.error }}>{configurationError}</Text>}
        {inspection && <>
          <View style={[styles.heading, { marginTop: 12 }]}>
            <Text style={[styles.title, { color: theme.textPrimary }]}>
              {awaitingSeparator ? '分隔符待确认' : `拆分结果 · ${inspection.parts.length}段`}
            </Text>
            {samplePassed && <AppIcon accessibilityLabel="匹配通过" name="check-circle" size={18} color={theme.success} />}
          </View>
          {segmentCount < 2 && !awaitingSeparator && <Text style={{ color: theme.error }}>当前分隔符未拆出多段，请确认分隔符</Text>}
          {rule.fieldOrder.length === 0
            ? <Text style={{ color: theme.textSecondary }}>
                {awaitingSeparator ? '点「拆分并逐段分配」确认分隔符' : '字段尚未分配'}
              </Text>
            : inspection.errors.length > 0 && <Text style={[Typography.caption, { color: theme.error }]}>{inspection.errors[0]}</Text>}
          {businessIssue && <Text style={[Typography.caption, { color: theme.warning }]}>
            格式匹配 · {businessIssue}
          </Text>}
          {!!quantityPrefixSuggestion && <Text style={[Typography.caption, { color: theme.textSecondary }]}>
            请在「字段前缀」中确认数量前缀“{quantityPrefixSuggestion}”
          </Text>}
          {Math.max(inspection.parts.length, rule.fieldOrder.length) > 128
            ? <Text style={{ color: theme.error }}>段数超过128，请检查分隔符或缩短样本</Text>
            : Array.from({ length: Math.max(inspection.parts.length, rule.fieldOrder.length) }, (_, index) => {
              const field = rule.fieldOrder[index];
              const configuredPrefix = field ? rule.fieldPrefixes?.[field]?.trim() : '';
              const optionalPrefix = field && !isIgnoredRuleField(field) && !configuredPrefix
                ? suggestOptionalRuleFieldPrefix(inspection.parts[index] ?? '', rule.separator)
                : '';
              return <View key={index} style={[styles.row, { borderColor: theme.border }]}> 
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <Text style={[Typography.caption, { color: theme.textMuted }]}>第{index + 1}段</Text>
                  <Text selectable style={[Typography.small, { color: theme.textPrimary }]}>{inspection.parts[index] === undefined ? '【缺少此段】' : inspection.parts[index] || '【空字段】'}</Text>
                  {inspection.values[index] !== inspection.parts[index] && <Text style={[Typography.caption, { color: theme.textSecondary }]}>
                    已去除前缀“{configuredPrefix}”：{inspection.values[index] || '【空字段】'}
                  </Text>}
                  {!!optionalPrefix && <Text style={[Typography.caption, { color: theme.textSecondary }]}>
                    已保留“{optionalPrefix}”，如需去除请设置字段前缀
                  </Text>}
                </View>
                  <TouchableOpacity accessibilityRole="button" accessibilityLabel={`设置第${index + 1}段字段`}
                    disabled={!canMap || index >= segmentCount}
                    onPress={() => { Keyboard.dismiss(); setContinuousMapping(false); steps.push(index); }} style={styles.mapping}>
                    <Text style={[Typography.smallMedium, { color: theme.primary, flexShrink: 1 }]}>{field ? fieldLabel(field) : '选择字段'}</Text>
                    <AppIcon name="chevron-down" size={16} color={theme.primary} />
                  </TouchableOpacity>
              </View>;
            })}
        </>}
        {conflictingRuleNames.length > 0 && <Text style={[Typography.caption, { color: theme.error }]}>
          {detection?.conflictReason === 'different-values'
            ? `规则冲突，型号或数量不同。请核对 ${conflictingRuleNames.join('、')}。`
            : `当前样本也匹配 ${conflictingRuleNames.join('、')}，扫码无法自动区分。`}
        </Text>}
        {!conflictingRuleNames.length && selectedOtherRule && <Text style={[Typography.caption, { color: theme.warning }]}>当前样本会优先使用“{selectedOtherRule.name}”，本规则不会处理该样本。</Text>}
        {isAutomaticallyDistinguished && <Text style={[Typography.caption, { color: theme.success }]}>已与 {otherMatchedRules.map(other => other.name).join('、')} 自动区分，扫码会优先使用本规则。</Text>}
      </>}
      {<RuleOptionPicker
        title={separatorPicker ? '确认分隔符' : `第${(mappingIndex ?? 0) + 1} / ${segmentCount}段`}
        detail={separatorPicker ? undefined : inspection?.parts[mappingIndex ?? 0]}
        value={separatorPicker ? rule.separator
          : isIgnoredRuleField(rule.fieldOrder[mappingIndex ?? 0] ?? '') ? '__ignore__' : rule.fieldOrder[mappingIndex ?? 0]}
        options={separatorPicker ? suggestions.map((suggestion, index) => ({ value: suggestion.value,
          label: `${suggestion.label} · ${suggestion.fieldCount}段${index === 0 ? '（推荐）' : ''}`,
          disabled: suggestion.fieldCount > 128,
        })) : [{ value: '__ignore__', label: '忽略此段' }, ...choices]}
        onPrevious={steps.previous !== undefined && steps.previous !== 'closed' ? steps.pop : closePicker}
        onClose={onCloseFlow ?? closePicker} onSelect={value => {
          if (separatorPicker) {
            const count = inspectSample(sample, { ...rule, separator: value }).parts.length;
            onSeparatorSelect(value);
            if (count >= 2 && count <= 128) steps.push(0);
            else closePicker();
          } else if (mappingIndex !== null && canMap) {
            onAssign(
              mappingIndex,
              value,
              Math.max(segmentCount, rule.fieldOrder.length),
              inspection?.parts[mappingIndex] ?? '',
            );
            if (continuousMapping && mappingIndex + 1 < segmentCount) steps.push(mappingIndex + 1);
            else closePicker();
          }
        }}  visible={Boolean((separatorPicker || mappingIndex !== null))} />}
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  section: { marginTop: 12, gap: 8 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  noticeRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  title: { ...Typography.smallMedium },
  sample: { minHeight: 88, maxHeight: 160 },
  row: { minHeight: 64, flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, gap: 12 },
  mapping: { minHeight: MIN_TOUCH_TARGET, width: 104, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 4 },
  iconButton: { width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  assignButton: {
    minHeight: MIN_TOUCH_TARGET, borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: theme.primary, ...getUiPrimaryLight(theme),
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
});
