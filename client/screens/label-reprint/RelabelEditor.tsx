import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppModalHeader } from '@/components/AppModalHeader';
import { AppModalViewport } from '@/components/AppModalViewport';
import { MotionSurface } from '@/components/AppMotion';
import { IntegerInput } from '@/components/IntegerInput';
import { UiToolbarButton } from '@/components/UiRedesign';
import { Spacing } from '@/constants/theme';
import { getInventoryBindingsByModel } from '@/utils/database';
import { getApmLabelTemplate } from '@/utils/labelReprint';
import { selectExistingTextOnFocus } from '@/utils/textInputSelection';
import {
  isApmPartNumber, needsRelabelTarget, relabelRows, resolveRelabelTarget, type RelabelDraft, type RelabelTarget,
} from '@/utils/relabel';
import { useTheme } from '@/hooks/useTheme';
import { createRelabelStyles, RELABEL_MAX_WIDTH } from './styles';
import { RelabelKeyboardInsets } from '@/components/RelabelKeyboardInsets';

type Props = { draft: RelabelDraft; busy: boolean; error: string;
  onClose: () => void;
  onDraftChange: () => void;
  onPrint: (values: string[], serialize: boolean, count: string, target?: RelabelTarget) => void };

export function RelabelEditor({ draft, busy, error, onClose, onDraftChange, onPrint }: Props) {
  const { theme } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const padding = {
    paddingTop: Math.max(Spacing.sm, insets.top),
    paddingBottom: Math.max(Spacing.sm, insets.bottom),
    paddingLeft: Math.max(Spacing.xs, insets.left),
    paddingRight: Math.max(Spacing.xs, insets.right),
  };
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const formWidth = measuredWidth || Math.min(RELABEL_MAX_WIDTH, width - padding.paddingLeft - padding.paddingRight);
  const s = useMemo(() => createRelabelStyles(theme, formWidth, fontScale), [theme, formWidth, fontScale]);
  const availableWidth = formWidth - 2 * (s.grid.paddingHorizontal + s.card.borderWidth);
  const textScale = Math.max(1, fontScale);
  // Reserve one slot for the longest caption, independent of the edited values.
  const captionEm = useMemo(() => Math.max(1, ...draft.fields.map(({ caption }) =>
    Array.from(caption).reduce((sum, char) => sum + (char === ' ' ? 0.35 : char.charCodeAt(0) > 127 ? 1 : 0.76), 0)
  )), [draft.fields]);
  const captionWidth = Math.ceil((captionEm + 0.12) * s.caption.fontSize * textScale);
  const minInputWidth = 4.5 * s.input.fontSize * textScale + 2 * s.input.paddingHorizontal;
  const singleColumn = availableWidth < 2 * (captionWidth + minInputWidth) + 3 * s.line.gap;
  const [values, setValues] = useState(() => draft.fields.map(f => f.initial));
  const [serial, setSerial] = useState(false);
  const [count, setCount] = useState('1');
  const [bindingResult, setBindingResult] = useState<{
    model: string; version: string; note: string; target?: RelabelTarget;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const modelIndex = draft.fields.findIndex(f => f.field === 'model');
  const versionIndex = draft.fields.findIndex(f => f.field === 'version');
  const fieldRows = useMemo(() => {
    const rows: number[][] = [];
    let unpaired: number[] | undefined;
    draft.fields.forEach(({ field, initial }, index) => {
      if (index === modelIndex) return;
      if (field === 'traceNo' || field === 'sourceNo' || initial.length > 11) {
        rows.push([index]);
        unpaired = undefined;
      } else if (unpaired) {
        unpaired.push(index);
        unpaired = undefined;
      } else {
        unpaired = [index];
        rows.push(unpaired);
      }
    });
    return rows;
  }, [draft.fields, modelIndex]);
  const model = values[modelIndex] ?? '';
  const version = values[versionIndex] ?? '';
  const checkTarget = needsRelabelTarget(draft.source, model, version);
  const current = bindingResult?.model === model && bindingResult.version === version ? bindingResult : null;
  const bindingNote = current?.note ?? (checkTarget ? '正在核对打印模板…' : '');
  const target = checkTarget ? current?.target : undefined;
  useEffect(() => {
    if (!checkTarget && (!model.trim() || model === draft.source.model)) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        if (checkTarget) {
          const next = await resolveRelabelTarget(model, version, draft.source.quantityEditContext?.rule);
          const pn = isApmPartNumber(version) ? version : next.inventoryCode;
          const note = `打印模板：${getApmLabelTemplate(next.supplier)} · ${next.unverifiedPartNumber ? '通用绑定，请核对 ' : ''}P/N ${pn}`;
          if (active) setBindingResult({ model, version, target: next, note });
        } else {
          const rows = await getInventoryBindingsByModel(model.trim());
          if (active) setBindingResult({ model, version, note: rows.length ? '' : '该型号尚未绑定存货编码' });
        }
      } catch (cause) {
        if (active) setBindingResult({ model, version, note: checkTarget && cause instanceof Error ? cause.message : '暂时无法查询物料绑定' });
      }
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [model, version, draft.source, checkTarget, retry, error]);
  const identifiers = draft.fields.flatMap((f, i) => (f.field === 'traceNo' || f.field === 'sourceNo') && values[i] ? [i] : []);
  const serialize = serial && identifiers.length > 0;
  let preview: string[][] = [];
  let previewError = '';
  try { preview = relabelRows(draft, values, serialize, count); }
  catch (e) { previewError = e instanceof Error ? e.message : '请核对编号'; }
  const change = (i: number, value: string) => {
    if (busy || values[i] === value) return;
    if (i === modelIndex || i === versionIndex) setBindingResult(null);
    setValues(old => old.map((v, n) => n === i ? value : v));
    onDraftChange();
  };
  const renderField = (i: number, paired = false) => {
    const f = draft.fields[i];
    const caption = i === versionIndex && getApmLabelTemplate(draft.source.supplier)
      ? isApmPartNumber(version) ? 'P/N' : 'VER'
      : f.caption;
    const changed = values[i] !== f.initial;
    const input = { value: values[i], accessibilityLabel: caption, editable: !busy,
      onChangeText: (text: string) => change(i, text), style: [s.input, changed && s.changed] };
    return <View key={i} style={paired ? s.cell : s.full}>
      <View style={s.line}><Text style={[s.caption, { width: captionWidth }]}>{caption}</Text>
        {f.field === 'quantity' ? <IntegerInput {...input} selectTextOnFocus /> :
          <TextInput {...input} {...selectExistingTextOnFocus(input.value)}
            autoCapitalize="none" autoCorrect={false} underlineColorAndroid="transparent" />}</View>
      {changed && <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={`恢复${caption}原值`}
        style={s.restoreField} onPress={() => change(i, f.initial)}>
        <Text style={s.note}>原值 {f.initial || '空'} · <Text style={s.restoreText}>恢复</Text></Text>
      </Pressable>}
    </View>;
  };
  return <AppModalViewport style={[s.overlay, padding]}>
    <View style={s.editor} testID="relabel-editor"
      onLayout={({ nativeEvent }) => { if (nativeEvent.layout.width > 0) setMeasuredWidth(nativeEvent.layout.width); }}>
      <MotionSurface style={[s.card, keyboardOverlap > 0 && { marginBottom: keyboardOverlap }]}>
        <View style={s.header}>
          <AppModalHeader title="改标打印" compact onClose={onClose} closeDisabled={busy} />
        </View>
        <ScrollView testID="relabel-fields" style={s.scroll}
          keyboardShouldPersistTaps="handled" keyboardDismissMode="none"
          showsVerticalScrollIndicator contentContainerStyle={s.grid}>
          {modelIndex >= 0 && renderField(modelIndex)}
          {checkTarget && current && !target ? (
            <Pressable accessibilityRole="button" accessibilityLabel="重新核对物料绑定" style={s.restoreField}
              disabled={busy} onPress={() => { setBindingResult(null); setRetry(n => n + 1); onDraftChange(); }}>
              <Text style={s.error}>{bindingNote} · <Text style={s.restoreText}>重新核对</Text></Text>
            </Pressable>
          ) : bindingNote ? <Text accessibilityLiveRegion="polite" style={s.note}>{bindingNote}</Text> : null}
          {fieldRows.map(row => {
            const paired = !singleColumn && row.length === 2;
            return <View key={row[0]} style={paired ? s.pair : s.stack}>
              {row.map(i => renderField(i, paired))}
            </View>;
          })}
          {draft.source.supplier.startsWith('圣邦微电子') && <Text selectable style={s.note}>PKG ID {values[draft.fields.findIndex(f => f.field === 'batch')]}-{values[draft.fields.findIndex(f => f.field === 'traceNo')]}</Text>}
          {serialize && preview.length > 0 && identifiers.map(i => <Text key={i} selectable style={s.note}>
            {draft.fields[i].caption} {values[i]} → {preview[preview.length - 1][i]}</Text>)}
        </ScrollView>
      </MotionSurface>
      <View testID="relabel-print-actions"
        style={[s.footer, keyboardOverlap > 0 && { transform: [{ translateY: -keyboardOverlap }] }]}>
        <View style={s.actions}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel="序列化"
            accessibilityState={{ checked: serialize, disabled: !identifiers.length || busy }}
            disabled={!identifiers.length || busy} onPress={() => {
              setSerial(!serialize);
              onDraftChange();
            }} style={s.toggle}>
            <AppIcon name={serialize ? 'check-square' : 'square'} size={s.icon.width} color={theme.textPrimary} />
            <Text style={s.actionText}>序列化</Text>
          </Pressable>
          {serialize && <View style={s.line}>
            <Text style={s.actionText}>份数</Text>
            <IntegerInput accessibilityLabel="份数" value={count} editable={!busy} selectTextOnFocus maxDigits={2}
              onChangeText={value => {
                if (count === value) return;
                setCount(value);
                onDraftChange();
              }} returnKeyType="done" onSubmitEditing={() => Keyboard.dismiss()} style={s.count} />
          </View>}
          <UiToolbarButton compact primary loading={busy} disabled={busy || !!previewError || (checkTarget && !target)} label={serialize ? `打印 ${count || '…'} 份` : '打印'}
            containerStyle={s.printSlot} style={s.printButton} labelStyle={s.actionText}
            onPress={() => onPrint(values, serialize, count, target)} />
        </View>
        {!identifiers.length && <Text style={s.note}>此标签没有追溯码或箱号</Text>}
        {(error || previewError) ? <Text accessibilityLiveRegion="polite" style={s.error}>{error || previewError}</Text> : null}
      </View>
      <RelabelKeyboardInsets onChange={setKeyboardOverlap} />
    </View>
  </AppModalViewport>;
}
