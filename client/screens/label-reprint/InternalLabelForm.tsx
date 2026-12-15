import { useEffect, useRef, useState } from 'react';
import { Keyboard, ScrollView, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { WarehouseChoice } from '@/components/WarehouseChoice';
import { IntegerInput } from '@/components/IntegerInput';
import { UiToolbarButton } from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { notifyAccountSwitch } from '@/components/WarehouseWorkPanel';
import { Spacing } from '@/constants/theme';
import { ERP_ACCOUNTS, isErpAccountAvailable, type ErpAccountKey } from '@/utils/erpAccounts';
import { feedbackPrintResult, feedbackQueryFailed } from '@/utils/feedback';
import { findExistingInternalLabelPackage, queryInternalLabelStock, type InternalLabelStock } from '@/utils/internalLabels';
import { useToast } from '@/utils/toast';
import type { createStyles } from './styles';
import { RelabelKeyboardInsets } from './RelabelKeyboardInsets';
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

export function InternalLabelForm({ styles, overlayPadding, modalHeight, accountKey, onAccountChange, onClose, onPrint }: Props) {
  const { fontScale } = useWindowDimensions();
  const { showToast, ToastContainer } = useToast({ bottom: Spacing.sm });
  const [inventoryCode, setInventoryCode] = useState('');
  const [lastReceipt, setLastReceipt] = useState('');
  const [scannerReady, setScannerReady] = useState(false);
  const [inputMode, setInputMode] = useState<'scan' | 'manual' | 'quantity'>('scan');
  const manualEntry = inputMode === 'manual';
  const [stock, setStock] = useState<InternalLabelStock | null>(null);
  const [byPackage, setByPackage] = useState(false);
  const [singleQuantity, setSingleQuantity] = useState('');
  const [packages, setPackages] = useState<PackageRow[]>([{ id: 1, quantity: '' }]);
  const [querying, setQuerying] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState('');
  const [existing, setExisting] = useState(false);
  const [viewportHeight, setViewportHeight] = useState<number>();
  const [keyboardOverlap, setKeyboardOverlap] = useState(0);
  const formScroll = useRef<ScrollView>(null);
  const scannerRef = useRef<WarehouseScanInputHandle>(null);
  const revealAddedPackage = useRef(false);
  const mountedRef = useRef(true);
  const queryingRef = useRef(false);
  const printingRef = useRef(false);
  const rowIdRef = useRef(1);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const allocation = calculateAllocation(byPackage ? packages : [{ id: 0, quantity: singleQuantity }], stock?.quantity ?? 0);
  const stockValid = Number.isSafeInteger(stock?.quantity) && (stock?.quantity ?? 0) > 0;
  const canPrint = allocation.ready;
  const busy = querying || printing;
  // Give the longer explicit override a full row instead of shrinking its label.
  const stackFooterActions = existing || fontScale > 1.15;
  const footerActionStyle = [styles.correctionAction, stackFooterActions && styles.stackedCorrectionAction];
  const cardMaxHeight = Math.min(modalHeight, Math.max(0, (viewportHeight ?? modalHeight) - keyboardOverlap));

  function resetConfirmation() {
    setExisting(false);
    setError('');
  }

  function selectStock(value: InternalLabelStock | null) {
    revealAddedPackage.current = false;
    setStock(value);
    setByPackage(false);
    setSingleQuantity('');
    setPackages([{ id: ++rowIdRef.current, quantity: '' }]);
    resetConfirmation();
  }

  function chooseAllocationMode(multiple: boolean) {
    if (busy || byPackage === multiple) return;
    Keyboard.dismiss();
    revealAddedPackage.current = multiple && packages.length === 1 && !packages[0].quantity;
    setInputMode('scan');
    setByPackage(multiple);
    resetConfirmation();
  }

  function editPackage(id: number, changes: Partial<Pick<PackageRow, 'quantity' | 'count'>>) {
    setPackages(current => current.map(row => row.id === id ? { ...row, ...changes } : row));
    resetConfirmation();
  }

  function addPackage(batch: boolean) {
    if (printingRef.current) return;
    Keyboard.dismiss();
    const item: PackageRow = { id: ++rowIdRef.current, quantity: '', count: batch ? '' : undefined };
    revealAddedPackage.current = true;
    setPackages(current => {
      const last = current[current.length - 1];
      // Starting a batch uses the trailing empty placeholder, never a filled-in pack.
      return batch && last.count === undefined && !last.quantity
        ? [...current.slice(0, -1), item] : [...current, item];
    });
    resetConfirmation();
  }

  function removePackage(id: number) {
    if (printingRef.current) return;
    const empty = { id: ++rowIdRef.current, quantity: '' };
    setPackages(current => {
      const remaining = current.filter(row => row.id !== id);
      return remaining.length ? remaining : [empty];
    });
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
    if (!scannerReady || !requestedCode || queryingRef.current || printingRef.current) return;
    queryingRef.current = true;
    setQuerying(true);
    setInputMode('scan');
    setInventoryCode(requestedCode);
    clearQuery();
    Keyboard.dismiss();
    try {
      const result = await readStock(requestedCode);
      if (mountedRef.current) {
        selectStock(result);
        formScroll.current?.scrollTo({ y: 0, animated: false });
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(cause instanceof Error ? cause.message : '查询 ERP 现存量失败');
        void feedbackQueryFailed();
      }
    } finally {
      queryingRef.current = false;
      if (mountedRef.current) setQuerying(false);
    }
  }

  async function print() {
    if (!stock || !canPrint || queryingRef.current || printingRef.current) return;
    printingRef.current = true;
    setPrinting(true);
    setError('');
    try {
      if (!existing && await findExistingInternalLabelPackage(stock)) {
        Keyboard.dismiss();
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
        setExisting(false);
        setError('ERP 库存或物料信息已变化，请核对当前信息和分配数量后再打印');
        return;
      }
      const receipt = await onPrint(current, allocation.quantities(), existing);
      if (mountedRef.current && receipt) {
        scannerRef.current?.clear({ discardPendingSubmits: true });
        setInventoryCode('');
        setInputMode('scan');
        selectStock(null);
        setLastReceipt(receipt);
        formScroll.current?.scrollTo({ y: 0, animated: false });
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

  const footer = keyboardOverlap > 0 ? (
    <UiToolbarButton label="完成输入" onPress={Keyboard.dismiss} style={styles.boundedAction} />
  ) : (
    <View style={styles.labelSummary}>
      {existing && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.correctionError}>
        此仓库同编码已有内部标签。原包装请补打，确认是不同实物包装后再另建。
      </Text>}
      <View style={[styles.correctionActions, stackFooterActions && styles.stackedCorrectionActions]}>
        <UiToolbarButton label="取消" disabled={printing} onPress={close}
          containerStyle={footerActionStyle} style={styles.boundedAction} />
        <UiToolbarButton label={existing ? '确认另建并打印' : '确认打印'} icon="printer" primary loading={printing}
          disabled={busy || !canPrint} onPress={() => { void print(); }}
          containerStyle={footerActionStyle} style={styles.boundedAction} />
      </View>
    </View>
  );

  return (
    <AppModal transparent visible animationType="fade" onShow={() => setScannerReady(true)}
      onRequestClose={() => keyboardOverlap > 0 ? Keyboard.dismiss() : close()}>
      <View testID="internal-label-overlay" style={[styles.modalOverlay, overlayPadding]}>
        <View style={styles.modalViewport} testID="internal-label-viewport" onLayout={({ nativeEvent }) => {
          setViewportHeight(nativeEvent.layout.height);
        }}>
          <View style={[styles.modalViewport, { marginBottom: keyboardOverlap }]}>
            <AppModalCard title="新建内部标签" subtitle={lastReceipt || undefined} compactHeader size="list" stableListHeight stretchBody scrollMode="body" bodyStyle={styles.modalBody}
              style={{ maxHeight: cardMaxHeight }}
              onClose={printing ? undefined : close}
              footer={footer}>
              <ScrollView ref={formScroll} style={styles.taskScroll} contentContainerStyle={styles.correctionContent}
                testID="internal-label-form" keyboardShouldPersistTaps="handled" scrollEnabled
                showsVerticalScrollIndicator keyboardDismissMode="none"
                onContentSizeChange={() => {
                  if (revealAddedPackage.current) {
                    revealAddedPackage.current = false;
                    formScroll.current?.scrollToEnd({ animated: false });
                  }
                }}>
                {stock && <View testID="internal-label-stock-summary" style={styles.labelSummary}>
                  <Text style={styles.model}>ERP 现存量：{Number.isFinite(stock.quantity) ? stock.quantity : '—'}</Text>
                  {stockValid && <>
                    <View style={styles.accountsRow}>
                      <WarehouseChoice role="radio" label="整包建标" selected={!byPackage} busy={busy}
                        onPress={() => chooseAllocationMode(false)} />
                      <WarehouseChoice role="radio" label="按包分配" selected={byPackage} busy={busy}
                        onPress={() => chooseAllocationMode(true)} />
                    </View>
                    {!byPackage && <View style={styles.packageRow}>
                      <Text style={styles.formLabel}>本包数量</Text>
                      <IntegerInput value={singleQuantity} placeholder="请输入" accessibilityLabel="本包数量"
                        editable={!busy} style={styles.packageQuantity} selectTextOnFocus
                        onFocus={() => setInputMode('quantity')} returnKeyType="done" onSubmitEditing={Keyboard.dismiss}
                        onChangeText={quantity => { setSingleQuantity(quantity); resetConfirmation(); }} />
                      <UiToolbarButton compact label="全部" disabled={busy}
                        containerStyle={styles.packageRemoveContainer} style={styles.packageRemove}
                        onPress={() => {
                          Keyboard.dismiss();
                          setSingleQuantity(String(stock.quantity));
                          resetConfirmation();
                        }} />
                    </View>}
                    {!byPackage && allocation.error ? <Text style={styles.correctionError}>{allocation.error}</Text>
                      : canPrint ? <Text style={styles.detail}>{`本次建标 ${allocation.packCount} 包，共打印 ${allocation.packCount} 张`}</Text>
                        : !byPackage ? <Text style={styles.detail}>只填这一包的实际数量</Text> : null}
                  </>}
                </View>}
                <Text style={styles.formLabel}>ERP 账套</Text>
                <View style={styles.accountsRow}>
                  {ERP_ACCOUNTS.map((account) => <WarehouseChoice key={account.key} role="radio" label={account.name}
                    selected={accountKey === account.key} busy={busy} disabled={!isErpAccountAvailable(account)} onPress={() => {
                      if (account.key === accountKey || queryingRef.current || printingRef.current) return;
                      Keyboard.dismiss();
                      setInputMode('scan');
                      onAccountChange(account.key);
                      clearQuery();
                      notifyAccountSwitch(showToast, account);
                    }} />)}
                </View>
                <Text style={styles.formLabel}>存货编码</Text>
                {/* Remount on touch to open the keyboard even if the hardware scanner already owns focus. */}
                <WarehouseScanInput key={manualEntry ? 'manual' : 'scan'} inputRef={scannerRef} value={inventoryCode}
                  accessibilityLabel="存货编码" placeholder="扫描或输入存货编码" active focusInModal
                  autoFocus={scannerReady && (manualEntry || (!byPackage && inputMode === 'scan'))} editable={scannerReady && !busy}
                  showSoftInputOnFocus={manualEntry} selectTextOnFocus autoCapitalize="none" returnKeyType="search"
                  containerProps={{ style: styles.internalScanner }}
                  actionLabel="查询 ERP 现存量" actionIcon="search" actionLoading={querying}
                  actionDisabled={!scannerReady || busy || !inventoryCode.trim()}
                  onActionPress={() => { void query(inventoryCode); }}
                  onPressIn={() => { if (scannerReady && !busy) setInputMode('manual'); }}
                  onChangeText={(value) => {
                    if (!scannerReady || queryingRef.current || printingRef.current) return;
                    setInventoryCode(value);
                    clearQuery();
                  }}
                  onSubmitEditing={(event) => { void query(event.nativeEvent.text); }} />
                {stock ? <>
                  <View style={styles.card}>
                    <Text style={styles.detail}>实际仓库：{stock.warehouseName}</Text>
                    <Text style={styles.detail}>存货名称：{stock.inventoryName || '—'}</Text>
                    <Text style={styles.detail}>规格型号：{stock.specification || '—'}</Text>
                  </View>
                  {!stockValid ? <Text style={styles.correctionError}>该仓库的 ERP 现存量须为大于 0 的整数才能建标。</Text>
                    : byPackage && <>
                      {packages.map((item, index) => {
                        const group = allocation.groups[index];
                        const remove = <UiToolbarButton label="移除" compact disabled={busy}
                          containerStyle={styles.packageRemoveContainer} style={styles.packageRemove}
                          onPress={() => removePackage(item.id)} />;
                        const label = `第 ${group.firstPack} 包数量`;
                        const inputProps = {
                          editable: !busy, returnKeyType: 'done' as const, onSubmitEditing: Keyboard.dismiss,
                          onFocus: () => setInputMode('quantity'), selectTextOnFocus: true,
                        };
                        if (item.count === undefined) return (
                          <View key={item.id} style={styles.packageRow}>
                            <IntegerInput {...inputProps} value={item.quantity} placeholder={label}
                              accessibilityLabel={label} style={styles.packageQuantity}
                              onChangeText={quantity => editPackage(item.id, { quantity })} />
                            {packages.length > 1 && remove}
                          </View>
                        );
                        return <View key={item.id} style={styles.card}>
                          <View style={styles.packageRow}>
                            <View style={[styles.labelSummary, styles.packageQuantity]}>
                              <Text style={styles.formLabel}>每包数量</Text>
                              <IntegerInput {...inputProps} value={item.quantity} accessibilityLabel="每包数量"
                                placeholder="例如 3000" onChangeText={quantity => editPackage(item.id, { quantity })} />
                            </View>
                            <Text style={styles.model}>×</Text>
                            <View style={[styles.labelSummary, styles.packageQuantity]}>
                              <Text style={styles.formLabel}>包装数量</Text>
                              <IntegerInput {...inputProps} value={item.count} accessibilityLabel="包装数量"
                                placeholder="包数" onChangeText={count => editPackage(item.id, { count })} />
                            </View>
                          </View>
                          <View style={styles.packageRow}>
                            <Text style={[styles.detail, styles.packageQuantity]}>
                              {group.subtotal > 0 && Number.isSafeInteger(group.subtotal)
                                ? `本组 ${group.count} 包 · ${group.subtotal} PCS` : '每包生成独立包号'}
                            </Text>
                            {remove}
                          </View>
                        </View>;
                      })}
                      <View style={styles.correctionActions}>
                        <UiToolbarButton label="添加一包" icon="plus" compact disabled={busy}
                          containerStyle={styles.correctionAction} style={styles.boundedAction} onPress={() => addPackage(false)} />
                        <UiToolbarButton label="批量添加" compact disabled={busy}
                          containerStyle={styles.correctionAction} style={styles.boundedAction} onPress={() => addPackage(true)} />
                      </View>
                      <Text accessibilityLiveRegion="polite" style={allocation.error ? styles.correctionError : styles.detail}>
                        {allocation.error || (canPrint ? `合计 ${allocation.total} PCS · ${allocation.packCount} 包 · ${allocation.packCount} 张`
                          : packages.some(row => row.count !== undefined) ? '请填完整每包数量和包数' : '请填写每包数量')}
                      </Text>
                    </>}
                </> : null}
                {error ? <Text accessibilityLiveRegion="polite" style={styles.correctionError}>{error}</Text> : null}
              </ScrollView>
              <ToastContainer />
            </AppModalCard>
          </View>
          <RelabelKeyboardInsets onChange={setKeyboardOverlap} />
        </View>
      </View>
    </AppModal>
  );
}
