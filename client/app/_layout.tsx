import { OtaStartup } from '@/components/OtaStartup';
import { MotionContent } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import '../global.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Stack } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import * as SplashScreen from 'expo-splash-screen';
import { ActivityIndicator, AppState, Platform, ScrollView, StyleSheet, Text, View, type AppStateStatus } from 'react-native';
import {
  checkpointDatabaseInBackground,
  ensureDatabaseConnectionReady,
  importDatabaseFile,
  initDatabase,
} from '@/utils/database';
import { Provider } from '@/components/Provider';
import { APP_MOTION } from '@/constants/motion';
import { useAppMotion } from '@/hooks/useAppMotion';
import { Spacing, Typography } from '@/constants/theme';
import { getUiActionColors, getUiPrimaryLight, UI_REDESIGN_TOKENS } from '@/constants/uiRedesign';
import { logger } from '@/utils/logger';
import {
  initSoundSetting,
  pauseFeedbackForAppInactive,
  resumeFeedbackAfterAppActive,
} from '@/utils/feedback';
import { useTheme } from '@/hooks/useTheme';
import { MIN_TOUCH_TARGET } from '@/utils/responsive';
import {
  AUTO_NAS_BACKUP_CHECK_INTERVAL_MS,
  maybeRunAutoNasBackup,
} from '@/utils/autoNasBackup';
import { setSyncConnectionActive } from '@/utils/syncConnection';
import { ANDROID_PACKAGE } from '@/constants/version';
import { clearInstalledApkCache } from '@/utils/apkUpdateCache';

SplashScreen.setOptions({ duration: APP_MOTION.enter, fade: true });

void SplashScreen.preventAutoHideAsync().catch((error) => {
  logger.warn('[App] prevent splash auto hide failed:', error);
});

// Database startup may take time before the OTA receipt can be saved.
const appStartedAt = new Date().toISOString();
const STACK_ROUTES = [
  '(tabs)',
  'inbound',
  'purchase-receive',
  'outbound',
  'inventory',
  'stock-query',
  'inbound-records',
  'inventory-records',
  'orders',
  'warehouse-management',
  'rules',
  'rule-diagnostics',
  'custom-fields',
  'outbound-order-rules',
  'inventory-binding',
  'internal-labels',
  'detail',
  'settings-tools',
  'app-updates',
  'help',
  'changelog',
  'privacy-policy',
] as const;

export const unstable_settings = {
  initialRouteName: '(tabs)',
};

const getErrorMessage = (error: unknown): string => {
  return error instanceof Error ? error.message : String(error || '未知错误');
};

type DatabaseGateScreenProps = {
  databaseInitializing: boolean;
  databaseInitError: unknown;
  onRetryInitializeDatabase: () => void;
};

function DatabaseGateButton({ label, onPress, primary = false }: {
  label: string;
  onPress: () => void;
  primary?: boolean;
}) {
  const { theme } = useTheme();
  const { color, ...surface } = getUiActionColors(theme, primary ? 'primary' : 'secondary');
  return (
    <TouchableOpacity
      accessibilityRole="button"
      activeOpacity={0.86}
      onPress={onPress}
      style={[
        databaseGateStyles.actionButton,
        { ...surface, borderWidth: UI_REDESIGN_TOKENS.border.thin, borderRadius: UI_REDESIGN_TOKENS.radius.control },
        primary && getUiPrimaryLight(theme),
      ]}
    >
      <Text style={[databaseGateStyles.actionText, { color }]}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function DatabaseGateScreen({
  databaseInitializing,
  databaseInitError,
  onRetryInitializeDatabase,
}: DatabaseGateScreenProps) {
  const { theme } = useTheme();
  const actionInProgress = useRef(false);
  const [backup, setBackup] = useState<DocumentPicker.DocumentPickerAsset>();
  const [restoreActivity, setRestoreActivity] = useState<'picking' | 'restoring'>();
  const [restoreMessage, setRestoreMessage] = useState('');

  const pickBackup = async () => {
    if (actionInProgress.current) return;
    actionInProgress.current = true;
    setRestoreMessage('');
    setRestoreActivity('picking');
    try {
      const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (!result.canceled) setBackup(result.assets[0]);
    } catch (error) {
      setRestoreMessage(`无法选择备份文件：${getErrorMessage(error)}`);
    } finally {
      actionInProgress.current = false;
      setRestoreActivity(undefined);
    }
  };

  const restoreBackup = async () => {
    if (!backup || actionInProgress.current) return;
    actionInProgress.current = true;
    setRestoreActivity('restoring');
    setRestoreMessage('');
    try {
      const result = await importDatabaseFile(backup, { recoverAtStartup: true });
      setBackup(undefined);
      if (result.success) {
        onRetryInitializeDatabase();
      } else {
        setRestoreMessage(result.message);
      }
    } catch (error) {
      setBackup(undefined);
      setRestoreMessage(`恢复数据库失败：${getErrorMessage(error)}`);
    } finally {
      actionInProgress.current = false;
      setRestoreActivity(undefined);
    }
  };

  const retry = () => {
    if (actionInProgress.current) return;
    setRestoreMessage('');
    onRetryInitializeDatabase();
  };

  return (
    <MotionContent contentKey={databaseInitializing} direction="fade" style={[databaseGateStyles.container, { backgroundColor: theme.backgroundRoot }]}>
      {databaseInitializing || restoreActivity ? (
        <View style={databaseGateStyles.centerContent}>
          <ActivityIndicator size="large" color={theme.primary} />
          <Text style={[databaseGateStyles.initializingText, { color: theme.textPrimary }]}>
            {databaseInitializing ? '正在初始化数据库' : restoreActivity === 'picking' ? '正在选择备份文件' : '正在恢复数据库'}
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={databaseGateStyles.errorContent}>
          <Text style={[databaseGateStyles.errorTitle, { color: theme.textPrimary }]}>
            数据库初始化失败
          </Text>
          <Text style={[databaseGateStyles.errorMessage, { color: theme.textSecondary }]}>
            {getErrorMessage(databaseInitError)}
          </Text>
          {restoreMessage ? (
            <Text accessibilityLiveRegion="polite" style={[databaseGateStyles.errorMessage, { color: theme.textPrimary }]}>
              {restoreMessage}
            </Text>
          ) : null}
          {backup ? (
            <>
              <Text style={[databaseGateStyles.errorMessage, { color: theme.textPrimary }]}>
                {backup.name}
              </Text>
              <Text style={[databaseGateStyles.errorMessage, { color: theme.textSecondary }]}>
                恢复后，本机数据库中的记录将替换为这份备份中的记录。
              </Text>
              <DatabaseGateButton label="确认恢复" onPress={restoreBackup} primary />
              <DatabaseGateButton label="取消" onPress={() => setBackup(undefined)} />
            </>
          ) : (
            <>
              <DatabaseGateButton label="重试初始化" onPress={retry} primary />
              {Platform.OS !== 'web' && <DatabaseGateButton label="从备份恢复" onPress={pickBackup} />}
            </>
          )}
        </ScrollView>
      )}
    </MotionContent>
  );
}

const databaseGateStyles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    padding: Spacing.xl,
  },
  centerContent: {
    alignItems: 'center',
    gap: Spacing.sm,
  },
  errorContent: {
    flexGrow: 1,
    gap: Spacing.sm,
    justifyContent: 'center',
  },
  initializingText: {
    ...Typography.bodyMedium,
    fontWeight: '700',
  },
  errorTitle: {
    ...Typography.h4,
    fontWeight: '800',
  },
  errorMessage: {
    ...Typography.small,
  },
  actionButton: {
    alignItems: 'center',
    alignSelf: 'flex-start',
    justifyContent: 'center',
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.sm,
  },
  actionText: {
    ...Typography.smallMedium,
    fontWeight: '700',
  },
});

function AppNavigator() {
  const reduced = useAppMotion();
  const { theme } = useTheme();
  return <Stack screenOptions={{ headerShown: false, animation: reduced ? 'none' : 'slide_from_right',
    animationDuration: APP_MOTION.page, contentStyle: { backgroundColor: theme.backgroundRoot } }}>
    {STACK_ROUTES.map(routeName => <Stack.Screen key={routeName} name={routeName} />)}
  </Stack>;
}

export default function RootLayout() {
  const [databaseReady, setDatabaseReady] = useState(false);
  const [databaseInitError, setDatabaseInitError] = useState<unknown>(null);
  const [databaseInitializing, setDatabaseInitializing] = useState(true);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    // Android 覆盖安装可能结束原进程，下一次启动时核对已有缓存。
    void clearInstalledApkCache(ANDROID_PACKAGE).catch(() => {
      logger.warn('[App] 已安装APK缓存清理暂未完成');
    });
  }, []);

  const initializeDatabase = useCallback(async () => {
    try {
      logger.log('[App] initializing database...');
      await Promise.all([initDatabase(), initSoundSetting()]);
      logger.log('[App] database initialized');
      setDatabaseReady(true);
    } catch (error) {
      setDatabaseReady(false);
      setDatabaseInitError(error);
      logger.error('[App] database initialization failed:', error);
    } finally {
      setDatabaseInitializing(false);
    }
  }, []);

  useEffect(() => {
    // 等首页或数据库错误页显示后再关闭启动画面，避免中间闪白。
    if (!databaseInitializing) {
      void SplashScreen.hideAsync().catch((error) => {
        logger.warn('[App] hide splash failed:', error);
      });
    }
  }, [databaseInitializing]);

  const retryInitializeDatabase = useCallback(() => {
    setDatabaseInitializing(true);
    setDatabaseInitError(null);
    void initializeDatabase();
  }, [initializeDatabase]);

  useEffect(() => {
    const initTimer = setTimeout(() => {
      void initializeDatabase();
    }, 0);

    return () => {
      clearTimeout(initTimer);
    };
  }, [initializeDatabase]);

  useEffect(() => {
    if (!databaseReady) {
      return undefined;
    }

    let currentAppState = AppState.currentState;
    setSyncConnectionActive(currentAppState === 'active' || currentAppState == null);
    let checkpointInFlight = false;
    let resumeCheckInFlight = false;
    let lastCheckpointAt = 0;
    let lastResumeCheckAt = 0;
    const runAutoNasBackupCheck = (trigger: string) => {
      void maybeRunAutoNasBackup(trigger)
        .then((result) => {
          if (result.status === 'failed') {
            logger.warn(`[App] ${trigger} auto NAS backup failed:`, result.message);
            return;
          }

          if (result.status === 'skipped' && result.reason !== 'not-due') {
            logger.log(`[App] ${trigger} auto NAS backup skipped:`, result.reason);
          }
        })
        .catch((error) => {
          logger.warn(`[App] ${trigger} auto NAS backup check crashed:`, error);
        });
    };

    runAutoNasBackupCheck('app-ready');

    const runLifecycleCheckpoint = async (nextAppState: AppStateStatus) => {
      const now = Date.now();
      if (checkpointInFlight || now - lastCheckpointAt < 2000) {
        return;
      }

      checkpointInFlight = true;
      try {
        logger.log(`[App] lifecycle checkpoint before ${nextAppState}`);
        await checkpointDatabaseInBackground();
        lastCheckpointAt = Date.now();
        logger.log('[App] lifecycle checkpoint completed');
      } catch (error) {
        logger.warn('[App] lifecycle checkpoint failed:', error);
      } finally {
        checkpointInFlight = false;
      }
    };

    const runLifecycleResumeCheck = async () => {
      const now = Date.now();
      if (resumeCheckInFlight || now - lastResumeCheckAt < 1000) {
        return;
      }

      resumeCheckInFlight = true;
      try {
        logger.log('[App] lifecycle resume check started');
        await ensureDatabaseConnectionReady('[App] resume database check');
        // 声音设置与语音预热不应阻塞唤醒后的备份补查。
        void resumeFeedbackAfterAppActive();
        lastResumeCheckAt = Date.now();
        runAutoNasBackupCheck('app-active');
        logger.log('[App] lifecycle resume check completed');
      } catch (error) {
        logger.warn('[App] lifecycle resume check failed:', error);
      } finally {
        resumeCheckInFlight = false;
      }
    };

    const subscription = AppState.addEventListener('change', (nextAppState) => {
      const previousAppState = currentAppState;
      const appStateChanged = previousAppState !== nextAppState;
      const shouldCheckpoint = appStateChanged && nextAppState !== 'active';
      const shouldResumeCheck = appStateChanged && nextAppState === 'active';
      currentAppState = nextAppState;
      setSyncConnectionActive(nextAppState === 'active');

      if (shouldCheckpoint) {
        void pauseFeedbackForAppInactive();
        runAutoNasBackupCheck(`app-${nextAppState}`);
        void runLifecycleCheckpoint(nextAppState);
      }
      if (shouldResumeCheck) {
        void runLifecycleResumeCheck();
      }
    });

    const autoBackupTimer = setInterval(() => {
      if (currentAppState === 'active') {
        runAutoNasBackupCheck('app-active-interval');
      }
    }, AUTO_NAS_BACKUP_CHECK_INTERVAL_MS);

    return () => {
      clearInterval(autoBackupTimer);
      subscription.remove();
      setSyncConnectionActive(false);
    };
  }, [databaseReady]);

  if (!databaseReady) {
    return (
      <Provider>
        <DatabaseGateScreen
          databaseInitializing={databaseInitializing}
          databaseInitError={databaseInitError}
          onRetryInitializeDatabase={retryInitializeDatabase}
        />
      </Provider>
    );
  }

  return (
    <Provider>
      <AppNavigator />
      <OtaStartup startedAt={appStartedAt} />
    </Provider>
  );
}
