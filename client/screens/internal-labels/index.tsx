import { useCallback, useRef, useState } from 'react';
import { FlatList, Keyboard, StyleSheet, Text, View, type TextInput } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AppIcon } from '@/components/AppIcon';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppPressable } from '@/components/AppPressable';
import { useCustomAlert } from '@/components/CustomAlert';
import { IntegerInput } from '@/components/IntegerInput';
import { Screen } from '@/components/Screen';
import { UiPagination } from '@/components/UiPagination';
import { UiToolbarButton } from '@/components/UiRedesign';
import { UiSearchInput } from '@/components/UiSearchInput';
import { notifyAccountSwitch, WarehouseAccountRow } from '@/components/WarehouseWorkPanel';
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
  const [editing, setEditing] = useState<InternalLabelPackage | null>(null);
  const [quantity, setQuantity] = useState('');
  const [quantityError, setQuantityError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const active = useRef(false);
  const quantityRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<ManagedInternalLabel>>(null);

  useFocusEffect(useCallback(() => {
    active.current = true;
    setBusy(working.current);
    return () => { active.current = false; };
  }, []));

  useFocusEffect(useCallback(() => {
    let current = true;
    setSelected([]);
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
  const all = available.length > 0 && checked.length === available.length;
  const locked = loading || busy;
  const button = styles.toolButtonWrap;
  const renderItem = ({ item }: { item: ManagedInternalLabel }) => {
    const { label, printBlock, deleteBlock } = item;
    const id = label.packageId;
    const short = numberOf(label);
    const chosen = selected.includes(id);
    return (
      <View style={[styles.bindingCard, chosen && { borderColor: theme.primary }]}>
        <View style={styles.bindingHeaderRow}>
          <AppPressable accessibilityRole="checkbox" accessibilityLabel={`选择 ${short}`}
            accessibilityState={{ checked: chosen, disabled: locked || !!deleteBlock }}
            style={local.touch} disabled={locked || !!deleteBlock}
            onPress={() => setSelected(previous => previous.includes(id) ? previous.filter(key => key !== id) : [...previous, id])}>
            <View style={[local.box, { borderColor: deleteBlock ? theme.border : theme.primary,
              backgroundColor: chosen ? theme.primary : theme.backgroundTertiary }]}>
              {chosen && <AppIcon name="check" color={theme.buttonPrimaryText} size={16} />}
            </View>
          </AppPressable>
          <View style={button}>
            <Text style={[styles.bindingModel, { flex: 0 }]}>{label.inventoryCode}</Text>
            <Text style={styles.bindingMetaLabel}>{label.inventoryName} · {label.specification || '未记录规格'}</Text>
          </View>
          <View style={local.number}>
            <Text style={[styles.emptyTitle, local.numberText, { color: theme.primary }]}>{short}</Text>
            <Text style={styles.bindingMetaLabel}>数量 {label.quantity}</Text>
          </View>
        </View>
        <View style={styles.bindingExpandedContent}>
          <Text selectable style={styles.emptyDesc}>{id} · V{label.revision}</Text>
          <Text style={styles.emptyDesc}>{label.warehouseName} · {item.createdAt ? formatDateTime(item.createdAt) : '创建时间未记录'}</Text>
          {!!(printBlock || deleteBlock) && <Text style={[styles.emptyDesc, { color: theme.warning }]}>
            {[printBlock, deleteBlock && deleteBlock !== printBlock ? deleteBlock + '，不可删除' : ''].filter(Boolean).join(' · ')}
          </Text>}
          <View style={styles.toolRow}>
            <UiToolbarButton label="补打 1 张" accessibilityLabel={`补打 ${short} 一张`} compact primary containerStyle={button}
              disabled={locked || !!printBlock} onPress={() => { Keyboard.dismiss(); void print(label); }} />
            <UiToolbarButton label="改量" accessibilityLabel={`修改 ${short} 数量`} compact containerStyle={button}
              disabled={locked || !!printBlock} onPress={() => { setQuantity(''); setQuantityError(''); setEditing(label); }} />
            <UiToolbarButton label="删除" accessibilityLabel={`删除 ${short}`} compact danger containerStyle={button}
              disabled={locked || !!deleteBlock} onPress={() => remove([label])} />
          </View>
        </View>
      </View>
    );
  };

  return (
    <Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={[styles.container, local.stack]}>
        <UiSearchInput value={search} editable={!busy} onChangeText={changeSearch} onSubmitEditing={submit}
          active={!!search} containerStyle={styles.searchBar} autoCorrect={false} autoCapitalize="none"
          accessibilityLabel="搜索内部标签" placeholder="型号、编码、包号或扫码" returnKeyType="search"
          leftElement={<AppPressable style={styles.backButton} accessibilityLabel="返回上一页" onPress={() => router.back()}>
            <AppIcon name="arrow-left" size={18} color={theme.textPrimary} />
          </AppPressable>}
          rightElement={<AppPressable style={styles.searchSubmitPill} disabled={busy} accessibilityLabel="搜索" onPress={submit}>
            <Text style={styles.searchSubmitPillText}>搜索</Text>
          </AppPressable>} />
        <WarehouseAccountRow selected={account} busy={busy} onChange={next => {
          if (next.key === account.key) return;
          notifyAccountSwitch(alert.showToast, next);
          if (!isErpAccountAvailable(next)) return;
          setAccount(next);
          changeSearch('');
          Keyboard.dismiss();
        }} />
        <View style={styles.toolRow}>
          <UiToolbarButton label={all ? '取消全选' : '全选本页'} compact containerStyle={button}
            disabled={locked || !available.length} onPress={() => setSelected(all ? [] : available.map(label => label.packageId))} />
          <UiToolbarButton label={busy ? '处理中' : `批量删除 (${checked.length})`} compact danger containerStyle={button}
            disabled={locked || !checked.length} onPress={() => remove(checked)} />
        </View>
        <FlatList ref={listRef} data={loading ? [] : data.items} renderItem={renderItem}
          keyExtractor={item => item.label.packageId} keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.scrollContent} keyboardDismissMode="on-drag"
          ListEmptyComponent={<View style={styles.emptyState}>
            <Text style={styles.emptyTitle}>{loading ? '正在查询…' : error || (search ? '未找到匹配的标签' : '当前账套暂无内部标签')}</Text>
          </View>}
          ListFooterComponent={!loading && data.total > 0 ? <UiPagination page={page} compact totalPages={data.totalPages}
            totalCount={data.total} onPageChange={next => setRequest({ search, page: next, delay: 0 })} loading={locked} /> : null} />
      </View>
      <AppModal transparent visible={!!editing} initialFocusRef={quantityRef} animationType="fade" onRequestClose={() => setEditing(null)}>
        {editing && <AppModalViewport style={styles.modalOverlay}>
          <AppModalCard title="修改标签数量" subtitle="确认后打印两张相同标签" size="auto" onClose={() => setEditing(null)}
            footer={<View style={styles.toolRow}>
              <UiToolbarButton label="取消" containerStyle={button} onPress={() => setEditing(null)} />
              <UiToolbarButton label="确认打印" primary containerStyle={button} onPress={confirmQuantity} />
            </View>}>
            <View style={local.stack}>
              <Text style={styles.emptyTitle}>{editing.inventoryCode} · {numberOf(editing)}</Text>
              <Text style={styles.emptyDesc}>原数量 {editing.quantity} · 只改标签，不改库存和单据</Text>
              <IntegerInput ref={quantityRef} value={quantity} placeholder="请输入正确数量" accessibilityLabel="正确数量"
                onChangeText={text => { setQuantity(text); setQuantityError(''); }} returnKeyType="done" onSubmitEditing={Keyboard.dismiss} />
              {!!quantityError && <Text style={{ color: theme.error }}>{quantityError}</Text>}
              <Text style={styles.emptyDesc}>包号不变，换贴后到「标签打印」确认。</Text>
            </View>
          </AppModalCard>
        </AppModalViewport>}
      </AppModal>
      {alert.AlertComponent}
    </Screen>
  );
}

const local = StyleSheet.create({
  stack: { gap: 8 },
  touch: { minHeight: MIN_TOUCH_TARGET, width: MIN_TOUCH_TARGET, alignItems: 'center', justifyContent: 'center' },
  box: { width: 21, height: 21, borderWidth: 1.5, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  number: { alignItems: 'flex-end', maxWidth: '38%' },
  numberText: { marginTop: 0, fontWeight: '800' },
});
