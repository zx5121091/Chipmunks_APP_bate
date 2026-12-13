import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useMemo } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { AppIcon, getIconInk, type AppIconName } from '@/components/AppIcon';
import { ModuleColors } from '@/constants/theme';
import { withAlpha } from '@/utils/colors';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { AnimatedCard } from '@/components/AnimatedCard';
import { UiTabHeader } from '@/components/UiRedesign';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useCustomAlert } from '@/components/CustomAlert';
import { createStyles } from './styles';

type DocumentCard = {
  id: 'orders' | 'inbound' | 'inventory';
  title: string;
  description: string;
  icon: AppIconName;
  route?: string;
  tone: 'primary' | 'muted';
};

export default function DocumentManagementScreen() {
  const { theme, isDark } = useTheme();
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const styles = useResponsiveStyles(theme, createStyles);
  const moduleColors = isDark ? ModuleColors.dark : ModuleColors.light;

  const cards = useMemo<DocumentCard[]>(
    () => [
      {
        id: 'orders',
        title: '出库订单',
        description: '查询当前、当天及历史出库订单和明细',
        icon: 'file-text',
        route: '/orders',
        tone: 'primary',
      },
      {
        id: 'inbound',
        title: '入库记录',
        description: '按仓库查看入库单及明细，可删除本机记录',
        icon: 'log-in',
        route: '/inbound-records',
        tone: 'primary',
      },
      {
        id: 'inventory',
        title: '盘点记录',
        description: '按账套查看盘点单及明细，可删除本机记录',
        icon: 'check-square',
        route: '/inventory-records',
        tone: 'primary',
      },
    ],
    []
  );

  const handleCardPress = (card: DocumentCard) => {
    if (card.route) {
      router.push(card.route);
      return;
    }

    alert.showAlert(
      '功能待完善',
      `${card.title}管理入口已预留，下一步会补查看、删除和重新同步能力。`,
      [{ text: '知道了' }],
      'warning'
    );
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']} disableAutoScroll>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <UiTabHeader title="单据管理" subtitle="查看出库订单、入库记录和盘点记录" />

        <View style={styles.cardList}>
          {cards.map((card) => {
            const isPrimary = card.tone === 'primary';
            const color = moduleColors[card.id === 'orders' ? 'outbound' : card.id];
            return (
              <AnimatedCard key={card.id} disablePressAnimation onPress={() => handleCardPress(card)}>
                <View style={[styles.card, !isPrimary && styles.cardMuted]}>
                  <View style={[styles.iconBox, isPrimary ? {
                    backgroundColor: withAlpha(color, 0.16),
                    borderColor: withAlpha(color, 0.12),
                  } : styles.iconBoxMuted]}>
                    <AppIcon
                      name={card.icon}
                      ink={getIconInk(theme)}
                      size={26}
                      color={isPrimary ? color : theme.textSecondary}
                    />
                  </View>

                  <View style={styles.cardTextBlock}>
                    <View style={styles.cardTitleRow}>
                      <Text style={styles.cardTitle}>{card.title}</Text>
                    </View>
                    <Text style={styles.cardDescription}>{card.description}</Text>
                  </View>

                  <AppIcon
                    name={card.route ? 'chevron-right' : 'clock'}
                    size={17}
                    color={isPrimary ? theme.textSecondary : theme.textMuted}
                  />
                </View>
              </AnimatedCard>
            );
          })}
        </View>
      </ScrollView>

      {alert.AlertComponent}
    </Screen>
  );
}
