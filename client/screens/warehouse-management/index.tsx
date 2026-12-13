import { UiInput } from '@/components/UiInput';
import { UiPageHeader, UiToolbarButton } from '@/components/UiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { AppModal as Modal } from '@/components/AppModal';
import { useState, useCallback } from 'react';
import { View, Text, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AppIcon } from '@/components/AppIcon';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { AnimatedButton } from '@/components/AnimatedButton';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { AppFormField } from '@/components/AppFormField';
import { AppToggleRow } from '@/components/AppToggleRow';
import { createStyles } from './styles';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { logger } from '@/utils/logger';
import { feedbackDeleted } from '@/utils/feedback';
import { refreshSyncConnection } from '@/utils/syncConnection';
import { useCustomAlert } from '@/components/CustomAlert';
import { ERP_WAREHOUSE_DELETE_MESSAGE, isErpManagedWarehouse } from '@/utils/erpAccounts';
import {
  Warehouse,
  getAllWarehouses,
  addWarehouse,
  updateWarehouse,
  deleteWarehouse,
  reorderWarehouses,
} from '@/utils/database';

export default function WarehouseManagementScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const showLoadError = alert.showError;

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState<Warehouse | null>(null);
  const [formData, setFormData] = useState({
    name: '',
    description: '',
    is_default: false,
  });

  // 加载仓库列表
  const loadWarehouses = useCallback(async () => {
    logger.log('[WarehouseManagement] 开始加载仓库列表');
    try {
      const data = await getAllWarehouses();
      logger.log(`[WarehouseManagement] 加载完成，设置 ${data.length} 条仓库数据`);
      setWarehouses(data);
    } catch (error) {
      logger.error('加载仓库失败:', error);
      showLoadError('仓库加载失败，请重试');
    }
  }, [showLoadError]);

  useFocusEffect(
    useCallback(() => {
      void loadWarehouses();
    }, [loadWarehouses])
  );

  // 打开添加/编辑弹窗
  const handleOpenModal = (warehouse?: Warehouse) => {
    if (warehouse) {
      setEditingWarehouse(warehouse);
      setFormData({
        name: warehouse.name,
        description: warehouse.description || '',
        is_default: warehouse.is_default || false,
      });
    } else {
      setEditingWarehouse(null);
      setFormData({
        name: '',
        description: '',
        is_default: false,
      });
    }
    setModalVisible(true);
  };

  // 保存仓库
  const handleSave = async () => {
    if (saving) {
      return;
    }

    const trimmedName = formData.name.trim().slice(0, 40);
    if (!trimmedName) {
      alert.showWarning('请输入仓库名称');
      return;
    }
    
    const finalFormData = { ...formData, name: trimmedName };

    if (
      editingWarehouse &&
      isErpManagedWarehouse(editingWarehouse.name) &&
      editingWarehouse.name.trim() !== trimmedName
    ) {
      alert.showWarning('ERP对接仓库名称不能修改，请在账套配置中统一调整');
      return;
    }

    // 检查名称唯一性（排除当前编辑的仓库）
    const existingWarehouse = warehouses.find(
      w => w.name.trim() === trimmedName && 
           (!editingWarehouse || w.id !== editingWarehouse.id)
    );
    if (existingWarehouse) {
      alert.showWarning('该仓库名称已存在，请使用其他名称');
      return;
    }

    setSaving(true);
    try {
      if (editingWarehouse) {
        await updateWarehouse(editingWarehouse.id, finalFormData);
        alert.showSuccess('仓库已更新');
      } else {
        await addWarehouse(finalFormData);
        alert.showSuccess('仓库已添加');
      }
      setModalVisible(false);
      void refreshSyncConnection();
      await loadWarehouses();
    } catch (error) {
      logger.error('保存仓库失败:', error);
      alert.showError(error instanceof Error ? error.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  // 删除仓库
  const handleDelete = (warehouse: Warehouse) => {
    if (isErpManagedWarehouse(warehouse.name)) {
      alert.showWarning(ERP_WAREHOUSE_DELETE_MESSAGE);
      return;
    }
    if (warehouse.is_default) {
      alert.showWarning('默认仓库不能删除');
      return;
    }

    alert.showConfirm(
      '确认删除',
      `确定要删除仓库「${warehouse.name}」吗？\n此操作不可撤销。`,
      async () => {
        try {
          await deleteWarehouse(warehouse.id);
          void feedbackDeleted();
          alert.showSuccess('仓库已删除');
          await loadWarehouses();
        } catch (error) {
          logger.error('删除仓库失败:', error);
          alert.showError(error instanceof Error ? error.message : '删除失败，请重试');
        }
      },
      true
    );
  };

  // 设为默认仓库
  const handleSetDefault = async (warehouse: Warehouse) => {
    try {
      await updateWarehouse(warehouse.id, { is_default: true });
      alert.showSuccess(`已将「${warehouse.name}」设为默认仓库`);
      await loadWarehouses();
    } catch (error) {
      logger.error('设置默认仓库失败:', error);
      alert.showError('操作失败，请重试');
    }
  };

  const handleMoveWarehouse = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= warehouses.length) {
      return;
    }

    const nextWarehouses = [...warehouses];
    [nextWarehouses[index], nextWarehouses[targetIndex]] = [
      nextWarehouses[targetIndex]!,
      nextWarehouses[index]!,
    ];
    setWarehouses(nextWarehouses);

    try {
      await reorderWarehouses(nextWarehouses.map((warehouse) => warehouse.id));
    } catch (error) {
      logger.error('调整仓库排序失败:', error);
      alert.showError('排序失败，请重试');
      await loadWarehouses();
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
      >
        {/* 头部 */}
        <UiPageHeader title="仓库档案" backLabel="返回上一页" onBack={() => router.back()} style={styles.header} />

        {/* 仓库列表 */}
        {warehouses.length > 0 ? (
          warehouses.map((warehouse, index) => (
            <View key={warehouse.id} style={styles.warehouseCard}>
              <View style={styles.warehouseHeader}>
                <View style={[styles.warehouseInfo, warehouse.is_default && styles.defaultWarehouseInfo]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Text style={styles.warehouseName}>{warehouse.name}</Text>
                    {warehouse.is_default && (
                      <View style={styles.defaultBadge}>
                        <Text style={styles.defaultBadgeText}>默认</Text>
                      </View>
                    )}
                  </View>
                  {warehouse.description && (
                    <Text style={styles.warehouseDesc}>{warehouse.description}</Text>
                  )}
                </View>
                <View style={styles.warehouseActions}>
                  <AnimatedButton
                    accessibilityLabel={`上移${warehouse.name}`}
                    containerStyle={styles.actionButtonWrap}
                    style={[
                      styles.actionButton,
                      index === 0 && styles.actionButtonDisabled,
                    ]}
                    activeScale={0.92}
                    activeOpacity={0.86}
                    disabled={index === 0}
                    onPress={() => handleMoveWarehouse(index, -1)}
                  >
                    <View style={styles.actionIcon}><AppIcon name="arrow-up" size={16} color={theme.textMuted} /></View>
                  </AnimatedButton>
                  <AnimatedButton
                    accessibilityLabel={`下移${warehouse.name}`}
                    containerStyle={styles.actionButtonWrap}
                    style={[
                      styles.actionButton,
                      index === warehouses.length - 1 && styles.actionButtonDisabled,
                    ]}
                    activeScale={0.92}
                    activeOpacity={0.86}
                    disabled={index === warehouses.length - 1}
                    onPress={() => handleMoveWarehouse(index, 1)}
                  >
                    <View style={styles.actionIcon}><AppIcon name="arrow-down" size={16} color={theme.textMuted} /></View>
                  </AnimatedButton>
                  {!warehouse.is_default && (
                    <AnimatedButton
                      accessibilityLabel={`设为默认仓库：${warehouse.name}`}
                      containerStyle={styles.actionButtonWrap}
                      style={styles.actionButton}
                      activeScale={0.92}
                      activeOpacity={0.86}
                      onPress={() => handleSetDefault(warehouse)}
                    >
                      <View style={styles.actionIcon}><AppIcon name="star" size={18} color={theme.textMuted} /></View>
                    </AnimatedButton>
                  )}
                  <AnimatedButton
                    accessibilityLabel={`编辑${warehouse.name}`}
                    containerStyle={styles.actionButtonWrap}
                    style={styles.actionButton}
                    activeScale={0.92}
                    activeOpacity={0.86}
                    onPress={() => handleOpenModal(warehouse)}
                  >
                    <View style={styles.actionIcon}><AppIcon name="edit-2" size={18} color={theme.textMuted} /></View>
                  </AnimatedButton>
                  <AnimatedButton
                    accessibilityLabel={`删除${warehouse.name}`}
                    containerStyle={styles.actionButtonWrap}
                    style={styles.actionButton}
                    activeScale={0.92}
                    activeOpacity={0.86}
                    onPress={() => handleDelete(warehouse)}
                  >
                    <View style={styles.actionIcon}><AppIcon name="trash-2" size={18} color={theme.error} /></View>
                  </AnimatedButton>
                </View>
              </View>
            </View>
          ))
        ) : (
          <AppEmptyState
            icon="map-pin"
            title="暂无仓库"
            description="添加后可在业务页面切换使用，并设置默认仓库。"
            style={styles.emptyState}
          />
        )}

        {/* 添加仓库按钮 */}
        <UiToolbarButton
          label="新增仓库"
          variant="primary"
          containerStyle={styles.addButtonWrap}
          style={styles.addButton}
          onPress={() => handleOpenModal()}
        />
      </ScrollView>

      {/* 添加/编辑弹窗 */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!saving) setModalVisible(false);
        }}
      >
        <AppModalViewport style={styles.modalOverlay}>
            <AppModalCard
              title={editingWarehouse ? '编辑仓库' : '添加仓库'}
              onClose={saving ? undefined : () => setModalVisible(false)}
              style={styles.modalContent}
              bodyStyle={styles.modalBody}
              size="auto"
              footer={
                <AppModalActions
                  containerStyle={styles.modalActions}
                  secondaryLabel="取消"
                  onSecondaryPress={() => setModalVisible(false)}
                  secondaryDisabled={saving}
                  primaryLabel={saving ? '保存中...' : '保存'}
                  onPrimaryPress={handleSave}
                  primaryDisabled={saving}
                />
              }
            >
              <AppFormField label="仓库名称（中文4字/英文4字符）" required>
                <UiInput
                  value={formData.name}
                  onChangeText={(text) => {
                    setFormData({ ...formData, name: text });
                  }}
                  placeholder="请输入仓库名称"
                  placeholderTextColor={theme.textMuted}
                  maxLength={40}
                />
              </AppFormField>

              <AppFormField label="仓库描述">
                <UiInput
                  value={formData.description}
                  onChangeText={(text) => setFormData({ ...formData, description: text })}
                  placeholder="可选，用于备注仓库信息"
                  placeholderTextColor={theme.textMuted}
                />
              </AppFormField>

              <AppToggleRow
                title="设为默认仓库"
                description="进入业务页面时优先带出这个仓库"
                checked={formData.is_default}
                onPress={() => {
                  if (editingWarehouse?.is_default && formData.is_default) {
                    alert.showWarning('请先把其他仓库设为默认，再取消当前默认仓库');
                    return;
                  }
                  setFormData({ ...formData, is_default: !formData.is_default });
                }}
              />
            </AppModalCard>
        </AppModalViewport>
      </Modal>

      {/* 全局提示组件 */}
      {alert.AlertComponent}
    </Screen>
  );
}
