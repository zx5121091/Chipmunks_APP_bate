import { StyleSheet, Text, View } from 'react-native';
import { AppIcon, getIconInk } from '@/components/AppIcon';
import { AppModal } from '@/components/AppModal';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { APP_MODAL_SIDE_MARGIN } from '@/constants/modal';
import { BorderRadius, BorderWidth, Spacing, Typography, type Theme } from '@/constants/theme';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { withAlpha } from '@/utils/colors';
import { scaleControlSize } from '@/utils/responsive';

interface WarehouseGuideProps {
  visible: boolean;
  onSkip: () => void;
  onGoToSettings: () => void;
}

export function WarehouseGuide({ visible, onSkip, onGoToSettings }: WarehouseGuideProps) {
  const { theme } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);

  return (
    <AppModal visible={visible} transparent animationType="fade" onRequestClose={onSkip}>
      <AppModalViewport style={styles.overlay}>
        <AppModalCard
          title="欢迎使用掌上仓库"
          size="auto"
          bodyStyle={styles.content}
          footer={
            <>
              <AppModalActions
                containerStyle={styles.actions}
                secondaryLabel="跳过并继续"
                onSecondaryPress={onSkip}
                primaryLabel="去建仓库"
                onPrimaryPress={onGoToSettings}
              />
              <View style={styles.skipHint}>
                <AppIcon name="info" size={14} color={theme.textMuted} />
                <Text style={styles.skipHintText}>
                  跳过后系统会自动创建“默认仓库”，后续可在仓库档案中修改名称和说明。
                </Text>
              </View>
            </>
          }
        >
          <View style={styles.iconContainer}>
            <AppIcon name="package" size={scaleControlSize(46)} color={theme.accent} ink={getIconInk(theme)} />
          </View>
          <Text style={styles.description}>请先创建仓库，再开始入库、出库和盘点作业。</Text>
        </AppModalCard>
      </AppModalViewport>
    </AppModal>
  );
}

export function shouldShowWarehouseGuide(options: {
  hasBusinessData: boolean;
  hasWarehouseConfig: boolean;
}): boolean {
  return !options.hasBusinessData && !options.hasWarehouseConfig;
}

const createStyles = (theme: Theme) => StyleSheet.create({
  overlay: {
    padding: APP_MODAL_SIDE_MARGIN,
    backgroundColor: theme.overlay,
  },
  content: {
    alignItems: 'center',
    paddingTop: Spacing.md,
    gap: Spacing.md,
  },
  iconContainer: {
    width: scaleControlSize(72),
    height: scaleControlSize(72),
    borderRadius: BorderRadius.lg,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: withAlpha(theme.accent, 0.12),
  },
  description: {
    ...Typography.body,
    textAlign: 'center',
    color: theme.textSecondary,
  },
  actions: { marginTop: 0 },
  skipHint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginTop: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.lg,
    borderWidth: BorderWidth.thin,
    backgroundColor: theme.backgroundTertiary,
    borderColor: theme.border,
    gap: Spacing.xs,
  },
  skipHintText: {
    flex: 1,
    ...Typography.caption,
    color: theme.textSecondary,
  },
});
