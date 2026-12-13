import { UiInput } from '@/components/UiInput';
import { UiSearchInput } from '@/components/UiSearchInput';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Keyboard, Text, View, FlatList } from 'react-native';
import { AppIcon } from '@/components/AppIcon';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppFormField } from '@/components/AppFormField';
import { AppModalActions } from '@/components/AppModalActions';
import { createModalFlow } from '@/components/AppModalFlow';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { useCustomAlert } from '@/components/CustomAlert';
import { UiToolbarButton } from '@/components/UiRedesign';
import { useTheme } from '@/hooks/useTheme';
import {
  addInventorySupplier,
  deleteInventorySupplier,
  getInventorySuppliers,
  getInventorySupplierById,
  getInventoryBindingsPage,
  InventorySupplier,
} from '@/utils/database';
import { logger } from '@/utils/logger';
import { feedbackDeleted } from '@/utils/feedback';
import { createStyles } from './styles';
import { MotionPresence } from '@/components/AppMotion';
import { UnassignedSupplierBindings } from './UnassignedSupplierBindings';

interface SupplierManagerProps {
  visible?: boolean;
  embedded?: boolean;
  closeRef?: RefObject<(() => void) | null>;
  mode: 'manage' | 'select';
  value: string;
  onSelect: (name: string, id?: string) => void;
  onDeleted: (name: string) => void;
  onClose: () => void;
  onAssigned?: (bindingId: string, supplierName: string) => void;
}

const nameKey = (name: string) => name.trim().toUpperCase();

export function SupplierManager({ mode, value, onSelect, onDeleted, onClose, onAssigned, embedded = false, closeRef, visible = true }: SupplierManagerProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const alert = useCustomAlert();
  const managing = mode === 'manage';
  const [suppliers, setSuppliers] = useState<InventorySupplier[]>([]);
  const [keyword, setKeyword] = useState('');
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const activeRef = useRef(true);
  const requestRef = useRef(0);
  const visitRef = useRef(0);
  const visibleRef = useRef(visible);
  useLayoutEffect(() => { visibleRef.current = visible; }, [visible]);
  const [unassignedOpen, setUnassignedOpen] = useState(false);
  const unassignedCloseRef = useRef<(() => void) | null>(null);
  const [unassignedCount, setUnassignedCount] = useState<number | null>(null);
  const [countFailed, setCountFailed] = useState(false);
  const countRequest = useRef(0);
  const [visibleMode, setVisibleMode] = useState(visible ? mode : null);
  if (visibleMode !== (visible ? mode : null)) {
    setVisibleMode(visible ? mode : null);
    if (visible) {
      setKeyword(''); setNewName(''); setBusy(false);
      setLoading(true); setLoadFailed(false);
      setUnassignedOpen(false); setUnassignedCount(null); setCountFailed(false);
    }
  }

  const loadSuppliers = useCallback(() => {
    const request = ++requestRef.current;
    return getInventorySuppliers()
      .then(rows => {
        if (activeRef.current && request === requestRef.current) setSuppliers(rows);
      })
      .catch(error => {
        logger.error('加载供应商失败:', error);
        if (activeRef.current && request === requestRef.current) setLoadFailed(true);
      })
      .finally(() => {
        if (activeRef.current && request === requestRef.current) setLoading(false);
      });
  }, []);

  const refreshSuppliers = async () => {
    setLoading(true);
    setLoadFailed(false);
    await loadSuppliers();
  };

  const isActive = useCallback(() => activeRef.current && visibleRef.current, []);
  const loadUnassignedCount = useCallback(async () => {
    const id = ++countRequest.current;
    try {
      const result = await getInventoryBindingsPage({ page: 1, pageSize: 1, supplierStatus: 'unassigned' });
      if (isActive() && id === countRequest.current) {
        setUnassignedCount(result.total); setCountFailed(false);
      }
    } catch (error) {
      logger.error('读取未绑定供应商的物料数量失败:', error);
      if (isActive() && id === countRequest.current) { setCountFailed(true); setUnassignedCount(null); }
    }
  }, [isActive]);

  useEffect(() => {
    if (!visible) return;
    activeRef.current = true;
    void loadSuppliers();
    return () => {
      activeRef.current = false;
      visitRef.current += 1;
      busyRef.current = false;
      requestRef.current += 1;
      countRequest.current += 1;
    };
  }, [loadSuppliers, visible, mode]);

  useEffect(() => {
    if (!visible || !managing) return;
    let current = true;
    void Promise.resolve().then(() => { if (current) void loadUnassignedCount(); });
    return () => { current = false; };
  }, [visible, managing, loadUnassignedCount]);

  const returnToManagement = useCallback(() => {
    Keyboard.dismiss(); setUnassignedOpen(false);
  }, []);
  const bindingAssigned = useCallback((bindingId: string, supplierName: string) => {
    if (!isActive()) return;
    onAssigned?.(bindingId, supplierName);
    void loadSuppliers(); void loadUnassignedCount();
  }, [isActive, onAssigned, loadSuppliers, loadUnassignedCount]);

  const flow = createModalFlow({ onClose, busy });
  const requestBack = () => {
    if (busyRef.current) return;
    if (unassignedOpen) unassignedCloseRef.current?.();
    else flow.requestBack();
  };
  const requestClose = flow.headerClose ? () => {
    if (!busyRef.current) flow.headerClose?.();
  } : undefined;
  const closeManagement = () => {
    if (!busyRef.current) flow.back();
  };
  useLayoutEffect(() => {
    if (!closeRef) return;
    closeRef.current = requestBack;
    return () => { closeRef.current = null; };
  });

  const handleAdd = async () => {
    if (busyRef.current || !isActive() || loading || loadFailed) return;
    const name = (managing ? newName : keyword).trim();
    if (!name) {
      alert.showWarning('请输入供应商名称');
      return;
    }
    if (suppliers.some(supplier => nameKey(supplier.name) === nameKey(name))) {
      alert.showWarning('该供应商已在列表中，无需重复添加');
      return;
    }
    busyRef.current = true;
    const visit = visitRef.current;
    setBusy(true);
    Keyboard.dismiss();
    try {
      const id = await addInventorySupplier(name);
      if (!isActive() || visit !== visitRef.current) return;
      if (!managing) {
        // Another writer may have already registered this name using different capitalization.
        const supplier = await getInventorySupplierById(id);
        if (!isActive() || visit !== visitRef.current) return;
        if (!supplier) throw new Error('供应商已不存在，请重新搜索');
        onSelect(supplier.name, supplier.id);
        return;
      }
      setNewName('');
      setKeyword('');
      await refreshSuppliers();
    } catch (error) {
      logger.error('新增供应商失败:', error);
      if (isActive() && visit === visitRef.current) alert.showError(error instanceof Error ? error.message : '新增供应商失败，请重试');
    } finally {
      if (isActive() && visit === visitRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const handleDelete = (supplier: InventorySupplier) => {
    if (busyRef.current) return;
    if (supplier.binding_count + (supplier.rule_count || 0) > 0) {
      alert.showWarning(`「${supplier.name}」正在被 ${supplier.binding_count} 条物料、${supplier.rule_count || 0} 条解析规则使用，不能删除。请先修改相应关联。`);
      return;
    }
    alert.showConfirm('删除供应商', `确定从供应商列表删除「${supplier.name}」吗？`, async () => {
      if (busyRef.current || !activeRef.current) return;
      const visit = visitRef.current;
      busyRef.current = true;
      setBusy(true);
      try {
        await deleteInventorySupplier(supplier.id);
        if (!isActive() || visit !== visitRef.current) return;
        void feedbackDeleted();
        onDeleted(supplier.name);
        await refreshSuppliers();
      } catch (error) {
        logger.error('删除供应商失败:', error);
        if (isActive() && visit === visitRef.current) alert.showError(error instanceof Error ? error.message : '删除供应商失败，请重试');
      } finally {
        if (isActive() && visit === visitRef.current) {
          busyRef.current = false;
          setBusy(false);
        }
      }
    }, true);
  };

  const filteredSuppliers = useMemo(() => {
    const search = nameKey(keyword);
    return suppliers.filter(supplier => nameKey(supplier.name).includes(search));
  }, [keyword, suppliers]);
  const canCreateFromSearch = !managing && !loading && !loadFailed && Boolean(keyword.trim())
    && !filteredSuppliers.some(supplier => nameKey(supplier.name) === nameKey(keyword));

  const selectSupplier = (name: string, id?: string) => {
    if (busyRef.current || loading || loadFailed) return;
    Keyboard.dismiss();
    onSelect(name, id);
  };

  const content = (
        <AppModalViewport style={styles.modalOverlay}>
          {unassignedOpen ? <UnassignedSupplierBindings closeRef={unassignedCloseRef} suppliers={suppliers}
            suppliersLoading={loading} suppliersFailed={loadFailed} onReloadSuppliers={refreshSuppliers}
            isActive={isActive} onBack={returnToManagement} onClose={onClose} onAssigned={bindingAssigned} /> : <AppModalCard
            title={managing ? '维护供应商' : '选择供应商'}
            subtitle={managing ? '物料和解析规则共用供应商名录，导入物料的新名称也会自动加入' : '点名称即可选用。新增时请输入完整供应商名称。'}
            onClose={requestClose}
            style={styles.modalContent}
            bodyStyle={styles.supplierBody}
            size="list"
             stableListHeight
            stretchBody
            scrollMode="body"
            footer={
              <AppModalActions
                containerStyle={styles.modalActions}
                primaryLabel={managing ? '完成' : canCreateFromSearch ? '新增并选用' : '取消'}
                onPrimaryPress={canCreateFromSearch ? handleAdd : closeManagement}
                primaryDisabled={busy}
                secondaryLabel={canCreateFromSearch ? '取消' : undefined}
                onSecondaryPress={canCreateFromSearch ? closeManagement : undefined}
                secondaryDisabled={busy}
              />
            }
          >
            <FlatList keyboardDismissMode="on-drag"
              style={styles.supplierList}
              data={loading || loadFailed ? [] : filteredSuppliers}
              keyExtractor={item => item.id}
              keyboardShouldPersistTaps="handled"
              initialNumToRender={12}
              ListHeaderComponent={
                <View style={styles.supplierListHeader}>
                  {managing ? (
                    <>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel="查看未绑定供应商的物料"
                        disabled={busy} style={styles.unassignedEntry} onPress={() => {
                          if (!busyRef.current) { Keyboard.dismiss(); setUnassignedOpen(true); }
                        }}>
                        <Text style={styles.unassignedEntryTitle}>未绑定供应商的物料</Text>
                        <Text style={styles.supplierHint}>{unassignedCount === null ? countFailed ? '点击查看' : '读取中' : `${unassignedCount} 条`}</Text>
                        <AppIcon name="chevron-right" size={16} color={theme.textMuted} />
                      </TouchableOpacity>
                      <AppFormField label="新增供应商">
                        <View style={styles.supplierAddRow}>
                          <UiInput
                            accessibilityLabel="供应商名称"
                            containerStyle={styles.supplierNameInput}
                            value={newName}
                            onChangeText={setNewName}
                            editable={!busy}
                            autoCorrect={false}
                            placeholder="输入完整供应商名称"
                            placeholderTextColor={theme.textMuted}
                            returnKeyType="done"
                            onSubmitEditing={() => { void handleAdd(); }}
                          />
                          <View style={styles.supplierAddButtonWrap}>
                            <UiToolbarButton label="添加" icon="plus" compact variant="primary" style={styles.supplierAddButton} disabled={busy || loading || loadFailed} onPress={() => { void handleAdd(); }} />
                          </View>
                        </View>
                      </AppFormField>
                      <Text style={styles.supplierHint}>用于打印的供应商名称应与同步助手中的模板名称一致。正在使用的名称不能删除。</Text>
                    </>
                  ) : null}
                  <UiSearchInput
                    accessibilityLabel="搜索供应商"
                    containerStyle={styles.supplierSearch}
                    clearButtonStyle={styles.supplierSearchClear}
                    clearLabel="清空供应商搜索"
                    value={keyword}
                    editable={!busy}
                    onChangeText={setKeyword}
                    placeholder="搜索供应商"
                    placeholderTextColor={theme.textMuted}
                    autoCorrect={false}
                    returnKeyType="search"
                  />
                  {!managing && !loading && !loadFailed ? (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel="不设置供应商" style={styles.supplierOption} onPress={() => selectSupplier('')}>
                      <Text style={styles.supplierOptionName}>不设置供应商</Text>
                      {!value ? <AppIcon name="check" size={18} color={theme.primary} /> : null}
                    </TouchableOpacity>
                  ) : null}
                  {!loading && !loadFailed ? <Text style={styles.supplierHint}>共 {suppliers.length} 个供应商{keyword.trim() ? ` · 匹配 ${filteredSuppliers.length} 个` : ''}</Text> : null}
                </View>
              }
              renderItem={({ item }) => (
                <View style={[styles.supplierOption, !managing && nameKey(value) === nameKey(item.name)
                  ? { backgroundColor: theme.backgroundTertiary } : null]}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`选择供应商 ${item.name}`}
                    accessibilityState={{ selected: nameKey(value) === nameKey(item.name), disabled: managing || busy }}
                    activeOpacity={0.86}
                    disabled={managing || busy}
                    style={styles.supplierOptionContent}
                    onPress={() => selectSupplier(item.name, item.id)}
                  >
                    <Text style={styles.supplierOptionName}>{item.name}</Text>
                    {managing ? <Text style={styles.supplierHint}>{item.binding_count + (item.rule_count || 0) > 0 ? `${item.binding_count} 条物料 · ${item.rule_count || 0} 条解析规则使用中` : '未被物料或解析规则使用'}</Text> : null}
                  </TouchableOpacity>
                  {managing ? (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={`删除供应商 ${item.name}`} style={styles.supplierDelete} disabled={busy} onPress={() => handleDelete(item)}>
                      <AppIcon name="trash-2" size={18} color={item.binding_count + (item.rule_count || 0) > 0 ? theme.textMuted : theme.error} />
                    </TouchableOpacity>
                  ) : nameKey(value) === nameKey(item.name) ? <AppIcon name="check" size={18} color={theme.primary} /> : null}
                </View>
              )}
              ListEmptyComponent={
                <View>
                  <AppEmptyState compact style={styles.supplierEmptyState} icon="truck" loading={loading} title={loading ? '正在读取供应商' : loadFailed ? '供应商加载失败' : keyword.trim() ? '未找到匹配的供应商' : '暂无供应商'} description={loadFailed ? '请重试，暂时无法选择或维护供应商' : managing ? '可以在上方添加供应商' : '输入完整名称后可新增并选用'} />
                  {loadFailed ? <UiToolbarButton label="重新加载供应商" icon="refresh-cw" variant="secondary" onPress={() => { void refreshSuppliers(); }} /> : null}
                </View>
              }
            />
          </AppModalCard>}
        </AppModalViewport>
  );
  return (
    <>
      {embedded ? <MotionPresence visible={visible} overlay style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20 }}>{visible ? content : null}</MotionPresence>
        : <Modal visible={visible} transparent animationType="fade" onRequestClose={requestBack}>{content}</Modal>}
      {alert.AlertComponent}
    </>
  );
}
