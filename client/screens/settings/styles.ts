import { Dimensions, StyleSheet } from 'react-native';
import { withAlpha } from '@/utils/colors';
import { Spacing, BorderRadius, Theme, getStatusTextColors, Typography } from '@/constants/theme';
import { APP_MODAL_MAX_WIDTH } from '@/constants/modal';
import { UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { scaleControlSize } from '@/utils/responsive';

const getBaseStyles = (theme: Theme) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: theme.isDark ? theme.backgroundRoot : 'transparent',
  },
  scrollContent: {
    paddingHorizontal: UI_REDESIGN_TOKENS.spacing.pageX,
    paddingTop: Spacing.sm,
    paddingBottom: Spacing.xl,
  },
  settingsOverview: {
    gap: Spacing.sm,
  },
  settingsGroupPanel: {
    gap: Spacing.xs,
    paddingHorizontal: Spacing.xs,
    paddingBottom: Spacing.xs,
  },
  modalContent: {
    width: '100%',
    maxWidth: APP_MODAL_MAX_WIDTH,
    maxHeight: '85%',
  },
  modalBody: {
    paddingBottom: 0,
  },
  modalScrollArea: { flex: 1, minHeight: 0 },
  modalActions: {
    marginTop: 0,
  },
  aboutCard: {
    backgroundColor: theme.backgroundDefault,
    borderRadius: UI_REDESIGN_TOKENS.radius.card,
    borderWidth: UI_REDESIGN_TOKENS.border.thin,
    borderColor: theme.border,
    overflow: 'hidden',
    alignItems: 'center',
  },
  aboutAppSection: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
  },
  aboutLogo: {
    width: scaleControlSize(24),
    height: scaleControlSize(24),
    borderRadius: BorderRadius.sm,
    backgroundColor: withAlpha(theme.primary, 0.08),
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: Spacing.xs,
  },
  aboutAppName: {
    ...Typography.bodyMedium,
    fontWeight: '700',
    color: theme.textPrimary,
    marginRight: Spacing.sm,
  },
  aboutVersionBadge: {
    backgroundColor: withAlpha(theme.primary, 0.08),
    paddingHorizontal: Spacing.lg,
    paddingVertical: 4,
    borderRadius: BorderRadius.sm,
  },
  aboutVersionText: {
    ...Typography.formLabel,
    color: theme.primary,
  },
  aboutDivider: {
    width: '100%',
    height: StyleSheet.hairlineWidth,
    backgroundColor: theme.border,
  },
  aboutDetailsSection: {
    width: '100%',
    paddingHorizontal: Spacing.lg,
    paddingVertical: 4,
  },
  aboutDetailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
    paddingVertical: 2,
  },
  aboutDetailIconWrapper: {
    width: scaleControlSize(20),
    alignItems: 'center',
    marginRight: Spacing.xs,
  },
  aboutDetailLabel: {
    ...Typography.formLabel,
    fontWeight: '400',
    color: theme.textSecondary,
    width: scaleControlSize(64),
  },
  aboutDetailRight: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  aboutDetailValue: {
    ...Typography.formLabel,
    color: theme.textPrimary,
    fontWeight: '500',
    flex: 1,
    textAlign: 'center',
  },
  aboutDetailAccessorySpacer: {
    width: scaleControlSize(12),
  },
  helpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    gap: Spacing['2xl'],
  },
  helpEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 32,
    paddingVertical: 4,
  },
  helpIconWrapper: {
    marginRight: Spacing.xs,
  },
  helpText: {
    ...Typography.formLabel,
    fontWeight: '400',
    color: theme.textMuted,
    marginRight: Spacing.xs,
  },
  changelogIconWrapper: {
    marginRight: Spacing.xs,
  },
  changelogText: {
    ...Typography.formLabel,
    fontWeight: '400',
    color: theme.textMuted,
    marginRight: Spacing.xs,
  },
  updateModalOverlay: {
    flex: 1,
    backgroundColor: theme.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.lg,
  },
  updateModalBodyContent: {
    paddingBottom: Spacing.sm,
  },
  updateModalFooter: {
    gap: Spacing.md,
  },
  updateVersionInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.lg,
  },
  updateVersionLabel: {
    ...Typography.body,
    color: theme.textMuted,
    marginRight: Spacing.sm,
  },
  updateVersionText: {
    ...Typography.stat,
    fontWeight: '700',
    color: getStatusTextColors(theme).success,
  },
  updateChangelogTitle: {
    ...Typography.smallMedium,
    color: theme.textPrimary,
    marginBottom: Spacing.sm,
  },
  dialogError: {
    ...Typography.body,
    color: getStatusTextColors(theme).error,
    marginBottom: Spacing.sm,
  },
  updateChangelogText: {
    ...Typography.dialogNote,
    color: theme.textSecondary,
  },
  progressBarContainer: {
    width: '100%',
    height: 8,
    backgroundColor: theme.backgroundTertiary,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressBar: {
    height: '100%',
    backgroundColor: theme.success,
    borderRadius: 4,
  },
  updateProgressStatus: {
    marginTop: Spacing.sm,
  },
  updateProgressHidden: {
    opacity: 0,
  },
  progressText: {
    ...Typography.small,
    color: theme.textPrimary,
    fontWeight: '500',
    textAlign: 'center',
  },
  restartModalOverlay: {
    flex: 1,
    backgroundColor: withAlpha(theme.textPrimary, 0.5),
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: Spacing.xl,
    paddingVertical: Spacing.md,
  },
  restartModalContent: {
    width: '100%',
    maxWidth: APP_MODAL_MAX_WIDTH,
  },
  restartModalBody: {
    alignItems: 'center',
  },
  restartModalIcon: {
    width: scaleControlSize(80),
    height: scaleControlSize(80),
    borderRadius: scaleControlSize(40),
    backgroundColor: withAlpha(theme.accent, 0.1),
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Spacing.lg,
  },
  restartModalWarningContainer: {
    backgroundColor: withAlpha(theme.warning, 0.1),
    borderRadius: BorderRadius.md,
    padding: Spacing.md,
    width: '100%',
    alignItems: 'center',
  },
  restartModalWarningTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
    marginBottom: Spacing.xs,
  },
  restartModalWarning: {
    ...Typography.title,
    color: getStatusTextColors(theme).warning,
    textAlign: 'center',
  },
  restartModalWarningSub: {
    ...Typography.small,
    color: getStatusTextColors(theme).warning,
    textAlign: 'center',
  },
});

// 最终合并结果的缓存 key
interface StylesCache {
  theme: Theme;
  sw: number;
  sh: number;
  windowWidth: number;
  windowHeight: number;
  density: number;
  result: ReturnType<typeof getBaseStyles>;
}
let stylesCache: StylesCache | null = null;

export const createStyles = (
  theme: Theme,
  screenWidth?: number,
  screenHeight?: number
) => {
  const sw = screenWidth ?? 0;
  const sh = screenHeight ?? 0;
  const { width: windowWidth, height: windowHeight, scale: density } = Dimensions.get('window');

  // FontScale 由原生文字组件应用，工厂未额外乘该值；密度则会影响像素取整。
  // 参数尺寸、真实窗口和像素密度都影响结果，只保留这一层缓存，避免旧子缓存覆盖新输入。
  if (
    stylesCache &&
    stylesCache.theme === theme &&
    stylesCache.sw === sw &&
    stylesCache.sh === sh &&
    stylesCache.windowWidth === windowWidth &&
    stylesCache.windowHeight === windowHeight &&
    stylesCache.density === density
  ) {
    return stylesCache.result;
  }

  const result = getBaseStyles(theme);
  stylesCache = { theme, sw, sh, windowWidth, windowHeight, density, result };
  return result;
};
