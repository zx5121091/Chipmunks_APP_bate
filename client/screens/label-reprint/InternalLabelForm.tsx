import { useEffect, useRef, useState } from 'react';
import { Keyboard, ScrollView, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { MotionChevron } from '@/components/AppMotion';
import { AppPressable } from '@/components/AppPressable';
import { IntegerInput } from '@/components/IntegerInput';
import { RelabelKeyboardInsets } from '@/components/RelabelKeyboardInsets';
import { UiToolbarButton } from '@/components/UiRedesign';
import { WarehouseChoice } from '@/components/WarehouseChoice';
import { WarehouseScanInput } from '@/components/WarehouseScanInput';
import { notifyAccountSwitch } from '@/components/WarehouseWorkPanel';
import { APP_MODAL_STABLE_LIST_MAX_HEIGHT } from '@/constants/modal';
import { Spacing } from '@/constants/theme';
import { ERP_ACCOUNTS, isErpAccountAvailable, type ErpAccountKey } from '@/utils/erpAccounts';
import { feedbackPrintResult, feedbackQueryFailed } from '@/utils/feedback';
import { findExistingInternalLabelPackage, queryInternalLabelStock, type InternalLabelStock } from '@/utils/internalLabels';
import { selectExistingTextOnFocus } from '@/utils/textInputSelection';
import { useToast } from '@/utils/toast';
import type { createStyles } from './styles';
import { calculateAllocation, type PackageRow } from './internalLabelAllocation';

type Props = {
  styles: ReturnType<typeof createStyles>;
  overlayPadding: ViewStyle;
  modalHeight: number;
  accountKey: ErpAccountKey;
  onAccountChange: (accountKey: ErpAccountKey) => void;
  onClose: () => void;
  onPrint: (stock: InternalLabelStock, quantities: number[], allowExistingStock: boolean) => Promise<string | undefined>;
};

function hasUsableQuantity(stock: InternalLabelStock | null) {
  return stock !== null && Number.isSafeInteger(stock.quantity) && stock.quantity > 0;
}

export function InternalLabelForm({ styles, overlayPadding, modalHeight, accountKey, onAccountChange, onClose, onPrint }: Props) {
  const { fontScale } = useWindowDimensions();
  const { showToast, ToastContainer } = useToast({ bottom: Spacing.sm });
  const [inventoryCode, setInventoryCode] = useState('');
  const [lastReceipt, setLastReceipt] = useState('');
  const [scannerReady, setScannerReady] = useState(false);
  const [manualEntry, setManualEntry] = useState(false);
  const [stock, setStock] = useState<InternalLabelStock | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [packages, setPackages] = useState<PackageRow[]>([]);
  const [querying, setQuerying] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const formScroll = useRef<ScrollView>(null);
  const selectingQuantity = useRef(false);
  const revealAddedGroup = useRef(false);
  const mountedRef = useRef(true);
  const queryingRef = useRef(false);
  const printingRef = useRef(false);
  const rowIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const allocation = calculateAllocation(packages, stock?.quantity ?? 0);
  const stockValid = hasUsableQuantity(stock);
  const canPrint = allocation.ready;
  const accountName = ERP_ACCOUNTS.find(account => account.key === accountKey)?.name;
  const stockInfo = `${accountName} · 现存 ${stock && Number.isFinite(stock.quantity) ? stock.quantity : '—'}`;
  const busy = querying || printing;
  const largeText = fontScale > 1.15;
  // Give the longer explicit override a full row instead of shrinking its label.
  const stackFooterActions = existing || (largeText && !keyboardOverlap);
  const footerActionStyle = [styles.correctionAction, stackFooterActions && styles.stackedCorrectionAction];
  const frameHeight = viewportHeight ?? APP_MODAL_STABLE_LIST_MAX_HEIGHT;
  const cardMaxHeight = Math.min(modalHeight, Math.max(0, frameHeight - keyboardOverlap));
  // Keep stock, inputs and "加一组" in place through the D6's typical 310–330 dp keyboard viewport.
  const shortWindow = cardMaxHeight < 305 || (largeText && (keyboardOverlap > 0 || cardMaxHeight < 420));
  const compactEntry = stockValid && keyboardOverlap > 0 && shortWindow;
  const compactFooter = stockValid && keyboardOverlap > 0 && !shortWindow && !existing;
  const compactNotice = existing && (cardMaxHeight < 460 || largeText);
  // In very short windows even the pinned controls can crowd out the focused input.
  const scrollActions = Math.min(modalHeight, frameHeight) < 320 || cardMaxHeight < (largeText ? 260 : 240);

  function resetConfirmation() {
    setExisting(false);
    setError('');
  }

  function selectStock(value: InternalLabelStock | null) {
    selectingQuantity.current = !!value;
    revealAddedGroup.current = false;
    setStock(value);
    setDetailsOpen(false);
    setPackages(value ? [{ id: ++rowIdRef.current, quantity: '', count: '1' }] : []);
    resetConfirmation();
  }

  function editPackage(id: number, changes: Partial<Pick<PackageRow, 'quantity' | 'count'>>) {
    if (printingRef.current) return;
    setPackages(current => current.map(row => row.id === id ? { ...row, ...changes } : row));
    resetConfirmation();
  }

  function addGroup() {
    if (printingRef.current) return;
    const item = { id: ++rowIdRef.current, quantity: '', count: '1' };
    revealAddedGroup.current = true;
    setPackages(current => [...current, item]);
    resetConfirmation();
  }

  function removeGroup(id: number) {
    if (printingRef.current) return;
    revealAddedGroup.current = false;
    setPackages(current => current.length > 1 ? current.filter(row => row.id !== id) : current);
    resetConfirmation();
  }

  function clearQuery() {
    selectStock(null);
    setLastReceipt('');
  }

  async function readStock(code: string) {
    const result = await queryInternalLabelStock(accountKey, code);
    if (result.length > 1) throw new Error('ERP 主仓现存量不唯一，无法确认建标数量');
    if (!result.length) throw new Error('该存货编码没有可用的主仓现存量记录');
    return result[0];
  }

  async function query(code: string) {
    const requestedCode = code.trim();
    if (!scannerReady || selectingQuantity.current || !requestedCode || queryingRef.current || printingRef.current) return;
    queryingRef.current = true;
    setQuerying(true);
    setInventoryCode(requestedCode);
    clearQuery();
    try {
      const result = await readStock(requestedCode);
      if (!mountedRef.current) return;
      if (!hasUsableQuantity(result)) Keyboard.dismiss();
      selectStock(result);
    } catch (cause) {
      if (mountedRef.current) {
        Keyboard.dismiss();
        setError(cause instanceof Error ? cause.message : '查询 ERP 现存量失败');
        void feedbackQueryFailed();
      }
    } finally {
      queryingRef.current = false;
      if (mountedRef.current) {
        setManualEntry(false);
        setQuerying(false);
      }
    }
  }

  async function print() {
    if (!stock || !canPrint || queryingRef.current || printingRef.current) return;
    Keyboard.dismiss();
    printingRef.current = true;
    setPrinting(true);
    setError('');
    try {
      if (!existing && await findExistingInternalLabelPackage(stock)) {
        if (mountedRef.current) setExisting(true);
        return;
      }
      if (!mountedRef.current) return;
      const current = await readStock(stock.inventoryCode);
      if (!mountedRef.current) return;
      if (current.accountKey !== stock.accountKey || current.inventoryCode !== stock.inventoryCode ||
          current.warehouseCode !== stock.warehouseCode || current.inventoryName !== stock.inventoryName ||
          current.specification !== stock.specification || current.warehouseName !== stock.warehouseName ||
          current.quantity !== stock.quantity) {
        setStock(current);
        setDetailsOpen(true);
        setExisting(false);
        setError('ERP 库存或物料信息已变化，请核对当前信息和分配数量后再打印');
        return;
      }
      const receipt = await onPrint(current, allocation.quantities(), existing);
      if (mountedRef.current && receipt) {
        setInventoryCode('');
        setManualEntry(false);
        selectStock(null);
        setLastReceipt(receipt);
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : '内部标签建标失败');
        void feedbackPrintResult('failed');
      }
    } finally {
      printingRef.current = false;
      if (mountedRef.current) setPrinting(false);
    }
  }

  const close = () => {
    if (!printingRef.current) {
      Keyboard.dismiss();
      onClose();
    }
  };

  const lookup = (
    <>
      <Text style={styles.formLabel}>ERP 账套</Text>
      <View style={styles.accountsRow}>
        {ERP_ACCOUNTS.map((account) => <WarehouseChoice key={account.key} role="radio" label={account.name}
          selected={accountKey === account.key} busy={busy} disabled={!isErpAccountAvailable(account)} onPress={() => {
            if (account.key === accountKey || queryingRef.current || printingRef.current) return;
            Keyboard.dismiss();
            setManualEntry(false);
            onAccountChange(account.key);
            clearQuery();
            notifyAccountSwitch(showToast, account);
          }} />)}
      </View>
      <Text style={styles.formLabel}>存货编码</Text>
      {/* Keep the manual input focused until the numeric input takes over. The query guard rejects late edits/submits. */}
      <WarehouseScanInput key={manualEntry ? 'manual' : 'scan'} value={inventoryCode}
        accessibilityLabel="存货编码" placeholder="扫描或输入存货编码" active focusInModal
        autoFocus={scannerReady} editable={scannerReady && !printing && (!querying || manualEntry)}
        showSoftInputOnFocus={manualEntry} autoCapitalize="none" returnKeyType="search"
        {...(manualEntry ? selectExistingTextOnFocus(inventoryCode) : { selectTextOnFocus: true })}
        containerProps={{ style: styles.internalScanner }}
        actionLabel="查询 ERP 现存量" actionIcon="search" actionLoading={querying}
        actionDisabled={!scannerReady || busy || !inventoryCode.trim()}
        onActionPress={() => { void query(inventoryCode); }}
        onPressIn={() => { if (scannerReady && !busy) setManualEntry(true); }}
        onChangeText={(value) => {
          if (!scannerReady || selectingQuantity.current || queryingRef.current || printingRef.current) return;
          setInventoryCode(value);
          setLastReceipt('');
          setError('');
        }}
        onSubmitEditing={(event) => { void query(event.nativeEvent.text); }} />
    </>
  );

  const inlineAction = {
    compact: true, fitContent: true, disabled: busy,
    containerStyle: styles.packageActionSlot, style: styles.packageAction,
  };
  const changeStock = (
    <UiToolbarButton {...inlineAction} label="换物料" onPress={() => {
      Keyboard.dismiss();
      setManualEntry(false);
      clearQuery();
    }} />
  );
  const summary = stock && (
    <View testID="internal-label-stock-summary" style={styles.labelSummary}>
      <View style={styles.packageRow}>
        <AppPressable style={styles.stockInfo} accessibilityRole="button" disabled={busy}
          accessibilityLabel={detailsOpen ? '收起物料信息' : '展开物料信息'} accessibilityState={{ expanded: detailsOpen }}
          onPress={() => { Keyboard.dismiss(); setDetailsOpen(value => !value); }}>
          <View style={styles.packageQuantity}>
            <Text style={styles.model} numberOfLines={detailsOpen ? undefined : 1}>{stock.inventoryCode}</Text>
            <Text style={styles.quantity}>{stockInfo}</Text>
          </View>
          <MotionChevron expanded={detailsOpen} collapsed="down" size={16} color={styles.detail.color} />
        </AppPressable>
        {changeStock}
      </View>
      {detailsOpen && <View style={styles.labelSummary}>
        <Text style={styles.detail}>实际仓库：{stock.warehouseName}</Text>
        <Text style={styles.detail}>存货名称：{stock.inventoryName || '—'}</Text>
        <Text style={styles.detail}>规格型号：{stock.specification || '—'}</Text>
      </View>}
      {!stockValid && <Text style={styles.correctionError}>该仓库的 ERP 现存量须为大于 0 的整数才能建标。</Text>}
    </View>
  );

  const groups = stock && stockValid && packages.map((item, index) => {
    const prefix = index ? `第 ${index + 1} 组` : '';
    const input = {
      editable: !busy, selectTextOnFocus: true, returnKeyType: 'done' as const, onSubmitEditing: Keyboard.dismiss,
      onFocus: () => {
        if (existing) setExisting(false);
        if (detailsOpen) setDetailsOpen(false);
      },
    };
    return (
      <View key={item.id} style={styles.groupRow}>
        <View style={[styles.labelSummary, styles.packageQuantity]}>
          <Text style={styles.formLabel}>每张数量</Text>
          <IntegerInput {...input} value={item.quantity} accessibilityLabel={prefix + '每张数量'} placeholder="请输入"
            autoFocus={index === packages.length - 1} onChangeText={quantity => editPackage(item.id, { quantity })} />
        </View>
        <Text style={styles.multiply}>×</Text>
        <View style={[styles.labelSummary, styles.groupCount]}>
          <Text style={styles.formLabel}>张数</Text>
          <IntegerInput {...input} value={item.count ?? '1'} accessibilityLabel={prefix + '张数'}
            onChangeText={count => editPackage(item.id, { count })} />
        </View>
        {packages.length > 1 ? (
          <UiToolbarButton label="移除" accessibilityLabel={`移除第 ${index + 1} 组`} compact disabled={busy}
            containerStyle={styles.packageRemoveContainer} style={styles.packageRemove}
            onPress={() => removeGroup(item.id)} />
        ) : (
          <UiToolbarButton compact label="全部" disabled={busy || allocation.groups[0].count !== 1}
            containerStyle={styles.packageRemoveContainer} style={styles.packageRemove}
            onPress={() => {
              Keyboard.dismiss();
              editPackage(item.id, { quantity: String(stock.quantity) });
            }} />
        )}
      </View>
    );
  });

  const addGroupButton = stockValid && !existing && (
    <UiToolbarButton {...inlineAction} label="加一组" icon="plus" onPress={addGroup} />
  );
  const total = allocation.error || (canPrint ? `合计 ${allocation.total} PCS · ${allocation.packCount} 张`
    : packages.some(row => !row.count) ? '请输入张数' : '请输入每张数量');
  const footer = !stock && keyboardOverlap > 0 ? (
    <UiToolbarButton label="完成输入" onPress={Keyboard.dismiss} style={styles.boundedAction} />
  ) : (
    <View style={styles.labelSummary}>
      {stockValid && <View style={styles.packageRow}>
        <Text accessibilityLiveRegion="polite" style={[styles.packageQuantity, allocation.error ? styles.correctionError : styles.quantity]}>
          {total}
        </Text>
        {!shortWindow && addGroupButton}
      </View>}
      {error ? <Text accessibilityLiveRegion="polite" style={styles.correctionError}>{error}</Text>
        : existing && <Text accessibilityRole="alert" accessibilityLiveRegion="polite"
          style={[styles.existingLabelNotice, compactNotice && styles.compactLabelNotice]}>
          {'其他包装可以继续建标。\n已贴好的标签不用重打。'}
        </Text>}
      {stockValid ? <View style={[styles.correctionActions, stackFooterActions && styles.stackedCorrectionActions]}>
        <UiToolbarButton label="取消" disabled={printing} onPress={close}
          containerStyle={footerActionStyle} style={styles.boundedAction} />
        <UiToolbarButton label={existing ? '确认另建并打印' : '确认打印'} icon="printer" primary loading={printing}
          disabled={busy || !canPrint} onPress={() => { void print(); }}
          containerStyle={footerActionStyle} style={styles.boundedAction} />
      </View> : <UiToolbarButton label="取消" onPress={close} style={styles.boundedAction} />}
    </View>
  );

  return (
    <AppModal transparent visible animationType="fade" onShow={() => setScannerReady(true)}
      onRequestClose={() => keyboardOverlap > 0 ? Keyboard.dismiss() : close()}>
      <View testID="internal-label-overlay" style={[styles.modalOverlay, overlayPadding]}>
        {/* Keep the top edge and IME probe fixed. Only the card's lower edge follows the keyboard. */}
        <View style={[styles.modalViewport, styles.internalLabelViewport]} testID="internal-label-viewport" onLayout={({ nativeEvent }) => {
          setViewportHeight(nativeEvent.layout.height);
        }}>
          <AppModalCard title={compactEntry && stock ? stock.inventoryCode : '新建内部标签'}
            subtitle={compactEntry ? stockInfo : lastReceipt || undefined} compactHeader size="list"
            stableListHeight={largeText ? 'available' : true} stretchBody scrollMode="body"
            compactFooter={compactFooter}
            bodyStyle={stock ? [styles.quantityBody, !largeText && !compactEntry && styles.stockBody] : styles.modalBody}
            style={{ maxHeight: cardMaxHeight }} onClose={close} closeDisabled={printing} footer={scrollActions ? null : footer}>
            {/* A fresh scroll view for each step drops the previous offset and the scanner's native focus. */}
            <ScrollView key={stock ? 'quantity' : 'lookup'} ref={formScroll} style={styles.taskScroll}
              contentContainerStyle={stock ? styles.quantityContent : styles.correctionContent}
              testID="internal-label-form" keyboardShouldPersistTaps="handled" scrollEnabled
              showsVerticalScrollIndicator keyboardDismissMode="none"
              onScrollBeginDrag={() => { revealAddedGroup.current = false; }}
              onContentSizeChange={() => {
                if (stock && revealAddedGroup.current) {
                  revealAddedGroup.current = false;
                  // Short windows place secondary actions after the inputs. Let native focus reveal the new input there.
                  if (!shortWindow && !scrollActions) formScroll.current?.scrollToEnd({ animated: false });
                }
              }}>
              {stock ? <>
                {!compactEntry && summary}
                {groups}
                {/* The optional description must not move the numeric inputs when the keyboard or notice changes. */}
                {!detailsOpen && !keyboardOverlap && !compactNotice && <Text style={styles.detail} numberOfLines={1}>
                  {[stock.inventoryName, stock.specification].filter(Boolean).join(' · ')}
                </Text>}
                {shortWindow && !existing && <View style={[styles.packageRow, compactEntry && styles.compactGroupActions]}>
                  {compactEntry && changeStock}
                  {addGroupButton}
                </View>}
              </> : lookup}
              {scrollActions && footer}
            </ScrollView>
            <ToastContainer />
          </AppModalCard>
          <RelabelKeyboardInsets onChange={setKeyboardOverlap} />
        </View>
      </View>
    </AppModal>
  );
}
