import { useEffect, useRef, useState } from 'react';
import { Keyboard, ScrollView, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { AppModal } from '@/components/AppModal';
import { AppModalCard } from '@/components/AppModalCard';
import { AppPressable } from '@/components/AppPressable';
import { Feather } from '@expo/vector-icons';
import { IntegerInput } from '@/components/IntegerInput';
import { UiToolbarButton } from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { ERP_ACCOUNTS, isErpAccountAvailable, type ErpAccountKey } from '@/utils/erpAccounts';
import { findExistingInternalLabelPackage, queryInternalLabelStock, type InternalLabelStock } from '@/utils/internalLabels';
import { parseLabelCorrectionQuantity } from '@/utils/labelReprint';
import type { createStyles } from './styles';
import { RelabelKeyboardInsets } from './RelabelKeyboardInsets';

type Props = {
  styles: ReturnType<typeof createStyles>;
  overlayPadding: ViewStyle;
  modalHeight: number;
  accountKey: ErpAccountKey;
  onAccountChange: (accountKey: ErpAccountKey) => void;
  onClose: () => void;
  onPrint: (stock: InternalLabelStock, quantities: number[], allowExistingStock: boolean) => Promise<string | undefined>;
};

const getQuantity = (value: string) => {
  try { return parseLabelCorrectionQuantity(value); }
  catch { return 0; }
};

function LabelChoice({ label, selected, disabled, onPress, styles }: {
  label: string; selected: boolean; disabled: boolean; onPress: () => void; styles: Props['styles'];
}) {
  return <AppPressable accessibilityRole="radio" accessibilityLabel={label}
    aria-checked={selected} accessibilityState={{ checked: selected, disabled }} disabled={disabled} onPress={onPress}
    style={[styles.labelChoice, selected && styles.labelChoiceSelected, disabled && styles.labelChoiceDisabled]}>
    {selected && <Feather name="check" size={16} style={styles.labelChoiceSelectedText} />}
    <Text style={[styles.labelChoiceText, selected && styles.labelChoiceSelectedText]}>{label}</Text>
  </AppPressable>;
}

export function InternalLabelForm({ styles, overlayPadding, modalHeight, accountKey, onAccountChange, onClose, onPrint }: Props) {
  const { fontScale } = useWindowDimensions();
  const [inventoryCode, setInventoryCode] = useState('');
  const [lastReceipt, setLastReceipt] = useState('');
  const [scannerReady, setScannerReady] = useState(false);
  const [manualEntry, setManualEntry] = useState(false);
  const [stock, setStock] = useState<InternalLabelStock | null>(null);
  const [byPackage, setByPackage] = useState(false);
  const [packages, setPackages] = useState([{ id: 1, quantity: '' }]);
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

  const quantities = byPackage ? packages.map((item) => getQuantity(item.quantity)) : [stock?.quantity ?? 0];
  const allocated = quantities.reduce((total, quantity) => total + quantity, 0);
  const stockValid = Number.isSafeInteger(stock?.quantity) && (stock?.quantity ?? 0) > 0;
  const canPrint = stockValid && quantities.every((quantity) => quantity > 0) && allocated === stock?.quantity;
  const busy = querying || printing;
  // Give the longer explicit override a full row instead of shrinking its label.
  const stackFooterActions = existing || fontScale > 1.15;
  const footerActionStyle = [styles.correctionAction, stackFooterActions && styles.stackedCorrectionAction];
  const cardMaxHeight = Math.min(modalHeight, Math.max(0, (viewportHeight ?? modalHeight) - keyboardOverlap));

  function selectStock(value: InternalLabelStock | null) {
    revealAddedPackage.current = false;
    setStock(value);
    setByPackage(false);
    setPackages([{ id: ++rowIdRef.current, quantity: '' }]);
    setExisting(false);
    setError('');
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
    setManualEntry(false);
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
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : '查询 ERP 现存量失败');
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
      if (current.warehouseCode !== stock.warehouseCode || current.inventoryName !== stock.inventoryName ||
          current.specification !== stock.specification || current.warehouseName !== stock.warehouseName ||
          current.quantity !== stock.quantity) {
        setStock(current);
        setExisting(false);
        setError('ERP 库存或物料信息已变化，请核对当前信息和分配数量后再打印');
        return;
      }
      const receipt = await onPrint(current, quantities, existing);
      if (mountedRef.current && receipt) {
        scannerRef.current?.clear({ discardPendingSubmits: true });
        setInventoryCode('');
        setManualEntry(false);
        selectStock(null);
        setLastReceipt(receipt);
        formScroll.current?.scrollTo({ y: 0, animated: false });
      }
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : '内部标签建标失败');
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
                      <LabelChoice styles={styles} label="整包建标" selected={!byPackage} disabled={busy}
                        onPress={() => { setByPackage(false); setExisting(false); setError(''); }} />
                      <LabelChoice styles={styles} label="按包分配" selected={byPackage} disabled={busy}
                        onPress={() => { setByPackage(true); setExisting(false); setError(''); }} />
                    </View>
                    <Text style={styles.detail}>{canPrint
                      ? `本次建标 ${quantities.length} 包，共打印 ${quantities.length} 张`
                      : `分配中 · 预计打印 ${packages.length} 张`}</Text>
                  </>}
                </View>}
                <Text style={styles.formLabel}>ERP 账套</Text>
                <View style={styles.accountsRow}>
                  {ERP_ACCOUNTS.map((account) => <LabelChoice key={account.key} styles={styles} label={account.name}
                    selected={accountKey === account.key} disabled={busy || !isErpAccountAvailable(account)} onPress={() => {
                      if (account.key === accountKey || queryingRef.current || printingRef.current) return;
                      onAccountChange(account.key);
                      clearQuery();
                    }} />)}
                </View>
                <Text style={styles.formLabel}>存货编码</Text>
                {/* Remount on touch to open the keyboard even if the hardware scanner already owns focus. */}
                <WarehouseScanInput key={manualEntry ? 'manual' : 'scan'} inputRef={scannerRef} value={inventoryCode}
                  accessibilityLabel="存货编码" placeholder="扫描或输入存货编码" active focusInModal
                  autoFocus={scannerReady && (!byPackage || manualEntry)} editable={scannerReady && !busy}
                  showSoftInputOnFocus={manualEntry} selectTextOnFocus autoCapitalize="none" returnKeyType="search"
                  containerProps={{ style: styles.internalScanner }}
                  actionLabel="查询 ERP 现存量" actionIcon="search" actionLoading={querying}
                  actionDisabled={!scannerReady || busy || !inventoryCode.trim()}
                  onActionPress={() => { void query(inventoryCode); }}
                  onPressIn={() => { if (scannerReady && !busy) setManualEntry(true); }}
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
                  {stockValid ? <>
                    {byPackage ? <>
                      {packages.map((item, index) => (
                        <View key={item.id} style={styles.packageRow}>
                          <IntegerInput value={item.quantity} placeholder={`第 ${index + 1} 包数量`}
                            accessibilityLabel={`第 ${index + 1} 包数量`} editable={!printing}
                            returnKeyType="done" onSubmitEditing={Keyboard.dismiss}
                            style={styles.packageQuantity}
                            onFocus={() => setManualEntry(false)}
                            onChangeText={(quantity) => {
                              setPackages((current) => current.map((row) => row.id === item.id ? { ...row, quantity } : row));
                              setExisting(false);
                              setError('');
                            }} />
                          {packages.length > 1 ? <UiToolbarButton label="移除" compact disabled={printing}
                            containerStyle={styles.packageRemoveContainer} style={styles.packageRemove}
                            onPress={() => { setPackages((current) => current.filter((row) => row.id !== item.id)); setExisting(false); }} /> : null}
                        </View>
                      ))}
                      <UiToolbarButton label="添加一包" icon="plus" compact disabled={printing}
                        onPress={() => {
                          const id = ++rowIdRef.current;
                          revealAddedPackage.current = true;
                          setPackages((current) => [...current, { id, quantity: '' }]);
                          setExisting(false);
                        }} />
                      <Text accessibilityLiveRegion="polite" style={styles.detail}>
                        本次分配：{allocated} · {allocated > stock.quantity ? `超出 ${allocated - stock.quantity}` : `待分配 ${stock.quantity - allocated}`}
                      </Text>
                      {quantities.some((quantity, index) => quantity === 0 && packages[index].quantity.trim())
                        ? <Text style={styles.correctionError}>每包数量须为大于 0 的整数</Text> : null}
                    </> : <Text style={styles.detail}>请确认这些库存都在同一个实物包内。</Text>}
                  </> : <Text style={styles.correctionError}>该仓库的 ERP 现存量须为大于 0 的整数才能建标。</Text>}
                </> : null}
                {error ? <Text accessibilityLiveRegion="polite" style={styles.correctionError}>{error}</Text> : null}
              </ScrollView>
            </AppModalCard>
          </View>
          <RelabelKeyboardInsets onChange={setKeyboardOverlap} />
        </View>
      </View>
    </AppModal>
  );
}
