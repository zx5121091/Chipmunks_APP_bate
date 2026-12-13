import { useState, type ReactNode } from 'react';
import { AppIcon } from '@/components/AppIcon';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { MotionPresence } from '@/components/AppMotion';
import { AppPressable } from '@/components/AppPressable';
import { APP_MODAL_MAX_WIDTH } from '@/constants/modal';
import { BorderWidth, Spacing, Typography, type Theme } from '@/constants/theme';
import { getUiModalShadow, getUiRedesignIconBackground, getUiSurface, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { useTheme } from '@/hooks/useTheme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

type ScopeIcon = 'warehouse' | 'building' | 'layers';

/** 入库和盘点允许选「全部」。弹层开合留在筛选区，避免刷新下方的单据列表。 */
export function HistoryScopeFilter<T extends { name: string }, Key extends string>({
  scope, data, getKey, selectedKey, count, onSelect, children,
}: {
  scope: '仓库' | '账套';
  data: readonly T[];
  getKey: (item: T) => Key;
  selectedKey: Key | null;
  count: number;
  onSelect: (key: Key | null) => void;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(false);
  useHardwareBack(() => {
    if (!visible) return false;
    setVisible(false);
    return true;
  });
  const all = `全部${scope}`;
  const icon = scope === '仓库' ? 'warehouse' : 'building';
  const name = selectedKey ? data.find(item => getKey(item) === selectedKey)?.name || `当前${scope}` : all;
  const keyOf = (item: T | null) => item ? getKey(item) || null : null;
  return (
    <>
      <HistoryScopeBar icon={selectedKey ? icon : 'layers'} name={name} count={count} onOpen={() => setVisible(true)} />
      {children}
      <HistoryScopePicker<T | null>
        visible={visible}
        title={`选择${scope}`}
        data={visible ? [null, ...data] : []}
        getKey={item => keyOf(item) || 'all'}
        label={item => item ? item.name : all}
        icon={item => item ? icon : 'layers'}
        selected={item => selectedKey === keyOf(item)}
        onSelect={item => { onSelect(keyOf(item)); setVisible(false); }}
        onClose={() => setVisible(false)}
      />
    </>
  );
}

function HistoryScopeBar({ icon, name, count, onOpen }: {
  icon: ScopeIcon; name: string; count: number; onOpen: () => void;
}) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  return (
    <View style={styles.filter}>
      <AppPressable style={styles.trigger} activeOpacity={0.86} onPress={onOpen}
        accessibilityRole="button" accessibilityLabel={`当前范围，${name}`}>
        <View style={styles.icon}>
          <AppIcon name={icon} size={16} color={theme.primary} />
        </View>
        <View style={styles.textBlock}>
          <Text style={styles.caption}>当前范围</Text>
          <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">{name}</Text>
        </View>
        <AppIcon name="chevron-down" size={18} color={theme.textMuted} />
      </AppPressable>
      <View style={styles.summary}>
        <Text style={styles.count}>{count}</Text>
        <Text style={styles.caption}>单据</Text>
      </View>
    </View>
  );
}

// The screen owns the selection and the back handler. In particular, the order
// picker always selects a real warehouse while the histories can include "all".
export function HistoryScopePicker<T>({ visible, title, data, getKey, label, icon, selected, onSelect, onClose }: {
  visible: boolean;
  title: string;
  data: readonly T[];
  getKey: (item: T) => string;
  label: (item: T) => string;
  icon?: (item: T) => ScopeIcon;
  selected: (item: T) => boolean;
  onSelect: (item: T) => void;
  onClose: () => void;
}) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  return (
    <MotionPresence visible={visible} overlay style={styles.overlay}>
      {visible && <View style={styles.backdrop}>
        <View style={styles.picker}>
          <Text style={styles.title}>{title}</Text>
          <FlatList
            data={data}
            keyExtractor={getKey}
            style={styles.list}
            contentContainerStyle={styles.content}
            renderItem={({ item }) => {
              const active = selected(item);
              return (
                <AppPressable style={[styles.option, active && styles.selected]}
                  accessibilityRole="radio" accessibilityState={{ checked: active }} aria-checked={active}
                  activeOpacity={0.86} onPress={() => onSelect(item)}>
                  {icon && <AppIcon name={icon(item)} size={14} color={active ? theme.primary : theme.textSecondary} />}
                  <Text style={[styles.optionText, active && styles.selectedText]}>{label(item)}</Text>
                  {active && <AppIcon name="check" size={14} color={theme.primary} />}
                </AppPressable>
              );
            }}
          />
          <AppPressable style={styles.close} accessibilityRole="button" activeOpacity={0.86} onPress={onClose}>
            <Text style={styles.selectedText}>关闭</Text>
          </AppPressable>
        </View>
      </View>}
    </MotionPresence>
  );
}

function createStyles(theme: Theme) {
  const tint = getUiRedesignIconBackground(theme, theme.primary);
  return StyleSheet.create({
    filter: {
      ...getUiSurface(theme), marginHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
      marginBottom: Spacing.sm, padding: Spacing.sm, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    },
    trigger: {
      flex: 1, minWidth: 0, minHeight: MIN_TOUCH_TARGET, flexDirection: 'row',
      alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs,
    },
    icon: {
      width: 38, height: 38, borderRadius: UI_REDESIGN_TOKENS.radius.card,
      justifyContent: 'center', alignItems: 'center', backgroundColor: tint,
    },
    textBlock: { flex: 1, minWidth: 0 },
    caption: { ...Typography.caption, color: theme.textMuted },
    name: { ...Typography.title, color: theme.textPrimary },
    summary: {
      minWidth: 60, alignItems: 'center', paddingHorizontal: Spacing.sm, paddingVertical: 6,
      borderRadius: UI_REDESIGN_TOKENS.radius.control, backgroundColor: tint,
    },
    count: { ...Typography.bodyMedium, fontWeight: '800', color: theme.primary },
    overlay: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, zIndex: 50 },
    backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: Spacing.md, backgroundColor: theme.overlay },
    picker: {
      width: '100%', maxWidth: APP_MODAL_MAX_WIDTH, maxHeight: '80%', padding: Spacing.md,
      borderRadius: UI_REDESIGN_TOKENS.radius.modal, backgroundColor: theme.backgroundElevated,
      borderWidth: BorderWidth.thin, borderColor: theme.border, ...getUiModalShadow(theme),
    },
    title: { ...Typography.title, color: theme.textPrimary, textAlign: 'center', marginBottom: Spacing.sm },
    list: { flexShrink: 1 },
    content: { gap: 4, paddingVertical: 2 },
    option: {
      minHeight: MIN_TOUCH_TARGET, flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
      padding: Spacing.sm, borderRadius: UI_REDESIGN_TOKENS.radius.control,
    },
    selected: { backgroundColor: tint },
    optionText: { ...Typography.smallMedium, flex: 1, color: theme.textPrimary },
    selectedText: { ...Typography.smallMedium, color: theme.primary, fontWeight: '700' },
    close: {
      minHeight: MIN_TOUCH_TARGET, justifyContent: 'center', alignItems: 'center', marginTop: Spacing.sm,
      borderRadius: UI_REDESIGN_TOKENS.radius.control, backgroundColor: theme.backgroundDefault,
      borderWidth: BorderWidth.thin, borderColor: theme.border,
    },
  });
}
