import { UiPageHeader } from '@/components/UiRedesign';

import { View, Text, ScrollView } from 'react-native';
import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useTheme } from '@/hooks/useTheme';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { Screen } from '@/components/Screen';
import { createStyles } from './styles';
import { CHANGELOG_DATA } from '@/constants/version';

export default function ChangelogScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const router = useSafeRouter();

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <ScrollView 
        style={styles.container}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={true}
      >
        <UiPageHeader title="更新日志" backLabel="返回上一页" onBack={() => router.back()} style={styles.header} />

        {CHANGELOG_DATA.map((log) => (
          <View key={log.version} style={styles.versionBlock}>
            <View style={styles.versionHeader}>
              <Text style={styles.versionText}>{log.version}</Text>
              <Text style={styles.dateText}>{log.date}</Text>
            </View>
            
            {log.changes.map((change, index) => {
              const tagStyle = change.type === 'feat' 
                ? styles.tagFeat 
                : change.type === 'fix' 
                  ? styles.tagFix 
                  : styles.tagImprove;
              const tagTextStyle = change.type === 'feat'
                ? styles.tagTextFeat
                : change.type === 'fix'
                  ? styles.tagTextFix
                  : styles.tagTextImprove;
              const tagLabel = change.type === 'feat' ? '新增' : change.type === 'fix' ? '修复' : '优化';
              
              return (
                <View key={`${log.version}-${index}`} style={styles.changeItem}>
                  <View style={[styles.changeTag, tagStyle]}>
                    <Text style={tagTextStyle}>{tagLabel}</Text>
                  </View>
                  <Text style={styles.changeText}>{change.text}</Text>
                </View>
              );
            })}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}
