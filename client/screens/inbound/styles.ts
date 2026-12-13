import { createErpProgressStyles } from '@/components/ErpProgressCard';
import { createWarehouseScanListStyles } from '@/components/WarehouseScanList';
import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, BorderWidth, Theme, Typography } from '@/constants/theme';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { withAlpha } from '@/utils/colors';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';

export const createStyles = (theme: Theme) => StyleSheet.create({
  container: { flex: 1 },

  ...createWarehouseScanListStyles({ roomyEmpty: true }),

  // 已确认状态的样式
  itemConfirmed: {
    backgroundColor: withAlpha(theme.success, 0.15),
  },

  itemModelConfirmed: {
    color: theme.success,
  },

  // 聚合项容器
  itemContainer: {
    marginHorizontal: Spacing.sm,
    marginTop: Spacing.xs,
    borderRadius: UI_REDESIGN_TOKENS.radius.control,
    backgroundColor: theme.backgroundDefault,
    borderWidth: BorderWidth.thin,
    borderColor: theme.borderLight,
    overflow: 'hidden',
  },

  // 聚合项主行（两行布局）
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: Spacing.md,
    paddingHorizontal: Spacing.sm,
    backgroundColor: theme.backgroundDefault,
  },

  // 勾选框
  checkbox: {
    width: MIN_TOUCH_TARGET,
    minHeight: MIN_TOUCH_TARGET,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // 型号内容区域
  modelContent: {
    flex: 1,
  },

  // 型号文字
  itemModel: {
    ...Typography.smallMedium,
    fontWeight: '700',
    color: theme.textPrimary,
  },

  // 版本号（第二行）
  itemBatch: {
    ...Typography.caption,
    color: theme.textSecondary,
    marginTop: 1,
  },

  // 数量（右侧）
  itemQty: {
    ...Typography.title,
    fontVariant: ['tabular-nums'],
    fontWeight: '700',
    color: theme.primary,
    marginLeft: Spacing.sm,
  },

  itemQtyConfirmed: {
    color: theme.success,
  },

  // 明细容器
  detailsContainer: {
    backgroundColor: theme.backgroundTertiary,
    marginLeft: Spacing.xl,
    marginRight: Spacing.sm,
    marginTop: Spacing.xs,
    marginBottom: Spacing.sm,
    borderRadius: BorderRadius.sm,
    paddingHorizontal: Spacing.sm,
    paddingVertical: Spacing.xs,
  },

  // 明细项
  detailItem: {
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    marginVertical: 2,
    borderRadius: BorderRadius.sm,
  },

  // 明细文本
  detailText: {
    ...Typography.small,
    color: theme.textSecondary,
    lineHeight: Typography.small.lineHeight,
  },

  ...createErpProgressStyles(theme),

  erpLineDetailItem: {
    paddingVertical: Spacing.sm,
    paddingHorizontal: Spacing.sm,
    borderBottomWidth: BorderWidth.thin,
    borderBottomColor: theme.borderLight,
  },
});
