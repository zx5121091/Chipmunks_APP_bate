import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { IntegerInput } from '@/components/IntegerInput';
import { UiToolbarButton } from '@/components/UiRedesign';
import { getInventoryBindingsByModel } from '@/utils/database';
import { relabelRows, type RelabelDraft } from '@/utils/relabel';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { createStyles } from './styles';

type Props = { draft: RelabelDraft; busy: boolean; error: string;
  onPrint: (values: string[], serialize: boolean, count: string) => void };

export function RelabelEditor({ draft, busy, error, onPrint }: Props) {
  const { theme } = useTheme();
  const s = useResponsiveStyles(theme, createStyles);
  const { width, height, fontScale } = useWindowDimensions();
  const small = width < 400 || height < 600;
  const [values, setValues] = useState(() => draft.fields.map(f => f.initial));
  const [serial, setSerial] = useState(false);
  const [count, setCount] = useState('1');
  const [bindingResult, setBindingResult] = useState<{ model: string; note: string } | null>(null);
  const modelIndex = draft.fields.findIndex(f => f.field === 'model');
  const model = values[modelIndex];
  const bindingNote = model !== draft.source.model && bindingResult?.model === model ? bindingResult?.note : '';
  useEffect(() => {
    if (!model?.trim() || model === draft.source.model) return;
    let active = true;
    const timer = setTimeout(() => {
      void getInventoryBindingsByModel(model.trim()).then(rows => {
        if (active) setBindingResult({ model, note: rows.length ? '' : '该型号尚未绑定存货编码' });
      }).catch(() => { if (active) setBindingResult({ model, note: '暂时无法查询物料绑定' }); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [model, draft.source.model]);
  const identifiers = draft.fields.flatMap((f, i) => (f.field === 'traceNo' || f.field === 'sourceNo') && values[i] ? [i] : []);
  const serialize = serial && identifiers.length > 0;
  let preview: string[][] = [];
  let previewError = '';
  try { preview = relabelRows(draft, values, serialize, count); }
  catch (e) { previewError = e instanceof Error ? e.message : '请核对编号'; }
  const change = (i: number, value: string) => setValues(old => old.map((v, n) => n === i ? value : v));
  const renderField = (i: number) => {
    const f = draft.fields[i];
    const wide = f.field === 'model' || f.field === 'traceNo' || f.field === 'sourceNo' ||
      fontScale > 1.4 || (width < 480 && values[i].length > 11);
    const changed = values[i] !== f.initial;
    const input = { value: values[i], accessibilityLabel: f.caption, editable: !busy, selectTextOnFocus: true,
      onChangeText: (text: string) => change(i, text), style: [s.relabelInput, small && s.relabelInputSmall, changed && s.relabelChanged] };
    return <View key={i} style={[s.relabelField, wide && s.relabelFull]}>
      <View style={s.relabelLine}><Text style={s.relabelCaption}>{f.caption}</Text>
        {f.field === 'quantity' ? <IntegerInput {...input} /> :
          <TextInput {...input} autoCapitalize="none" autoCorrect={false} underlineColorAndroid="transparent" />}</View>
      {changed && <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={`恢复${f.caption}原值`}
        onPress={() => change(i, f.initial)}><Text style={s.relabelOriginal}>原值 {f.initial || '空'} · 恢复</Text></Pressable>}
    </View>;
  };
  return <View style={s.relabelEditor} testID="relabel-editor">
    <View style={s.relabelPin}>{renderField(modelIndex)}{bindingNote ? <Text style={s.hint}>{bindingNote}</Text> : null}</View>
    <ScrollView testID="relabel-fields" style={s.scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={s.relabelGrid}>
      {draft.fields.map((_, i) => i !== modelIndex && renderField(i))}
      {draft.source.supplier.startsWith('圣邦微电子') && <Text selectable style={s.detail}>PKG ID {values[draft.fields.findIndex(f => f.field === 'batch')]}-{values[draft.fields.findIndex(f => f.field === 'traceNo')]}</Text>}
    </ScrollView>
    <View style={s.relabelFooter}>
      <View style={s.relabelLine}>
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: serialize, disabled: !identifiers.length || busy }}
          disabled={!identifiers.length || busy} onPress={() => setSerial(!serialize)} style={s.relabelToggle}>
          <Feather name={serialize ? 'check-square' : 'square'} size={16} color={theme.textPrimary} />
          <Text style={s.formLabel}>序列化</Text></Pressable>
        {serialize && <><Text style={s.detail}>份数</Text><IntegerInput accessibilityLabel="份数" value={count} editable={!busy}
          selectTextOnFocus maxDigits={2} onChangeText={setCount} style={s.relabelCount} /></>}
        <UiToolbarButton compact primary loading={busy} disabled={busy || !!previewError} label={serialize ? `打印 ${count || '…'} 份` : '打印'}
          containerStyle={s.headerActionSlot} onPress={() => onPrint(values, serialize, count)} />
      </View>
      {!identifiers.length && <Text style={s.detail}>此标签没有追溯码或箱号</Text>}
      {serialize && preview.length > 0 && identifiers.map(i => <Text key={i} selectable style={s.relabelOriginal}>
        {draft.fields[i].caption} {values[i]} → {preview[preview.length - 1][i]}</Text>)}
      {(error || previewError) ? <Text accessibilityLiveRegion="polite" style={s.correctionError}>{error || previewError}</Text> : null}
    </View>
  </View>;
}
