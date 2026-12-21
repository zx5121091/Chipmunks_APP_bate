import { useCallback, useRef, useState } from 'react';
import { FlatList, Keyboard, StyleSheet, Text, View, type TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AppIcon } from '@/components/AppIcon';
import { AppModal } from '@/components/AppModal';
import { MotionChevron, MotionCollapse } from '@/components/AppMotion';
import { AppPressable } from '@/components/AppPressable';
import { useCustomAlert } from '@/components/CustomAlert';
import { IntegerInput } from '@/components/IntegerInput';
import { LabelQuantityCard } from '@/components/LabelQuantityCard';
import { Screen } from '@/components/Screen';
import { UiPagination } from '@/components/UiPagination';
import { UiToolbarButton } from '@/components/UiRedesign';
import { UiSearchInput } from '@/components/UiSearchInput';
import { notifyAccountSwitch, WarehouseAccountRow } from '@/components/WarehouseWorkPanel';
import { Spacing, Typography } from '@/constants/theme';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { createStyles } from '@/screens/inventory-binding/styles';
import { printOutcome } from '@/screens/label-reprint/taskHistory';
import { getInternalLabelsPage, voidInternalLabels } from '@/utils/database';
import { ERP_ACCOUNTS, isErpAccountAvailable } from '@/utils/erpAccounts';
import { feedbackDeleted, feedbackPrintResult } from '@/utils/feedback';
import { shortPackageNumber, type InternalLabelPackage } from '@/utils/internalLabelCode';
import type { ManagedInternalLabel } from '@/utils/internalLabelRegistry';
import { prepareManagedReprint } from '@/utils/internalLabels';
import {
  applyLabelQuantityCorrection, createInternalLabelReprintTask, parseLabelCorrectionQuantity, submitLabelReprint,
} from '@/utils/labelReprint';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import { formatDateTime } from '@/utils/time';

const empty = { items: [] as ManagedInternalLabel[], total: 0, totalPages: 1 };
const numberOf = (label: InternalLabelPackage) => shortPackageNumber(label.packageId);
const messageOf = (error: unknown) => error instanceof Error ? error.message : '请稍后重试';

export default function InternalLabelsScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const [account, setAccount] = useState(() => ERP_ACCOUNTS.find(isErpAccountAvailable) ?? ERP_ACCOUNTS[0]);
  const [request, setRequest] = useState({ search: '', page: 1, delay: 0 });
  const { search, page } = request;
  const [data, setData] = useState(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<InternalLabelPackage | null>(null);
  const [quantity, setQuantity] = useState('');
  const [quantityError, setQuantityError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const active = useRef(false);
  const quantityRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<ManagedInternalLabel>>(null);
  const scrollOffset = useRef(0);
  const pendingReveal = useRef<string | null>(null);
  const actionsRef = useRef<View>(null);
  const selectedSummaryRef = useRef<View>(null);

  useFocusEffect(useCallback(() => {
    active.current = true;
    setBusy(working.current);
    return () => { active.current = false; };
  }, []));

  useFocusEffect(useCallback(() => {
    let current = true;
    setSelected([]);
    pendingReveal.current = null;
    setExpandedId(null);
    setError('');
    setLoading(true);
    const load = async () => {
      try {
        const result = await getInternalLabelsPage(account.key, request.search, request.page);
        if (!current) return;
        if (request.page > result.totalPages) {
          setRequest({ ...request, page: result.totalPages, delay: 0 });
          return;
        }
        setData(result);
        listRef.current?.scrollToOffset({ offset: 0, animated: false });
      } catch (reason) {
        if (current) {
          setData(empty);
          setError(messageOf(reason));
        }
      } finally {
        if (current) setLoading(false);
      }
    };
    const timer = setTimeout(() => { void load(); }, request.delay);
    return () => { current = false; clearTimeout(timer); };
  }, [account.key, request]));

  const run = async (operation: () => Promise<void>) => {
    if (working.current || !active.current) return;
    working.current = true;
    setBusy(true);
    try {
      await operation();
    } catch (reason) {
      if (active.current) alert.showError(messageOf(reason));
    } finally {
      working.current = false;
      if (active.current) {
        setBusy(false);
        setRequest(previous => ({ ...previous, delay: 0 }));
      }
    }
  };

  const remove = (labels: InternalLabelPackage[]) => {
    if (!labels.length) return;
    Keyboard.dismiss();
    const target = labels.length === 1 ? `${labels[0].inventoryCode} ${numberOf(labels[0])} · 数量 ${labels[0].quantity}\n${labels[0].packageId}`
      : `已选 ${labels.length} 张内部标签`;
    alert.showConfirm('删除内部标签？', `${account.name} · ${target}\n删除后原码立即作废，不能再扫码或补打。库存和单据不变。`,
      () => { void run(async () => {
        await voidInternalLabels(account.key, labels);
        void feedbackDeleted();
        if (active.current) alert.showToast(`已删除 ${labels.length} 张标签`, 'success');
      }); }, true, '确认删除');
  };

  const print = (label: InternalLabelPackage, corrected?: number) => run(async () => {
    const task = corrected === undefined
      ? await prepareManagedReprint(label)
      : await applyLabelQuantityCorrection(createInternalLabelReprintTask(label), corrected, account.key);
    const result = await submitLabelReprint(task);
    const ok = result.status === 'submitted';
    void feedbackPrintResult(printOutcome(result));
    if (!active.current) return;
    if (!ok) {
      alert.showAlert('请核对打印任务', (result.lastError || '尚未收到打印回执') + '\n请到「标签打印 → …」核对原任务。');
    } else if (corrected !== undefined) {
      alert.showAlert('请确认换贴', '已提交两张新标签。请核对出纸并换下旧标签，再到「标签打印 → 最近标签任务」确认换贴。');
    } else {
      alert.showToast(`${numberOf(label)} 已提交补打 1 张`, 'success');
    }
  });

  const confirmQuantity = () => {
    if (!editing || working.current) return;
    try {
      const next = parseLabelCorrectionQuantity(quantity);
      if (next === editing.quantity) return setQuantityError('数量未变，原样打印请用补打');
      Keyboard.dismiss();
      setEditing(null);
      void print(editing, next);
    } catch (reason) { setQuantityError(messageOf(reason)); }
  };

  const changeSearch = (text: string) => {
    setRequest({ search: text.replace(/[\r\n]+$/, ''), page: 1, delay: text ? 220 : 0 });
  };
  const submit = () => { Keyboard.dismiss(); setRequest(previous => ({ ...previous, page: 1, delay: 0 })); };
  const available = data.items.filter(item => !item.deleteBlock).map(item => item.label);
  const checked = available.filter(label => selected.includes(label.packageId));
  const showBatchBar = checked.length > 0;
  const all = available.length > 0 && checked.length === available.length;
  const locked = loading || busy;
  const button = styles.toolButtonWrap;

  // Expansion adds the buttons and any restriction below them. The first check also shrinks the viewport.
  // Scroll just enough to keep the tapped row visible, unless the user moved on.
  const revealInList = (id: string, target: typeof actionsRef) => {
    const viewport = listRef.current?.getNativeScrollRef();
    const view = target.current;
    if (!viewport || !('measureInWindow' in viewport) || !view || pendingReveal.current !== id) return;
    viewport.measureInWindow((_x, top, _width, height) => {
      if (!height || target.current !== view) return;
      view.measureInWindow((_left, y, _w, rowHeight) => {
        if (!active.current || !rowHeight || pendingReveal.current !== id || target.current !== view) return;
        pendingReveal.current = null;
        const overflow = y + rowHeight - (top + height);
        // Keep the actions reachable even if a long reason exceeds the available height.
        const shift = Math.min(overflow + 6, y - top);
        if (overflow > 0 && shift > 0) {
          listRef.current?.scrollToOffset({ offset: scrollOffset.current + shift, animated: false });
        }
      });
    });
  };

  const renderItem = ({ item }: { item: ManagedInternalLabel }) => {
    const { label, printBlock, deleteBlock } = item;
    const id = label.packageId;
    const short = numberOf(label);
    const chosen = selected.includes(id);
    const expanded = expandedId === id;
    const description = [label.specification, label.inventoryName].filter(Boolean).join(' · ');
    return (
      <View style={[styles.bindingCard, chosen && { borderColor: theme.primary }]}>
        <View style={local.row} ref={chosen && selected.length === 1 ? selectedSummaryRef : undefined} collapsable={false}>
          <AppPressable accessibilityRole="checkbox" accessibilityLabel={`选择 ${short}`}
            accessibilityHint={deleteBlock || '勾选后可批量删除'}
            aria-checked={chosen} aria-disabled={locked || !!deleteBlock}
            accessibilityState={{ checked: chosen, disabled: locked || !!deleteBlock }}
            style={local.touch} disabled={locked || !!deleteBlock}
            onPress={() => {
              Keyboard.dismiss();
              pendingReveal.current = selected.length === 0 ? id : null;
              setSelected(previous => previous.includes(id) ? previous.filter(key => key !== id) : [...previous, id]);
            }}>
            {deleteBlock ? <AppIcon name="lock" size={16} color={theme.textMuted} /> : (
              <View style={[local.box, { borderColor: theme.primary,
                backgroundColor: chosen ? theme.primary : theme.backgroundTertiary }]}>
                {chosen && <AppIcon name="check" color={theme.buttonPrimaryText} size={16} />}
              </View>
            )}
          </AppPressable>
          <AppPressable style={[styles.bindingHeaderRow, local.summary]} feedback="none"
            accessibilityRole="button" aria-expanded={expanded} accessibilityState={{ expanded, disabled: locked }}
            accessibilityLabel={`${expanded ? '收起' : '展开'} ${short}，${label.inventoryCode}，${description}，数量 ${label.quantity}`}
            accessibilityHint={printBlock || deleteBlock || undefined}
            disabled={locked} onPress={() => {
              Keyboard.dismiss();
              pendingReveal.current = expanded ? null : id;
              setExpandedId(previous => previous === id ? null : id);
            }}>
            <View style={button}>
              <Text style={[styles.bindingModel, local.code]} numberOfLines={expanded ? undefined : 1}>
                {label.inventoryCode}
              </Text>
              <Text style={styles.emptyDesc} numberOfLines={expanded ? undefined : 1}>{description}</Text>
            </View>
            <View style={local.number}>
              <View style={local.shortNumber}>
                {!!printBlock && <AppIcon name="alert-circle" size={14} color={theme.warning} />}
                <Text style={[styles.emptyTitle, local.numberText, { color: theme.primary }]}>{short}</Text>
              </View>
              <Text style={styles.bindingMetaLabel}>数量 {label.quantity}</Text>
            </View>
            <MotionChevron expanded={expanded} collapsed="down" size={16} color={theme.textMuted} />
          </AppPressable>
        </View>
        {expanded && <MotionCollapse open={expanded} style={[styles.bindingExpandedContent, local.details]}>
          <View ref={actionsRef} collapsable={false} style={local.actionBlock} onLayout={() => revealInList(id, actionsRef)}>
            <View style={styles.toolRow}>
              <UiToolbarButton label="补打 1 张" accessibilityLabel={`补打 ${short} 一张`} compact primary containerStyle={button}
                disabled={locked || !!printBlock} onPress={() => { Keyboard.dismiss(); void print(label); }} />
              <UiToolbarButton label="改量" accessibilityLabel={`修改 ${short} 数量`} compact containerStyle={button}
                disabled={locked || !!printBlock} onPress={() => { setQuantity(''); setQuantityError(''); setEditing(label); }} />
              <UiToolbarButton label="删除" accessibilityLabel={`删除 ${short}`} compact danger containerStyle={button}
                disabled={locked || !!deleteBlock} onPress={() => remove([label])} />
            </View>
            {!!(printBlock || deleteBlock) && <Text style={[styles.emptyDesc, { color: theme.warning }]}>
              {[printBlock, deleteBlock && deleteBlock !== printBlock ? deleteBlock + '，不可删除' : ''].filter(Boolean).join(' · ')}
            </Text>}
          </View>
          <Text style={styles.emptyDesc}>{label.warehouseName} · {item.createdAt ? formatDateTime(item.createdAt) : '创建时间未记录'}</Text>
          <Text selectable style={styles.emptyDesc}>{id} · V{label.revision}</Text>
        </MotionCollapse>}
      </View>
    );
  };

  return (
    <Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={[styles.container, local.stack]}>
        <UiSearchInput value={search} editable={!busy} onChangeText={changeSearch} onSubmitEditing={submit}
          active={!!search} containerStyle={styles.searchBar} autoCorrect={false} autoCapitalize="none"
          accessibilityLabel="搜索内部标签" placeholder="型号/编码/包号/扫码" returnKeyType="search"
          leftElement={<AppPressable style={styles.backButton} accessibilityLabel="返回上一页" onPress={() => router.back()}>
            <AppIcon name="arrow-left" size={18} color={theme.textPrimary} />
          </AppPressable>}
          rightElement={<AppPressable style={styles.searchSubmitPill} disabled={busy} accessibilityLabel="搜索" onPress={submit}>
            <Text style={styles.searchSubmitPillText}>搜索</Text>
          </AppPressable>} />
        <View style={local.accountRow}>
          <AppPressable accessibilityRole="button" accessibilityLabel={all ? '取消全选' : '全选本页'}
            accessibilityHint="仅限本页可删除的标签" style={local.touch}
            disabled={locked || !available.length} onPress={() => {
              Keyboard.dismiss();
              pendingReveal.current = null;
              setSelected(all ? [] : available.map(label => label.packageId));
            }}>
            <Text numberOfLines={1} adjustsFontSizeToFit
              style={[Typography.dialogAction, { color: locked || !available.length ? theme.textMuted : theme.primary }]}>
              {all ? '取消' : '全选'}
            </Text>
          </AppPressable>
          <View style={button}>
            <WarehouseAccountRow inline selected={account} busy={busy} onChange={next => {
              if (next.key === account.key) return;
              notifyAccountSwitch(alert.showToast, next);
              if (!isErpAccountAvailable(next)) return;
              setAccount(next);
              changeSearch('');
              Keyboard.dismiss();
            }} />
          </View>
        </View>
        <FlatList ref={listRef} style={local.list} data={loading ? [] : data.items} renderItem={renderItem} removeClippedSubviews={false}
          onScroll={event => { scrollOffset.current = event.nativeEvent.contentOffset.y; }}
          onScrollBeginDrag={() => { pendingReveal.current = null; }}
          keyExtractor={item => item.label.packageId} keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.scrollContent} keyboardDismissMode="on-drag"
          ListEmptyComponent={<View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>{loading ? '正在查询…' : error || (search ? '未找到匹配的标签' : '当前账套暂无内部标签')}</Text>
          </View>}
          ListFooterComponent={!loading && data.total > 0 ? <UiPagination page={page} compact totalPages={data.totalPages}
            totalCount={data.total} onPageChange={next => setRequest({ search, page: next, delay: 0 })} loading={locked} /> : null} />
        {showBatchBar && <View testID="internal-label-batch-actions" style={[styles.toolRow, local.batchBar]} onLayout={() => {
          if (checked.length !== 1) return;
          const id = checked[0].packageId;
          revealInList(id, expandedId === id ? actionsRef : selectedSummaryRef);
        }}>
          <UiToolbarButton label="取消选择" compact containerStyle={button}
            disabled={locked} onPress={() => { pendingReveal.current = null; setSelected([]); }} />
          <UiToolbarButton label={busy ? '处理中' : `批量删除 (${checked.length})`} compact danger containerStyle={button}
            disabled={locked} onPress={() => remove(checked)} />
        </View>}
      </View>
      <AppModal transparent visible={!!editing} initialFocusRef={quantityRef} animationType="fade" onRequestClose={() => setEditing(null)}>
        {editing && (
          <LabelQuantityCard compact overlayStyle={styles.modalOverlay} onClose={() => setEditing(null)}
            footer={<View style={styles.toolRow}>
              <UiToolbarButton label="取消" containerStyle={button} onPress={() => setEditing(null)} />
              <UiToolbarButton label="确认打印" primary containerStyle={button} onPress={confirmQuantity} />
            </View>}>
            {keyboardOpen => <View style={local.stack}>
              <Text style={styles.emptyDesc}>原数量 {editing.quantity}</Text>
              <IntegerInput ref={quantityRef} value={quantity} placeholder="请输入正确数量" accessibilityLabel="正确数量"
                onChangeText={text => { setQuantity(text); setQuantityError(''); }} returnKeyType="done" onSubmitEditing={Keyboard.dismiss} />
              <Text style={styles.emptyTitle} numberOfLines={keyboardOpen ? 1 : undefined} ellipsizeMode="middle">
                {editing.inventoryCode} · {numberOf(editing)}
              </Text>
              {!!quantityError && <Text style={{ color: theme.error }}>{quantityError}</Text>}
              <Text style={styles.emptyDesc}>只改标签，不改库存和单据。包号不变，换贴后到「标签打印」确认。</Text>
            </View>}
          </LabelQuantityCard>
        )}
      </AppModal>
      {alert.AlertComponent}
    </Screen>
  );
}

// Screen already reserves the system navigation area. Match the list gap on both sides of the actions.
const actionGap = 8;
const local = StyleSheet.create({
  stack: { gap: actionGap },
  list: { flex: 1, minHeight: 0 },
  batchBar: { flexShrink: 0, marginBottom: actionGap },
  accountRow: { flexDirection: 'row', alignItems: 'center' },
  row: { flexDirection: 'row' },
  summary: { flex: 1, minWidth: 0, minHeight: 56, paddingLeft: 0, paddingVertical: 6, gap: 6 },
  details: { paddingTop: 4 },
  actionBlock: { gap: Spacing.xs },
  code: { flex: 0 },
  touch: { minHeight: MIN_TOUCH_TARGET, width: MIN_TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  box: { width: 21, height: 21, borderWidth: 1.5, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  number: { alignItems: 'flex-end', maxWidth: '46%' },
  shortNumber: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  numberText: { marginTop: 0, fontWeight: '800' },
});
