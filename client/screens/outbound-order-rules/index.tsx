import { MotionContent } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Text, TextInput, View, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppModalActions } from '@/components/AppModalActions';
import { Screen } from '@/components/Screen';
import { useCustomAlert } from '@/components/CustomAlert';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { useTheme } from '@/hooks/useTheme';
import { logger } from '@/utils/logger';
import { feedbackClear, feedbackClearFailed } from '@/utils/feedback';
import { getAllWarehouses, type Warehouse } from '@/utils/database';
import { getErpAccountByOutboundOrderNo } from '@/utils/erpAccounts';
import { fetchSaleDispatchSampleWarehouse } from '@/utils/erpSaleDispatch';
import { findErpWarehouse } from '@/utils/erpWarehouse';
import { formatUserFacingErrorMessage } from '@/utils/userFacingError';
import {
  clearOutboundWarehouseOrderRule,
  doOutboundOrderRulesConflict,
  getOutboundOrderRuleSummary,
  inferOutboundOrderRuleFromSample,
  loadOutboundWarehouseOrderRules,
  saveOutboundWarehouseOrderRule,
  type OutboundWarehouseSampleRuleMap,
} from '@/utils/outboundOrderRule';
import { createStyles } from './styles';

export default function OutboundOrderRulesScreen() {
  const { theme, isDark } = useTheme();
  const styles = createStyles(theme);
  const insets = useSafeAreaInsets();
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const showLoadError = alert.showError;

  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [warehouseRules, setWarehouseRules] = useState<OutboundWarehouseSampleRuleMap>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const visitRef = useRef(0);
  const [activeWarehouse, setActiveWarehouse] = useState<Warehouse | null>(null);
  const [activeSampleText, setActiveSampleText] = useState('');

  const configuredWarehouseCount = useMemo(
    () => warehouses.filter((warehouse) => !!warehouseRules[String(warehouse.id)]).length,
    [warehouseRules, warehouses]
  );

  const activeParseResult = useMemo(() => {
    if (!activeSampleText.trim()) {
      return {
        rule: null,
        summary: null,
        error: '请填写这个仓库的真实出库单号样例',
      };
    }

    try {
      const nextRule = inferOutboundOrderRuleFromSample(activeSampleText);
      const account = getErpAccountByOutboundOrderNo(nextRule.sample);
      if (!account) {
        return { rule: null, summary: null, error: '该单号无法匹配 ERP 账套，请填写真实的 ERP 销售出库单号。' };
      }
      return {
        account,
        rule: nextRule,
        summary: getOutboundOrderRuleSummary(nextRule),
        error: '',
      };
    } catch (error) {
      return {
        rule: null,
        summary: null,
        error: error instanceof Error ? error.message : '订单号样例无法识别',
      };
    }
  }, [activeSampleText]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [warehouseList, savedWarehouseRules] = await Promise.all([
        getAllWarehouses(),
        loadOutboundWarehouseOrderRules(),
      ]);
      setWarehouses(warehouseList);
      setWarehouseRules(savedWarehouseRules);
    } catch (error) {
      logger.error('加载出库单号规则失败:', error);
      showLoadError('出库单号规则加载失败，请重试');
    } finally {
      setLoading(false);
    }
  }, [showLoadError]);

  useFocusEffect(
    useCallback(() => {
      void loadData();
      return () => { visitRef.current += 1; };
    }, [loadData])
  );

  const openWarehouseEditor = useCallback(
    (warehouse: Warehouse) => {
      setActiveWarehouse(warehouse);
      setActiveSampleText(warehouseRules[String(warehouse.id)]?.sample || '');
    },
    [warehouseRules]
  );

  const closeWarehouseEditor = useCallback(() => {
    if (savingRef.current) {
      return;
    }
    setActiveWarehouse(null);
    setActiveSampleText('');
  }, []);

  useHardwareBack(useCallback(() => {
    if (!activeWarehouse) return false;
    closeWarehouseEditor();
    // Consume back even while saving so it cannot pop the settings route.
    return true;
  }, [activeWarehouse, closeWarehouseEditor]));

  const handleSaveWarehouseRule = useCallback(async () => {
    if (savingRef.current || !activeWarehouse || !activeParseResult.rule) {
      return;
    }

    const activeWarehouseId = String(activeWarehouse.id);
    const availableWarehouseIds = new Set(warehouses.map((warehouse) => String(warehouse.id)));
    const conflictEntry = Object.entries(warehouseRules).find(([warehouseId, rule]) => {
      return (
        warehouseId !== activeWarehouseId &&
        availableWarehouseIds.has(warehouseId) &&
        doOutboundOrderRulesConflict(activeParseResult.rule!, rule)
      );
    });

    if (conflictEntry) {
      const conflictWarehouse = warehouses.find(
        (warehouse) => String(warehouse.id) === conflictEntry[0]
      );
      alert.showWarning(`该样例会同时匹配 ${conflictWarehouse?.name || '其他仓库'}，请调整后再保存`);
      return;
    }

    savingRef.current = true;
    setSaving(true);
    const visit = visitRef.current;
    try {
      const name = await fetchSaleDispatchSampleWarehouse(activeParseResult.account, activeParseResult.rule.sample);
      if (visit !== visitRef.current) return;
      if (!name) throw new Error('ERP 单据未填写仓库，请核对单据后再保存');
      if (findErpWarehouse(name, warehouses, activeWarehouse)?.id !== activeWarehouse.id) {
        throw new Error(`这张单据在「${activeParseResult.account.name}」账套中属于「${name}」，请选择对应仓库或更换样例。`);
      }
      const nextRules = await saveOutboundWarehouseOrderRule(
        activeWarehouseId,
        activeParseResult.rule
      );
      if (visit !== visitRef.current) return;
      setWarehouseRules(nextRules);
      setActiveWarehouse(null);
      setActiveSampleText('');
      alert.showSuccess(`已保存 ${activeWarehouse.name} 的出库单号样例`);
    } catch (error) {
      if (visit === visitRef.current) alert.showWarning(formatUserFacingErrorMessage(error, '仓库规则保存失败，请重试'));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [activeParseResult, activeWarehouse, alert, warehouseRules, warehouses]);

  const handleClearWarehouseRule = useCallback(async () => {
    if (savingRef.current || !activeWarehouse) {
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      const nextRules = await clearOutboundWarehouseOrderRule(String(activeWarehouse.id));
      setWarehouseRules(nextRules);
      setActiveWarehouse(null);
      setActiveSampleText('');
      alert.showSuccess(`已清空 ${activeWarehouse.name} 的出库单号样例`);
      void feedbackClear();
    } catch (error) {
      logger.error('清空出库单号规则失败:', error);
      alert.showWarning(error instanceof Error ? error.message : '清空样例失败');
      void feedbackClearFailed();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [activeWarehouse, alert]);

  const renderSummary = () => {
    if (!activeParseResult.summary) {
      return (
        <View style={styles.errorHint}>
          <Feather name="alert-circle" size={15} color={theme.error} />
          <Text style={styles.errorHintText}>{activeParseResult.error}</Text>
        </View>
      );
    }

    return (
      <View style={styles.summaryGrid}>
        <View style={styles.summaryPill}>
          <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>
            {activeParseResult.summary.prefix}
          </Text>
          <Text style={styles.summaryLabel} numberOfLines={1}>
            前缀
          </Text>
        </View>
        <View style={styles.summaryPill}>
          <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>
            {activeParseResult.summary.separator}
          </Text>
          <Text style={styles.summaryLabel} numberOfLines={1}>
            分隔符
          </Text>
        </View>
        <View style={styles.summaryPill}>
          <Text style={styles.summaryValue} numberOfLines={1}>
            {activeParseResult.summary.segmentCount}
          </Text>
          <Text style={styles.summaryLabel} numberOfLines={1}>
            字段
          </Text>
        </View>
        <View style={styles.summaryPill}>
          <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>
            {activeParseResult.summary.sequence}
          </Text>
          <Text style={styles.summaryLabel} numberOfLines={1}>
            最后序号
          </Text>
        </View>
      </View>
    );
  };

  const renderListHeader = () => (
    <View>
      <View style={styles.configCard}>
        <View style={styles.configHeader}>
          <View style={[styles.configIcon, { backgroundColor: `${theme.primary}18` }]}>
            <Feather name="sliders" size={20} color={theme.primary} />
          </View>
          <View style={styles.configTitleWrap}>
            <Text style={styles.configTitle}>出库单号规则</Text>
            <Text style={styles.configSubtitle}>
              每个仓库可保存一个真实出库单号样例。实际出库时使用 ERP 单据上的仓库。
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.sectionHeader}>
        <View>
          <Text style={styles.sectionTitle}>仓库绑定</Text>
          <Text style={styles.sectionDesc}>
            已配置 {configuredWarehouseCount}/{warehouses.length} 个仓库
          </Text>
        </View>
      </View>
    </View>
  );

  const renderWarehouse = useCallback(
    ({ item }: { item: Warehouse }) => {
      const rule = warehouseRules[String(item.id)];
      const configured = !!rule;

      return (
        <TouchableOpacity
          accessibilityLabel={`编辑 ${item.name} 的出库单号规则`}
          style={[styles.warehouseCard, configured && styles.warehouseCardConfigured]}
          activeOpacity={0.86}
          onPress={() => openWarehouseEditor(item)}
        >
          <View style={styles.warehouseTopRow}>
            <View style={styles.warehouseNameWrap}>
              <View style={[styles.warehouseIcon, configured && styles.warehouseIconConfigured]}>
                <Feather
                  name={configured ? 'link' : 'box'}
                  size={16}
                  color={configured ? theme.buttonPrimaryText : theme.textSecondary}
                />
              </View>
              <View style={styles.warehouseTextWrap}>
                <View style={styles.warehouseTitleRow}>
                  <Text style={styles.warehouseName} numberOfLines={1}>
                    {item.name}
                  </Text>
                  {item.is_default ? (
                    <View style={styles.defaultBadge}>
                      <Text style={styles.defaultBadgeText}>默认</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.warehouseDesc} numberOfLines={1}>
                  {configured ? rule.sample : '点按设置订单号样例'}
                </Text>
              </View>
            </View>
            <Feather name="chevron-right" size={18} color={theme.textMuted} />
          </View>
        </TouchableOpacity>
      );
    },
    [
      openWarehouseEditor,
      styles.defaultBadge,
      styles.defaultBadgeText,
      styles.warehouseCard,
      styles.warehouseCardConfigured,
      styles.warehouseDesc,
      styles.warehouseIcon,
      styles.warehouseIconConfigured,
      styles.warehouseName,
      styles.warehouseNameWrap,
      styles.warehouseTextWrap,
      styles.warehouseTitleRow,
      styles.warehouseTopRow,
      theme.buttonPrimaryText,
      theme.textMuted,
      theme.textSecondary,
      warehouseRules,
    ]
  );

  if (activeWarehouse) {
    return (
      <MotionContent contentKey={activeWarehouse ? 'editor' : 'list'} direction="fade" style={{ flex: 1 }}><Screen disableAutoScroll backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <View style={[styles.editorScreen, { paddingTop: insets.top }]}>
          <View style={styles.header}>
            <TouchableOpacity
              accessibilityLabel="返回仓库规则列表"
              style={styles.backButton}
              activeOpacity={0.86}
              onPress={closeWarehouseEditor}
            >
              <Feather name="arrow-left" size={20} color={theme.textPrimary} />
            </TouchableOpacity>
            <Text style={styles.title}>编辑订单号样例</Text>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            testID="outbound-order-rule-editor-scroll"
            style={styles.editorScroll}
            contentContainerStyle={[
              { flexGrow: 1 },
              styles.editorContent,
              { paddingBottom: insets.bottom + 100 },
            ]}
          >
            <View style={styles.editorInfoCard}>
              <View style={styles.editorInfoTopRow}>
                <View style={styles.editorBadge}>
                  <Feather name="box" size={18} color={theme.primary} />
                </View>
                <View style={styles.editorTitleWrap}>
                  <Text style={styles.editorTitle}>{activeWarehouse.name}</Text>
                  <Text style={styles.editorSubtitle}>
                    扫描同结构订单号时，APP 会自动切换到这个仓库。
                  </Text>
                </View>
              </View>
            </View>

            <View style={styles.editorInputCard}>
              <Text style={styles.editorInputLabel}>订单号样例</Text>
              <View style={styles.editorInputWrap}>
                <TextInput
                  style={styles.editorInput}
                  value={activeSampleText}
                  onChangeText={setActiveSampleText}
                  placeholder="例如 IO-2000-01-01-01"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  editable={!saving}
                />
              </View>
              <Text style={styles.editorHint}>
                填写本仓的一张真实出库单号，保存时会连接 ERP 核对账套和仓库。
              </Text>
              {renderSummary()}
            </View>

            <AppModalActions
              primaryLabel={saving ? '保存中...' : '保存样例'}
              onPrimaryPress={handleSaveWarehouseRule}
              secondaryLabel="清空样例"
              onSecondaryPress={handleClearWarehouseRule}
              secondaryDisabled={saving}
              primaryDisabled={saving || !activeParseResult.rule}
              containerStyle={styles.editorActions}
            />
          </ScrollView>
        </View>
        {alert.AlertComponent}
      </Screen></MotionContent>
    );
  }

  return (
    <MotionContent contentKey={activeWarehouse ? 'editor' : 'list'} direction="fade" style={{ flex: 1 }}><Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={[styles.container, { paddingTop: insets.top }]}>
        <View style={styles.header}>
          <TouchableOpacity
            accessibilityLabel="返回设置"
            style={styles.backButton}
            activeOpacity={0.86}
            onPress={() => router.back()}
          >
            <Feather name="arrow-left" size={20} color={theme.textPrimary} />
          </TouchableOpacity>
          <Text style={styles.title}>出库单号规则</Text>
        </View>

        <FlatList
          data={warehouses}
          keyExtractor={(item) => String(item.id)}
          renderItem={renderWarehouse}
          refreshing={loading}
          onRefresh={loadData}
          ListHeaderComponent={renderListHeader}
          contentContainerStyle={[
            styles.listContent,
            { paddingBottom: insets.bottom + 100 },
            warehouses.length === 0 && styles.emptyListContent,
          ]}
          ListEmptyComponent={
            <AppEmptyState
              icon="box"
              title="暂无仓库"
              description="请先在仓库档案中创建仓库，再配置出库单号样例。"
              style={styles.emptyContainer}
            />
          }
          ItemSeparatorComponent={() => <View style={styles.itemGap} />}
          showsVerticalScrollIndicator={false}
        />
      </View>
      {alert.AlertComponent}
    </Screen></MotionContent>
  );
}
