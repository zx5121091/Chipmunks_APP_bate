import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Screen } from '@/components/Screen';
import { AppIcon, type AppIconName, getIconInk } from '@/components/AppIcon';
import { UiTabHeader } from '@/components/UiRedesign';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { WarehouseGuide, shouldShowWarehouseGuide } from '@/components/WarehouseGuide';
import { useCustomAlert } from '@/components/CustomAlert';
import { ModuleColors } from '@/constants/theme';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { usePendingPurchaseReceivePrefetch } from '@/hooks/usePendingPurchaseReceivePrefetch';
import {
  addWarehouse,
  getAllWarehouses,
  getRecentDocumentSummaries,
  hasAnyMaterials,
  initDatabase,
  type RecentDocumentSummary,
} from '@/utils/database';
import {
  loadHomeWorkspaceSnapshot,
  type HomeActiveWork,
  type HomeWorkspaceSnapshot,
} from '@/utils/homeWorkspace';
import { logger } from '@/utils/logger';
import { formatDateTime } from '@/utils/time';
import { withAlpha } from '@/utils/colors';
import { createStyles } from './styles';

interface OperationItem {
  badge?: string;
  color: string;
  icon: AppIconName;
  id: 'outbound' | 'inbound' | 'inventory' | 'stock';
  route: string;
  status: string;
  title: string;
}

const EMPTY_WORKSPACE: HomeWorkspaceSnapshot = {
  activeWork: [],
  pendingReceipts: [],
  pendingReceiptUpdatedAt: '',
};

const getTodayLabel = () =>
  new Intl.DateTimeFormat('zh-CN', {
    day: 'numeric',
    month: 'long',
    weekday: 'short',
  }).format(new Date());

const getWorkByKind = (
  activeWork: readonly HomeActiveWork[],
  kind: HomeActiveWork['kind']
) => activeWork.find((work) => work.kind === kind);

export default function HomeScreen() {
  const { theme, isDark } = useTheme();
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const { styles, operationIconSize } = useResponsiveStyles(theme, createStyles);

  const [showWarehouseGuide, setShowWarehouseGuide] = useState(false);
  const [workspace, setWorkspace] = useState<HomeWorkspaceSnapshot>(EMPTY_WORKSPACE);
  const [recentDocuments, setRecentDocuments] = useState<RecentDocumentSummary[]>([]);

  const moduleColors = theme.isDark ? ModuleColors.dark : ModuleColors.light;

  const navigateToRoute = useCallback(
    (route?: string, params?: Record<string, unknown>) => {
      if (route) {
        router.push(route, params || {});
      }
    },
    [router]
  );

  const loadHomeData = useCallback(async (isCurrent: () => boolean = () => true) => {
    await initDatabase();
    const [nextWorkspace, latestDocuments] = await Promise.all([
      loadHomeWorkspaceSnapshot(),
      getRecentDocumentSummaries(3),
    ]);
    if (isCurrent()) {
      setWorkspace(nextWorkspace);
      setRecentDocuments(latestDocuments);
    }
  }, []);

  usePendingPurchaseReceivePrefetch(loadHomeData);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;

      const run = async () => {
        try {
          await initDatabase();
          const warehouses = await getAllWarehouses();
          try {
            const hasBusinessData = await hasAnyMaterials();
            if (!cancelled) {
              setShowWarehouseGuide(
                shouldShowWarehouseGuide({
                  hasBusinessData,
                  hasWarehouseConfig: warehouses.length > 0,
                })
              );
            }
          } catch (error) {
            logger.error('[首页] 检查本地物料数据失败:', error);
          }
          await loadHomeData(() => !cancelled);
        } catch (error) {
          logger.error('[首页] 加载工作台失败:', error);
        }
      };

      void run();
      return () => {
        cancelled = true;
      };
    }, [loadHomeData])
  );

  const outboundWork = getWorkByKind(workspace.activeWork, 'outbound');
  const inboundWork = getWorkByKind(workspace.activeWork, 'inbound');
  const inventoryWork = getWorkByKind(workspace.activeWork, 'inventory');
  const pendingReceiptCount = workspace.pendingReceipts.length;

  const operations: OperationItem[] = [
    {
      color: moduleColors.outbound,
      icon: 'outboundScan',
      id: 'outbound',
      route: '/outbound',
      status: outboundWork ? `继续 ${outboundWork.title}` : '扫描销售出库单',
      title: '扫码出库',
    },
    {
      badge: pendingReceiptCount > 0 ? String(pendingReceiptCount) : undefined,
      color: moduleColors.inbound,
      icon: 'inboundScan',
      id: 'inbound',
      route: '/purchase-receive',
      status: inboundWork
        ? `继续 ${inboundWork.title}`
        : pendingReceiptCount > 0
          ? `${pendingReceiptCount} 张未审单据`
          : '查看未审采购单',
      title: '采购入库',
    },
    {
      color: moduleColors.inventory,
      icon: 'inventoryCount',
      id: 'inventory',
      route: '/inventory',
      status: inventoryWork ? `继续 ${inventoryWork.detail}` : '新建或继续盘点',
      title: '库存盘点',
    },
    {
      color: moduleColors.materials,
      icon: 'stockQuery',
      id: 'stock',
      route: '/stock-query',
      status: '按型号或存货编码查询',
      title: '库存查询',
    },
  ];

  const handleSkipWarehouseGuide = useCallback(async () => {
    try {
      await initDatabase();
      const warehouses = await getAllWarehouses();
      if (warehouses.length === 0) {
        await addWarehouse({
          description: '系统自动创建，可在仓库档案中修改',
          is_default: true,
          name: '默认仓库',
        });
      }
      setShowWarehouseGuide(false);
      await loadHomeData();
    } catch (error) {
      logger.error('[首页] 创建默认仓库失败:', error);
      alert.showError('创建默认仓库失败，请重试或手动创建仓库');
    }
  }, [alert, loadHomeData]);

  const handleRecentDocumentPress = useCallback(
    (document: RecentDocumentSummary) => {
      if (document.type === 'outbound') {
        navigateToRoute('/orders', { orderNo: document.document_no, warehouseId: document.warehouse_id });
        return;
      }
      navigateToRoute(
        document.type === 'inbound' ? '/inbound-records' : '/inventory-records',
        { documentNo: document.document_no, warehouseId: document.warehouse_id,
          ...(document.type === 'inbound' ? { accountKey: document.erp_account_key ?? '' } : {}) }
      );
    },
    [navigateToRoute]
  );

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']} disableAutoScroll>
      <View style={styles.container}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
        >
          <UiTabHeader title="掌上仓库" subtitle={getTodayLabel()} right={
            <View style={styles.headerStatus}>
              <View style={styles.headerStatusDot} />
              <Text style={styles.headerStatusText}>
                {pendingReceiptCount > 0 ? `待办 ${pendingReceiptCount}` : '工作台'}
              </Text>
            </View>
          } />

          <View style={styles.operationGrid}>
            {operations.map((operation) => (
              <TouchableOpacity
                key={operation.id}
                style={styles.operationCard}
                activeOpacity={0.86}
                onPress={() => navigateToRoute(operation.route)}
                accessibilityRole="button"
                accessibilityLabel={operation.title}
              >
                <View style={[styles.operationIcon, { backgroundColor: withAlpha(operation.color, 0.16) }]}>
                  <AppIcon name={operation.icon} size={operationIconSize} strokeWidth={1.5}
                    color={operation.color} ink={getIconInk(theme)} />
                </View>
                {operation.badge && (
                  <View style={styles.badgeSlot}>
                    <View style={[styles.operationBadge, { backgroundColor: withAlpha(operation.color, isDark ? 0.22 : 0.12) }]}>
                      <Text style={[styles.operationBadgeText, { color: operation.color }]}
                        numberOfLines={1} adjustsFontSizeToFit>
                        {operation.badge}
                      </Text>
                    </View>
                  </View>
                )}
                <Text style={styles.operationTitle}>{operation.title}</Text>
                <Text style={styles.operationStatus} numberOfLines={1}>
                  {operation.status}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <View style={styles.section}>
            <View style={styles.sectionHeading}>
              <Text style={styles.sectionTitle}>最近单据</Text>
              <TouchableOpacity
                style={styles.sectionAction}
                hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
                activeOpacity={0.86}
                onPress={() => navigateToRoute('/document-management')}
                accessibilityRole="button"
                accessibilityLabel="查看全部单据"
              >
                <Text style={styles.sectionActionText}>全部</Text>
                <AppIcon name="chevron-right" size={15} color={theme.primary} />
              </TouchableOpacity>
            </View>

            <View style={styles.recentList}>
              {recentDocuments.length > 0 ? (
                recentDocuments.map((document, index) => {
                  const color =
                    document.type === 'outbound'
                      ? moduleColors.outbound
                      : document.type === 'inbound'
                        ? moduleColors.inbound
                        : moduleColors.inventory;
                  const label =
                    document.type === 'outbound'
                      ? '出库'
                      : document.type === 'inbound'
                        ? '入库'
                        : '盘点';
                  return (
                    <TouchableOpacity
                      key={`${document.type}:${document.warehouse_id || 'none'}:${document.document_no}:${document.erp_account_key || ''}`}
                      style={[styles.recentRow, index > 0 && styles.rowDivider]}
                      activeOpacity={0.86}
                      onPress={() => handleRecentDocumentPress(document)}
                      accessibilityRole="button"
                      accessibilityLabel={`${label}单据 ${document.document_no}`}
                    >
                      <View style={[styles.recentMarker, { backgroundColor: color }]} />
                      <View style={styles.recentBody}>
                        <View style={styles.recentTitleRow}>
                          <Text style={styles.recentNo} numberOfLines={1}>
                            {document.document_no}
                          </Text>
                          <Text style={[styles.recentType, { color, backgroundColor: withAlpha(color, isDark ? 0.18 : 0.08) }]}>{label}</Text>
                        </View>
                        <Text style={styles.recentMeta} numberOfLines={1}>
                          {document.subject || document.warehouse_name || '仓库单据'} ·{' '}
                          {formatDateTime(document.created_at)}
                        </Text>
                      </View>
                      <AppIcon name="chevron-right" size={17} color={theme.textSecondary} />
                    </TouchableOpacity>
                  );
                })
              ) : (
                <TouchableOpacity
                  style={styles.recentEmpty}
                  activeOpacity={0.86}
                  onPress={() => navigateToRoute('/document-management')}
                >
                  <View style={styles.recentEmptyText}>
                    <Text style={styles.recentEmptyTitle}>暂无最近单据</Text>
                    <Text style={styles.recentEmptySubtitle}>完成作业后会显示在这里</Text>
                  </View>
                  <AppIcon name="chevron-right" size={17} color={theme.textSecondary} />
                </TouchableOpacity>
              )}
            </View>
          </View>
        </ScrollView>

      </View>

      <WarehouseGuide
        visible={showWarehouseGuide}
        onSkip={() => {
          void handleSkipWarehouseGuide();
        }}
        onGoToSettings={() => {
          setShowWarehouseGuide(false);
          navigateToRoute('/warehouse-management');
        }}
      />
      {alert.AlertComponent}
    </Screen>
  );
}
