import { OtaUpdatePanel } from '@/screens/app-updates';
import { UpdateAction, UpdatePanel } from '@/screens/app-updates/UpdatePanel';
import { UiPageHeader } from '@/components/UiRedesign';
import { MotionCollapse } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { AppState, View, Text, useWindowDimensions, Platform, Linking, InteractionManager, ScrollView } from 'react-native';
import { useFocusEffect, useNavigation } from 'expo-router';
import { useIsFocused } from 'expo-router/react-navigation';
import * as Updates from 'expo-updates';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as DocumentPicker from 'expo-document-picker';
import { logger } from '@/utils/logger';
import {
  importBackupData,
  getConfigStats,
  importDatabaseFile,
  type BackupData,
  isBackupDataShape,
} from '@/utils/database';
import { formatDateTimeExport } from '@/utils/time';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { AppModalActions } from '@/components/AppModalActions';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { ApkUpdateDialog, DraftArchiveDialog, type ApkInstallStage } from './SettingsDialogs';
import { UiListItem, UiListSection } from '@/components/UiRedesign';
import { createStyles } from './styles';
import { AnimatedButton } from '@/components/AnimatedButton';
import { Spacing } from '@/constants/theme';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { AppIcon, type AppIconName } from '@/components/AppIcon';
import { useCustomAlert } from '@/components/CustomAlert';
import { scaleControlSize } from '@/utils/responsive';
import {
  APP_VERSION,
  ANDROID_PACKAGE,
  ANDROID_VERSION_CODE,
  APP_NAME,
  COMPANY_NAME,
  COMPANY_WEBSITE,
  AUTHOR,
  ICP_FILING_NUMBER,
  ICP_FILING_URL,
  SELF_UPDATE_ENABLED,
} from '@/constants/version';
import { feedbackBackupResult, initSoundSetting, isSoundEnabled, setSoundEnabled, subscribeSoundSetting } from '@/utils/feedback';
import {
  getSyncConnectionSnapshot,
  refreshSyncConnection,
  subscribeSyncConnection,
} from '@/utils/syncConnection';
import { NETWORK_CONFIG } from '@/constants/config';
import { compareVersions, getUpdateServer } from '@/utils/update';
import { ApkUpdateManifestError, fetchApkUpdateManifest, resolveApkDownloadUrls } from '@/utils/apkUpdateRoutes';
import { ApkDownloadError, downloadApkFromRoutes } from '@/utils/apkUpdateDownload';
import {
  clearInstalledApkCache, getApkCacheDownloadUri, readCachedApk, rememberDownloadedApk, type ApkCacheTarget,
} from '@/utils/apkUpdateCache';
import { artifactFromDownload, probeApkUpdateArtifact } from '@/utils/apkUpdateArtifact';
import * as IntentLauncher from 'expo-intent-launcher';
import { useToast } from '@/utils/toast';
import {
  listIsolatedWorkDrafts, restoreIsolatedWorkDraft, type IsolatedWorkDraft,
} from '@/utils/workDraftIsolation';
import {
  createRealtimeDatabaseBackupFile,
  createRealtimeDatabaseBackupToNas,
  uploadDatabaseBackupToNas,
} from '@/utils/nasBackup';
import { describeBackupDiagnostic, readBackupDiagnostic, type BackupDiagnostic } from '@/utils/backupDiagnostic';
import { BackendApiError, backendJsonRequest, buildErpProxyPath } from '@/utils/backendApi';
import {
  ERP_ACCOUNTS,
  isErpAccountAvailable,
  type ErpAccountConfig,
  type ErpAccountKey,
} from '@/utils/erpAccounts';
import { formatUserFacingErrorMessage } from '@/utils/userFacingError';

const FileSystem = FileSystemLegacy;

type SettingsGroupId = 'system' | 'erp' | 'rules' | 'backup' | 'about';

type ErpConnectionStatus = 'idle' | 'checking' | 'connected' | 'warning' | 'error' | 'unavailable';

type ErpConnectionState = {
  message: string;
  status: ErpConnectionStatus;
  tokenExpiryText?: string;
};
type ErpConnectionStates = Record<ErpAccountKey, ErpConnectionState>;

type ErpHealthResponse = {
  accountKey?: ErpAccountKey;
  appKeyConfigured?: boolean;
  appSecretConfigured?: boolean;
  appTicketCached?: boolean;
  businessReady?: boolean;
  lastTokenRefreshError?: string;
  lastTokenRefreshErrorAt?: string;
  lastTokenRefreshSucceededAt?: string;
  messageReady?: boolean;
  messageSecretConfigured?: boolean;
  messageRecentlyReceived?: boolean;
  lastMessageReceivedAt?: string;
  openTokenConfigured?: boolean;
  openTokenExpired?: boolean;
  openTokenExpiresAt?: string;
  ready?: boolean;
  refreshTokenConfigured?: boolean;
  refreshTokenExpired?: boolean;
  refreshTokenExpiresAt?: string;
  success?: boolean;
  tokenAutoRefreshEnabled?: boolean;
  tokenOrgMatches?: boolean;
  tokenRefreshReady?: boolean;
};

const ERP_HEALTH_PATH = buildErpProxyPath('/api/erp/health');
const ERP_AUTO_CHECK_TTL_MS = 5 * 60 * 1000;
const ERP_HEALTH_CHECK_TIMEOUT_MS = 8_000;
const ERP_HEALTH_CHECK_DELAYS_MS = [0, 3_000, 12_000, 30_000];
const ERP_HEALTH_RETRYABLE_STATUS_CODES = new Set([429, 502, 503, 504]);
let cachedErpConnectionStates: ErpConnectionStates | null = null;
let lastErpConnectionCheckAt = 0;

function waitForErpRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

const getUpdateRequestErrorMessage = (error: unknown): string => {
  return formatUserFacingErrorMessage(error, '检查更新失败，请稍后重试');
};

const backupDatabaseToNasForUpdate = async (stage: string) => {
  const backupResult = await createRealtimeDatabaseBackupToNas({
    timeoutMs: 15000,
    source: 'online-update',
  });
  logger.log(`[update] ${stage} 数据库已备份到 NAS:`, backupResult.fileName);
  return backupResult;
};

export default function SettingsScreen({ updatesOnly = false, tabSelected = true }: { updatesOnly?: boolean; tabSelected?: boolean }) {
  const { theme, isDark } = useTheme();
  const isFocused = useIsFocused();
  const navigation = useNavigation();
  const router = useSafeRouter();
  const alert = useCustomAlert();
  const showSettingsLoadError = alert.showError;
  const closeAlert = alert.close;
  const { ToastContainer } = useToast();

  // 窗口及像素密度变化都必须使包含响应式 token 的样式快照失效。
  const { width: screenWidth, height: screenHeight, scale: screenScale } = useWindowDimensions();

  // 根据屏幕尺寸动态创建样式
  const styles = useMemo(
    () => createStyles(theme, screenWidth, screenHeight),
    // createStyles reads pixel density via Dimensions for token rounding; it is an indirect dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [theme, screenWidth, screenHeight, screenScale]
  );

  // 配置统计
  const [configStats, setConfigStats] = useState({
    rules: 0,
    customFields: 0,
    inventoryBindings: 0,
    warehouses: 0,
  });
  const [dbBackupLoading, setDbBackupLoading] = useState(false);
  const [dbRestoreLoading, setDbRestoreLoading] = useState(false);
  const databaseFileOperation = useRef(false);
  const [backupDiagnostic, setBackupDiagnostic] = useState<BackupDiagnostic | null>(null);
  const [backupDiagnosticFailed, setBackupDiagnosticFailed] = useState(false);
  const diagnosticRequest = useRef(0);
  const [expandedSettingsGroup, setExpandedSettingsGroup] = useState<SettingsGroupId | null>(null);
  const settingsScroll = useRef<ScrollView>(null);
  const scrollOffset = useRef(0);
  const resumeOffset = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (updatesOnly) return;
    if (!tabSelected) {
      scrollOffset.current = 0;
      resumeOffset.current = 0;
      settingsScroll.current?.scrollTo({ y: 0, animated: false });
      queueMicrotask(() => setExpandedSettingsGroup(null));
    } else if (!isFocused) {
      // A pushed route covers the settings tab without changing the selected tab.
      resumeOffset.current = scrollOffset.current;
    } else if (resumeOffset.current !== null) {
      const y = resumeOffset.current;
      const frame = requestAnimationFrame(() => {
        settingsScroll.current?.scrollTo({ y, animated: false });
        resumeOffset.current = null;
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [tabSelected, isFocused, updatesOnly]);
  const [erpConnectionStates, setErpConnectionStates] = useState<
    Record<ErpAccountKey, ErpConnectionState>
  >(() =>
    cachedErpConnectionStates ?? Object.fromEntries(
      ERP_ACCOUNTS.map((account) => [
        account.key,
        isErpAccountAvailable(account)
          ? { message: '尚未检测后端', status: 'idle' as const }
          : { message: '账套尚未开放', status: 'unavailable' as const },
      ])
    ) as Record<ErpAccountKey, ErpConnectionState>
  );
  const erpCheckController = useRef<AbortController | null>(null);

  // 数据库恢复后的重启提示弹窗
  const [showRestartModal, setShowRestartModal] = useState(false);
  const [restartMessage, setRestartMessage] = useState('数据库已恢复到备份状态，需要立即重启应用后才能继续安全使用。');
  const [draftError, setDraftError] = useState('');
  const [draftArchives, setDraftArchives] = useState<IsolatedWorkDraft[]>([]);
  const [draftArchiveModalVisible, setDraftArchiveModalVisible] = useState(false);
  const [selectedDraftArchiveId, setSelectedDraftArchiveId] = useState<string | null>(null);
  const [restoringDraftArchive, setRestoringDraftArchive] = useState(false);

  // 电脑同步配置
  const syncConnection = useSyncExternalStore(
    subscribeSyncConnection,
    getSyncConnectionSnapshot,
    getSyncConnectionSnapshot
  );
  const connectionStatus = syncConnection.status;
  const syncConfig = syncConnection.config || { ip: '', port: NETWORK_CONFIG.DEFAULT_PORT };

  // 声音开关
  const soundEnabled = useSyncExternalStore(subscribeSoundSetting, isSoundEnabled, isSoundEnabled);

  // 各数据类型的同步状态

  // 在线更新相关状态
  const [updateModalVisible, setUpdateModalVisible] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const checkingUpdateRef = useRef(false);
  const settingsVisit = useRef(0);
  const pendingBackupVoice = useRef<{ result: 'uploaded' | 'localOnly'; expiresAt: number } | null>(null);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const downloadingRef = useRef(false);
  useEffect(() => {
    const unsubscribe = navigation.addListener('blur', () => {
      settingsVisit.current += 1;
      pendingBackupVoice.current = null;
      checkingUpdateRef.current = false;
      setCheckingUpdate(false);
      if (!downloadingRef.current) setUpdateModalVisible(false);
      setDraftArchiveModalVisible(false);
      closeAlert();
    });
    return () => {
      settingsVisit.current += 1;
      pendingBackupVoice.current = null;
      unsubscribe();
    };
  }, [closeAlert, navigation]);
  const [apkError, setApkError] = useState('');
  const [cachedApkReady, setCachedApkReady] = useState(false);
  const [apkInstallStage, setApkInstallStage] = useState<ApkInstallStage>('checking');
  const [updateInfo, setUpdateInfo] = useState<{
    version: string;
    downloadUrls: string[];
    changelog: string;
    forceUpdate: boolean;
    cacheTarget: ApkCacheTarget;
  } | null>(null);

  // 加载数据
  const loadData = useCallback(async () => {
    await listIsolatedWorkDrafts().then(setDraftArchives).catch(error => {
      logger.warn('[设置] 读取恢复前作业副本失败:', error);
    });
    const [stats] = await Promise.all([
      getConfigStats(),
      initSoundSetting(),
    ]);
    setConfigStats(stats);
    await refreshSyncConnection();
  }, []);

  const loadAutoBackupStatus = useCallback(async () => {
    const request = ++diagnosticRequest.current;
    try {
      const diagnostic = await readBackupDiagnostic();
      if (diagnosticRequest.current !== request) return;
      setBackupDiagnostic(diagnostic);
      setBackupDiagnosticFailed(false);
    } catch (error) {
      if (diagnosticRequest.current !== request) return;
      logger.warn('[设置] 加载自动备份状态失败:', error);
      setBackupDiagnosticFailed(true);
    }
  }, []);

  const checkErpConnections = useCallback(
    async (options: { force?: boolean } = {}): Promise<void> => {
      if (erpCheckController.current) {
        if (!options.force) return;
        erpCheckController.current.abort();
      }
      const cacheAgeMs = Date.now() - lastErpConnectionCheckAt;
      if (
        !options.force &&
        cachedErpConnectionStates &&
        !Object.values(cachedErpConnectionStates).some(state => state.status === 'error') &&
        cacheAgeMs >= 0 &&
        cacheAgeMs < ERP_AUTO_CHECK_TTL_MS
      ) {
        setErpConnectionStates(cachedErpConnectionStates);
        return;
      }

      let states = Object.fromEntries(
        ERP_ACCOUNTS.map((account) => [
          account.key,
          isErpAccountAvailable(account)
            ? { message: '正在检测后端', status: 'checking' as const }
            : { message: '账套尚未开放', status: 'unavailable' as const },
        ])
      ) as ErpConnectionStates;
      setErpConnectionStates(states);

      const controller = new AbortController();
      erpCheckController.current = controller;
      try {
        const retryKeys = new Set<ErpAccountKey>();
        let retryAfterDelayMs = 0;
        const checkAccount = async (account: ErpAccountConfig): Promise<[ErpAccountKey, ErpConnectionState]> => {
          if (!isErpAccountAvailable(account)) {
            return [account.key, { message: '账套尚未开放', status: 'unavailable' }];
          }

          try {
            const health = await backendJsonRequest<ErpHealthResponse>(ERP_HEALTH_PATH, {
              baseUrl: account.backendBaseUrl,
              erpAccountKey: account.key,
              method: 'GET',
              signal: controller.signal,
              timeoutMs: ERP_HEALTH_CHECK_TIMEOUT_MS,
            });
            if (health.accountKey && health.accountKey !== account.key) {
              throw new Error(
                `后端账套不匹配：请求 ${account.name}，服务器返回 ${health.accountKey}`
              );
            }
            if (!health.success) {
              throw new Error('后端健康检查未通过');
            }

            const configurationIssues: string[] = [];
            if (!health.appKeyConfigured || !health.appSecretConfigured) {
              configurationIssues.push('应用凭据');
            }
            if (!health.openTokenConfigured) {
              configurationIssues.push('Token');
            } else if (health.openTokenExpired) {
              configurationIssues.push('Token已过期');
            }
            if (health.tokenOrgMatches === false) {
              configurationIssues.push('Token账套不匹配');
            }

            const maintenanceIssues: string[] = [];
            if (health.tokenAutoRefreshEnabled === false) {
              maintenanceIssues.push('自动续期未开启');
            } else if (health.tokenAutoRefreshEnabled === true) {
              if (!health.refreshTokenConfigured) {
                maintenanceIssues.push('缺少刷新Token');
              } else if (health.refreshTokenExpired) {
                maintenanceIssues.push('刷新Token已过期');
              }
            }

            const refreshErrorAt = health.lastTokenRefreshErrorAt
              ? Date.parse(health.lastTokenRefreshErrorAt)
              : Number.NaN;
            const refreshSucceededAt = health.lastTokenRefreshSucceededAt
              ? Date.parse(health.lastTokenRefreshSucceededAt)
              : Number.NaN;
            if (
              health.lastTokenRefreshError &&
              Number.isFinite(refreshErrorAt) &&
              (!Number.isFinite(refreshSucceededAt) || refreshErrorAt > refreshSucceededAt)
            ) {
              maintenanceIssues.push('最近自动续期失败');
            }

            const messageReady = health.messageReady ?? health.messageSecretConfigured;
            const messageIssue = messageReady === false ? '消息密钥未配置' : '';
            const messageWaitingForTicket =
              messageReady === true && !health.appTicketCached && !health.messageRecentlyReceived;

            const tokenExpiry = health.openTokenExpiresAt
              ? new Date(health.openTokenExpiresAt).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : '';
            const tokenExpiryText =
              health.openTokenConfigured && tokenExpiry
                ? `Token${health.openTokenExpired ? '已到期' : '到期'}：${tokenExpiry}`
                : undefined;

            if (configurationIssues.length > 0) {
              return [
                account.key,
                {
                  message: `配置与凭证待完善：${configurationIssues.join('、')}`,
                  status: 'warning',
                  tokenExpiryText,
                },
              ];
            }

            if (maintenanceIssues.length > 0 || messageIssue) {
              return [
                account.key,
                {
                  message: `配置与凭证可用 · ${[...maintenanceIssues, messageIssue]
                    .filter(Boolean)
                    .join('、')}`,
                  status: 'warning',
                  tokenExpiryText,
                },
              ];
            }

            const readyParts = ['配置与凭证正常'];
            if (
              health.tokenAutoRefreshEnabled === true &&
              health.tokenRefreshReady !== false
            ) {
              readyParts.push('续期正常');
            }
            readyParts.push(
              messageWaitingForTicket ? '等待AppTicket' : '消息正常'
            );

            return [
              account.key,
              {
                message: readyParts.join(' · '),
                status: 'connected',
                tokenExpiryText,
              },
            ];
          } catch (error) {
            // Retry transport failures and temporary server throttling/outages only.
            if (
              (error instanceof Error && error.name === 'BackendNetworkError') ||
              (error instanceof BackendApiError && ERP_HEALTH_RETRYABLE_STATUS_CODES.has(error.status))
            ) {
              retryKeys.add(account.key);
              if (error instanceof BackendApiError && error.retryAfterMs !== undefined) {
                retryAfterDelayMs = Math.max(retryAfterDelayMs, error.retryAfterMs);
              }
            }
            if (!controller.signal.aborted) logger.warn(`[ERP对接] ${account.name} 健康检查失败:`, error);
            return [
              account.key,
              {
                message: formatUserFacingErrorMessage(error, '无法连接后端'),
                status: 'error',
              },
            ];
          }
        };
        let accounts = ERP_ACCOUNTS;
        for (const delayMs of ERP_HEALTH_CHECK_DELAYS_MS) {
          const retryDelayMs = Math.max(delayMs, retryAfterDelayMs);
          if (retryDelayMs > 0) await waitForErpRetry(retryDelayMs, controller.signal);
          if (controller.signal.aborted) return;
          retryKeys.clear();
          retryAfterDelayMs = 0;
          await Promise.all(accounts.map(async account => {
            const [key, state] = await checkAccount(account);
            if (controller.signal.aborted) return;
            states = { ...states, [key]: state };
            setErpConnectionStates(states);
          }));
          if (controller.signal.aborted) return;
          cachedErpConnectionStates = states;
          lastErpConnectionCheckAt = Date.now();
          if (!retryKeys.size || (AppState.currentState != null && AppState.currentState !== 'active')) break;
          accounts = accounts.filter(account => retryKeys.has(account.key));
        }
      } finally {
        if (erpCheckController.current === controller) erpCheckController.current = null;
      }
    },
    []
  );

  useFocusEffect(useCallback(() => {
    if (updatesOnly) return;
    const cancelCheck = () => {
      const controller = erpCheckController.current;
      erpCheckController.current = null;
      controller?.abort();
      return Boolean(controller);
    };
    let lastAppState = AppState.currentState ?? 'active';
    let interrupted = false;
    if (lastAppState === 'active') void checkErpConnections();
    else {
      setErpConnectionStates((previous) => Object.fromEntries(
        ERP_ACCOUNTS.map(({ key }) => [
          key, previous[key].status === 'checking'
            ? { message: '尚未检测后端', status: 'idle' }
            : previous[key],
        ])
      ) as ErpConnectionStates);
    }
    const subscription = AppState.addEventListener('change', nextState => {
      const resumed = nextState === 'active' && lastAppState !== 'active';
      lastAppState = nextState;
      if (nextState !== 'active') interrupted = cancelCheck() || interrupted;
      else if (resumed) {
        // Android 分享返回时，回执可能早于前台事件。只在这次设置页内补报一次。
        const pending = pendingBackupVoice.current;
        pendingBackupVoice.current = null;
        if (pending && Date.now() < pending.expiresAt) {
          const visit = settingsVisit.current;
          void Promise.resolve().then(() => {
            if (visit === settingsVisit.current && AppState.currentState === 'active') {
              void feedbackBackupResult(pending.result);
            }
          });
        }
        void checkErpConnections({ force: interrupted || Boolean(erpCheckController.current) });
        interrupted = false;
      }
    });
    return () => {
      subscription.remove();
      cancelCheck();
    };
  }, [checkErpConnections, updatesOnly]));

  useFocusEffect(
    useCallback(() => {
      if (updatesOnly) return;
      let active = true;
      const task = InteractionManager.runAfterInteractions(() => {
        void loadData().catch((error) => {
          logger.error('[设置] 加载设置数据失败:', error);
          if (active) showSettingsLoadError('设置数据加载失败，请重新进入页面');
        });
        void loadAutoBackupStatus();
      });
      return () => {
        active = false;
        diagnosticRequest.current += 1;
        task.cancel();
      };
    }, [loadAutoBackupStatus, loadData, showSettingsLoadError, updatesOnly])
  );

  // ==================== 在线更新功能 ====================

  const reconcileInstalledApk = () => clearInstalledApkCache(ANDROID_PACKAGE).catch(() => {
    logger.warn('[update] 已安装APK缓存清理暂未完成');
    return false;
  });

  // 检查更新
  const checkForUpdate = async () => {
    if (checkingUpdateRef.current || downloadingRef.current) return;
    checkingUpdateRef.current = true;
    const visit = settingsVisit.current;
    setCheckingUpdate(true);
    setDownloadProgress(0);
    try {
      if (Platform.OS === 'android') await reconcileInstalledApk();
      // Keep the persistent NAS backup destination unchanged; APK routing is read-only.
      const baseUrl = (await getUpdateServer()).trim().replace(/\/+$/, '');
      const { data, manifestBaseUrl } = await fetchApkUpdateManifest(baseUrl, { androidPackage: ANDROID_PACKAGE });
      if (visit !== settingsVisit.current) return;

      // 比较版本号
      const currentVersion = APP_VERSION.replace(/^V/, '');
      const latestVersion = (data.version || '0.0.0').replace(/^V/, '');

      const isNewVersion = compareVersions(latestVersion, currentVersion) > 0;

      if (isNewVersion) {
        if (typeof data.versionCode !== 'number' || !Number.isInteger(data.versionCode) || data.versionCode <= ANDROID_VERSION_CODE) {
          alert.showWarning('NAS 上的安装编号未高于当前版本，请核对 version.json 和 APK 后重试。');
          return;
        }
        // 处理 changelog：可能是数组（旧格式）或对象数组（新格式）
        let changelogText = '优化用户体验';
        if (Array.isArray(data.changelog)) {
          // 新格式：数组 [{version, date, changes}]
          changelogText =
            data.changelog[0]?.changes
              ?.map((c: { type: string; text: string }) => `${c.text}`)
              .join('\n') || '优化用户体验';
        } else if (typeof data.changelog === 'string') {
          // 旧格式：字符串
          changelogText = data.changelog;
        }

        const downloadUrls = resolveApkDownloadUrls(data.downloadUrl, data.downloadUrls, manifestBaseUrl, baseUrl);
        const artifact = Platform.OS === 'android' ? await probeApkUpdateArtifact(downloadUrls) : null;
        const cacheTarget: ApkCacheTarget = {
          androidPackage: ANDROID_PACKAGE, versionCode: data.versionCode, version: latestVersion,
          ...(artifact || {}),
        };
        // A transient HEAD failure preserves the cache registry; it cannot
        // establish that a previously downloaded file is still the same APK.
        const cachedApk = artifact ? await readCachedApk(cacheTarget).catch(() => null) : null;
        if (visit !== settingsVisit.current) return;
        setCachedApkReady(Boolean(cachedApk));
        setUpdateInfo({
          version: latestVersion,
          downloadUrls,
          changelog: changelogText,
          forceUpdate: data.forceUpdate === true,
          cacheTarget,
        });
        setApkError('');
        setUpdateModalVisible(true);
      } else {
        alert.showSuccess(`当前已是最新版本 (${APP_VERSION})`);
      }
    } catch (error) {
      if (visit !== settingsVisit.current) return;
      if (error instanceof ApkUpdateManifestError && error.failures.every(failure => failure.reason === 'package')) {
        alert.showWarning('NAS 上的更新清单不是当前正式版。请先上传包含正确包名的 version.json 和对应 APK，再检查更新。');
      } else {
        const errorMessage = getUpdateRequestErrorMessage(error);
        logger.error('检查更新失败:', errorMessage);
        alert.showError(`检查更新失败：${errorMessage}。请确认网络可访问更新服务器。`);
      }
    } finally {
      if (visit === settingsVisit.current) {
        checkingUpdateRef.current = false;
        setCheckingUpdate(false);
      }
    }
  };

  // 下载并安装更新
  const downloadAndInstall = async () => {
    if (!updateInfo || downloadingRef.current || checkingUpdateRef.current) return;

    setApkError('');
    // Android 平台检查
    if (Platform.OS !== 'android') {
      setApkError('目前仅支持 Android 系统更新');
      return;
    }

    downloadingRef.current = true;
    setDownloading(true);
    setDownloadProgress(0);
    setApkInstallStage('checking');

    let openingInstaller = false;
    try {
      await reconcileInstalledApk();
      const artifact = await probeApkUpdateArtifact(updateInfo.downloadUrls);
      const cacheTarget: ApkCacheTarget = {
        androidPackage: updateInfo.cacheTarget.androidPackage,
        versionCode: updateInfo.cacheTarget.versionCode,
        version: updateInfo.cacheTarget.version,
        ...(artifact || {}),
      };
      const cachedApk = artifact ? await readCachedApk(cacheTarget).catch(() => null) : null;
      setCachedApkReady(Boolean(cachedApk));
      let downloadedApkUri = cachedApk?.uri;
      if (!downloadedApkUri) {
        const apkUri = await getApkCacheDownloadUri();
        setApkInstallStage('downloading');
        let downloadedArtifact: ReturnType<typeof artifactFromDownload> = null;
        downloadedApkUri = await downloadApkFromRoutes(updateInfo.downloadUrls, apkUri, {
          onProgress: fraction => setDownloadProgress(Math.round(fraction * 100)),
          onDownloaded: result => {
            const identity = artifactFromDownload(result.headers);
            downloadedArtifact = identity?.expectedSize === result.size ? identity : null;
          },
        });
        // Register completion before backup/installation so either may be
        // retried after cancellation or restart without downloading again.
        // Never assign primary HEAD metadata to a fallback route's bytes.
        const completedTarget: ApkCacheTarget = {
          androidPackage: cacheTarget.androidPackage, versionCode: cacheTarget.versionCode, version: cacheTarget.version,
          ...(downloadedArtifact || {}),
        };
        const remembered = await rememberDownloadedApk(completedTarget, downloadedApkUri);
        setCachedApkReady(remembered.persisted === true);
      }

      setDownloadProgress(100);
      setApkInstallStage('backup');
      try {
        // Reusing an APK never reuses a database backup: work may have been
        // recorded since the last time the user cancelled the installer.
        await backupDatabaseToNasForUpdate('安装前');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error || '未知错误');
        setApkError(
          `安装前 NAS 数据库备份失败：${message}。请稍后再试，避免覆盖安装时丢失当前出库数据。`
        );
        return;
      }

      setApkInstallStage('installer');
      openingInstaller = true;
      const installUri =
        typeof FileSystem.getContentUriAsync === 'function'
          ? await FileSystem.getContentUriAsync(downloadedApkUri)
          : downloadedApkUri;

      await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
        data: installUri,
        type: 'application/vnd.android.package-archive',
        flags: 1,
      });
      // 返回也可能是取消安装，清理以 Android 实际安装的文件为准。
      if (await reconcileInstalledApk()) setCachedApkReady(false);
    } catch (error) {
      if (error instanceof ApkDownloadError) {
        setApkError(error.message);
        return;
      }
      if (!openingInstaller) {
        logger.warn('[update] 安装包准备或完整性校验失败');
        setApkError('安装包准备或完整性校验失败，请重新检查更新后重试，并确认存储空间充足。');
        return;
      }
      logger.error('安装程序打开失败:', getUpdateRequestErrorMessage(error));
      const message = error instanceof Error ? error.message : String(error || '');
      const installHint = message ? `\n原因：${message}` : '';
      setApkError(`安装程序打开失败，请确认已允许本应用安装未知来源应用${installHint}`);
    } finally {
      downloadingRef.current = false;
      setDownloading(false);
    }
  };

  // 处理数据库文件备份
  const handleDatabaseBackup = async () => {
    if (databaseFileOperation.current) return;
    if (Platform.OS === 'web') {
      alert.showError('Web 平台不支持数据库文件备份，请在 Android 设备上使用此功能');
      return;
    }

    alert.showConfirm(
      '备份数据库文件',
      '一份 .db 文件包含业务数据、已保存的作业进度、规则、提示音和连接设置。\n\n备份含连接凭据，请仅保存到受限 NAS 或可信设备。',
      async () => {
        if (databaseFileOperation.current) return;
        databaseFileOperation.current = true;
        const visit = settingsVisit.current;
        pendingBackupVoice.current = null;
        setDbBackupLoading(true);
        try {
          const { localFilePath } = await createRealtimeDatabaseBackupFile({
            timeoutMs: 15000,
          });

          let nasUploaded = false;
          let nasMessage: string;

          try {
            const nasBackupResult = await uploadDatabaseBackupToNas(localFilePath, {
              source: 'manual-export',
            });
            nasUploaded = true;
            nasMessage = `已备份到 NAS：${nasBackupResult.fileName}`;
            void loadAutoBackupStatus();
          } catch (error) {
            nasMessage = `NAS 备份失败：${error instanceof Error ? error.message : '请检查连接后重试'}`;
            logger.error('NAS 数据库备份失败:', error);
          }

          let shareOpened = false;
          let shareMessage = '本机不支持文件分享。';
          try {
            if (await Sharing.isAvailableAsync()) {
              await Sharing.shareAsync(localFilePath, {
                mimeType: 'application/x-sqlite3',
                dialogTitle: '保存数据库备份',
              });
              shareOpened = true;
              shareMessage = '分享窗口已打开。如已另存，请到所选位置核对文件。';
            }
          } catch (error) {
            shareMessage = `文件分享失败：${error instanceof Error ? error.message : '请重试'}`;
            logger.error('数据库备份文件分享失败:', error);
          }
          alert.showAlert(
            '数据库备份结果',
            `${nasMessage}\n\n应用内副本已生成。${shareMessage}`,
            [{ text: '确定' }],
            nasUploaded && shareOpened ? 'success' : !nasUploaded && !shareOpened ? 'error' : 'warning'
          );
          if (visit === settingsVisit.current) {
            const result = nasUploaded ? 'uploaded' : 'localOnly';
            if (AppState.currentState == null || AppState.currentState === 'active') {
              void feedbackBackupResult(result);
            } else if (shareOpened) {
              pendingBackupVoice.current = { result, expiresAt: Date.now() + 5000 };
            }
          }
        } catch (error) {
          logger.error('数据库备份失败:', error);
          const message = error instanceof Error ? error.message : '备份失败，请重试';
          alert.showError(message);
          if (visit === settingsVisit.current) void feedbackBackupResult('failed');
        } finally {
          databaseFileOperation.current = false;
          setDbBackupLoading(false);
        }
      },
      false
    );
  };

  const restoreLegacyConfiguration = async (backup: BackupData) => {
    const result = await importBackupData(backup);
    if (!result.success) {
      alert.showError(result.message);
      return;
    }

    await loadData();
    const summary = `旧配置已恢复。解析规则 ${result.stats?.rules ?? 0} 条，仓库 ${result.stats?.warehouses ?? 0} 个。`;
    if (result.warnings?.length) {
      alert.showWarning([summary, ...result.warnings].join('\n'));
    } else {
      alert.showSuccess(summary);
    }
  };

  const restoreDatabaseBackup = async (asset: DocumentPicker.DocumentPickerAsset) => {
    const result = await importDatabaseFile(asset);
    if (!result.success) {
      if (result.needRestart) {
        setRestartMessage(result.message);
        setShowRestartModal(true);
      } else {
        alert.showError(result.message);
      }
      return;
    }

    const legacyNotice = result.missingPortableSettings
      ? '\n\n这份旧数据库未包含新版的作业进度、提示音、出库单号规则和连接设置。适用的现有设置会保留。旧配置文件也可在此入口导入。'
      : '';
    if (result.needRestart) {
      setRestartMessage(`数据库已恢复。重启应用后生效。恢复前的未完成作业可在设置的「恢复前作业副本」中核对。${legacyNotice}`);
      setShowRestartModal(true);
    } else {
      alert.showSuccess(result.message + legacyNotice);
      await loadData();
    }
  };

  const handleDatabaseRestore = async () => {
    if (databaseFileOperation.current) return;
    if (Platform.OS === 'web') {
      alert.showError('Web 平台不支持数据库文件恢复，请在 Android 设备上使用此功能');
      return;
    }

    databaseFileOperation.current = true;
    setDbRestoreLoading(true);
    try {
      const selection = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (selection.canceled || !selection.assets.length) return;
      const asset = selection.assets[0];
      let legacyBackup: BackupData | undefined;
      if (/\.json$/i.test(asset.name.trim()) || asset.mimeType === 'application/json') {
        const contents = await FileSystem.readAsStringAsync(asset.uri, { encoding: FileSystem.EncodingType.UTF8 });
        let parsed: unknown;
        try {
          parsed = JSON.parse(contents);
        } catch {
          alert.showError('无效的旧配置文件');
          return;
        }
        if (!isBackupDataShape(parsed)) {
          alert.showError('无效的旧配置文件');
          return;
        }
        legacyBackup = parsed;
      }
      const message = legacyBackup
        ? `文件：${asset.name}\n备份时间：${formatDateTimeExport(legacyBackup.backupTime)}\n\n此文件将恢复旧版配置。订单、物料绑定和其他业务记录会保留。`
        : `文件：${asset.name}\n\n还原备份中的业务数据、作业进度和设置。请确认文件来源和备份时间。\n\n恢复前会备份当前数据库，并保留本机的未完成作业副本。`;
      alert.showAlert(
        legacyBackup ? '导入旧配置文件' : '确认恢复数据库',
        message,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '导入',
            style: 'destructive',
            onPress: async () => {
              if (databaseFileOperation.current) return;
              databaseFileOperation.current = true;
              setDbRestoreLoading(true);
              try {
                if (legacyBackup) {
                  await restoreLegacyConfiguration(legacyBackup);
                } else {
                  await restoreDatabaseBackup(asset);
                }
              } catch (error) {
                logger.error('恢复失败:', error);
                alert.showError('恢复失败，请重试');
              } finally {
                databaseFileOperation.current = false;
                setDbRestoreLoading(false);
              }
            },
          },
        ],
        'error'
      );
    } catch (error) {
      logger.error('读取备份文件失败:', error);
      alert.showError('无法读取备份文件');
    } finally {
      databaseFileOperation.current = false;
      setDbRestoreLoading(false);
    }
  };

  const handleRestoreDraftArchive = () => {
    const archive = draftArchives.find(item => item.id === selectedDraftArchiveId);
    if (!archive || restoringDraftArchive) return;
    alert.showConfirm('核对后恢复未完成作业',
      `副本时间：${formatDateTimeExport(archive.createdAt)}\n对应恢复文件：${archive.databaseFileName}\n\n这份作业可能晚于当前数据库备份。请核对原单、实物和数量。恢复后仍需在作业页按现行规则处理，不会直接生成正式业务记录。`,
      async () => {
        setDraftError('');
        setRestoringDraftArchive(true);
        try {
          await restoreIsolatedWorkDraft(archive.id);
          setDraftArchives(previous => previous.filter(item => item.id !== archive.id));
          setDraftArchiveModalVisible(false);
          setRestartMessage('未完成作业副本已恢复。请先重启应用，清除旧页面和待核对队列的内存状态，再进入原作业页核对后继续。');
          setShowRestartModal(true);
        } catch (error) {
          setDraftError(error instanceof Error && error.message ? error.message : '恢复作业副本失败，原副本仍保留');
        } finally { setRestoringDraftArchive(false); }
      }, false, '确认恢复');
  };

  // 是否可以同步
  const syncTarget = syncConfig.ip
    ? `${syncConfig.ip}:${syncConfig.port || NETWORK_CONFIG.DEFAULT_PORT}`
    : '未配置';
  const syncAssistantStatus = useMemo(() => {
    if (connectionStatus === 'success') {
      return {
        title: '同步助手已连接',
        desc: `电脑端 ${syncTarget} 可接收 Excel 文件`,
        color: theme.success,
        icon: 'check-circle' as AppIconName,
      };
    }

    if (connectionStatus === 'testing') {
      return {
        title: '正在连接同步助手',
        desc: `正在检测 ${syncTarget}`,
        color: theme.primary,
        icon: 'loader' as AppIconName,
      };
    }

    if (connectionStatus === 'error' || connectionStatus === 'disconnected') {
      return {
        title: '同步助手未连接',
        desc: '正在自动重试，请确认同步助手已启动，且手机和电脑在同一网络',
        color: theme.error,
        icon: 'alert-circle' as AppIconName,
      };
    }

    return {
      title: '配置本地同步助手',
      desc: '填写电脑 IP 和端口，连接成功后可同步 Excel 到电脑',
      color: theme.textMuted,
      icon: 'monitor' as AppIconName,
    };
  }, [connectionStatus, syncTarget, theme.error, theme.primary, theme.success, theme.textMuted]);

  const erpChecking = Object.values(erpConnectionStates).some(item => item.status === 'checking');
  const erpConnectionSummary = useMemo(() => {
    const availableAccounts = ERP_ACCOUNTS.filter(isErpAccountAvailable);
    const connectedCount = availableAccounts.filter(
      (account) => erpConnectionStates[account.key].status === 'connected'
    ).length;
    if (erpChecking) {
      return '正在检测服务器配置与凭证状态';
    }
    if (availableAccounts.length === 0) {
      return '尚未开放ERP账套';
    }
    if (availableAccounts.every((account) => erpConnectionStates[account.key].status === 'idle')) {
      return '尚未检测服务器配置与凭证状态';
    }
    return `服务器配置与凭证状态：${connectedCount}/${availableAccounts.length} 套正常`;
  }, [erpConnectionStates, erpChecking]);

  const erpConnectionGroupColor = useMemo(() => {
    const statuses = Object.values(erpConnectionStates).map((item) => item.status);

    if (statuses.includes('error')) {
      return theme.error;
    }
    if (statuses.includes('warning')) {
      return theme.warning;
    }
    if (statuses.includes('checking')) {
      return theme.primary;
    }
    if (statuses.includes('connected')) {
      return theme.success;
    }
    return theme.textMuted;
  }, [
    erpConnectionStates,
    theme.error,
    theme.primary,
    theme.success,
    theme.textMuted,
    theme.warning,
  ]);

  const getErpConnectionVisual = useCallback(
    (status: ErpConnectionStatus) => {
      switch (status) {
        case 'connected':
          return { color: theme.success, icon: 'check-circle' as const, label: '正常' };
        case 'checking':
          return { color: theme.primary, icon: 'loader' as const, label: '检测中' };
        case 'warning':
          return { color: theme.warning, icon: 'alert-triangle' as const, label: '待配置' };
        case 'error':
          return { color: theme.error, icon: 'x-circle' as const, label: '异常' };
        case 'unavailable':
          return { color: theme.textMuted, icon: 'slash' as const, label: '未开放' };
        default:
          return { color: theme.textMuted, icon: 'clock' as const, label: '未检测' };
      }
    },
    [theme.error, theme.primary, theme.success, theme.textMuted, theme.warning]
  );

  const toggleSettingsGroup = useCallback((group: SettingsGroupId) => {
    setExpandedSettingsGroup((current) => (current === group ? null : group));
  }, []);

  // 渲染菜单卡片
  const renderMenuCard = useCallback(
    (
      title: string,
      desc: string,
      iconName: AppIconName,
      color: string,
      onPress: () => void,
      disabled?: boolean,
      loading?: boolean,
      rightText?: string
    ) => (
      <UiListItem
        title={title}
        subtitle={desc}
        icon={iconName}
        color={color}
        onPress={onPress}
        disabled={disabled || loading}
        loading={loading}
        rightText={rightText}
        compact
      />
    ),
    []
  );

  // 渲染开关设置项
  const renderSwitchCard = useCallback(
    (
      title: string,
      desc: string,
      iconName: AppIconName,
      color: string,
      value: boolean,
      onValueChange: (value: boolean) => void
    ) => (
      <UiListItem
        title={title}
        subtitle={desc}
        icon={iconName}
        color={color}
        switchValue={value}
        onSwitchChange={onValueChange}
        compact
      />
    ),
    []
  );


  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']}
      disableAutoScroll
    >
      {updatesOnly ? <>
        <UiPageHeader title="应用更新" onBack={() => router.back()} />
        <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={[{ flexGrow: 1 }, styles.scrollContent, styles.settingsOverview]}>
          <UpdatePanel title="APK 版本">
            <Text style={{ color: theme.textSecondary, marginTop: 8 }}>当前安装版本：{APP_VERSION}</Text>
            {SELF_UPDATE_ENABLED && <UpdateAction disabled={checkingUpdate || downloading} onPress={checkForUpdate}
              label={checkingUpdate ? '检查中…' : '检查 APK 更新'} />}
          </UpdatePanel>
          <OtaUpdatePanel />
        </ScrollView>
      </> :       <ScrollView ref={settingsScroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        onScroll={({ nativeEvent }) => {
          if (tabSelected && isFocused && resumeOffset.current === null) scrollOffset.current = Math.max(0, nativeEvent.contentOffset.y);
        }}
        style={styles.container}
        contentContainerStyle={[{ flexGrow: 1 }, styles.scrollContent]}
        scrollEventThrottle={16} // 控制滚动事件频率（16ms ≈ 60fps）
        decelerationRate="normal" // 正常减速率，改善滑动手感
        directionalLockEnabled={true} // 锁定滚动方向，提升跟手性
      >
        <UiListSection style={styles.settingsOverview}>
          <UiListItem
            title="作业与物料"
            subtitle="仓库、物料对应关系与扫码反馈"
            icon="box"
            color={theme.primary}
            onPress={() => toggleSettingsGroup('system')}
            expanded={expandedSettingsGroup === 'system'}
          />
          {<MotionCollapse open={Boolean(expandedSettingsGroup === 'system')}>{expandedSettingsGroup === 'system' && (
            <View style={styles.settingsGroupPanel}>
              {renderMenuCard('仓库档案', '维护仓库与默认仓库', 'box', theme.primary, () =>
                router.push('/warehouse-management')
              )}
              {renderMenuCard(
                '物料绑定',
                '维护型号、版本与ERP存货编码',
                'link-2',
                theme.success,
                () => router.push('/inventory-binding'),
                false,
                false,
                `${configStats.inventoryBindings} 条`
              )}
              {renderSwitchCard(
                '操作提示音',
                '扫码、保存、打印和手动备份等语音反馈',
                'radio',
                theme.primary,
                soundEnabled,
                enabled => { void setSoundEnabled(enabled, () => alert.showError('操作提示音设置未保存，请重试')); }
              )}
            </View>
          )}</MotionCollapse>}

          <UiListItem
            title="ERP对接"
            subtitle={erpConnectionSummary}
            icon="cloud"
            color={erpConnectionGroupColor}
            onPress={() => toggleSettingsGroup('erp')}
            expanded={expandedSettingsGroup === 'erp'}
          />
          {<MotionCollapse open={Boolean(expandedSettingsGroup === 'erp')}>{expandedSettingsGroup === 'erp' && (
            <View style={styles.settingsGroupPanel}>
              {ERP_ACCOUNTS.map((account) => {
                const connection = erpConnectionStates[account.key];
                const visual = getErpConnectionVisual(connection.status);
                return (
                  <UiListItem
                    key={account.key}
                    title={account.name}
                    subtitle={connection.message}
                    showFullSubtitle={connection.status === 'warning' || connection.status === 'error'}
                    metaText={connection.tokenExpiryText}
                    icon={visual.icon}
                    color={visual.color}
                    rightText={visual.label}
                    compact
                  />
                );
              })}
              <UiListItem
                title="重新检测ERP"
                subtitle="仅检查服务器配置与凭证状态，不验证实时畅捷通业务查询"
                icon="refresh-cw"
                color={theme.primary}
                onPress={() => { void checkErpConnections({ force: true }); }}
                disabled={erpChecking}
                loading={erpChecking}
                compact
              />
            </View>
          )}</MotionCollapse>}

          <UiListItem
            title="同步助手"
            subtitle="连接电脑，导出记录与打印标签"
            icon="monitor"
            color={syncAssistantStatus.color}
            rightText={connectionStatus === 'success' ? '已连接' : connectionStatus === 'testing' ? '检测中' : syncConfig.ip ? '未连接' : '未配置'}
            onPress={() => router.push('/settings-tools', { section: 'sync' })}
          />

          <UiListItem
            title="扫码规则"
            subtitle="条码规则、字段、前缀、出库单号"
            icon="file-text"
            color={theme.accent}
            onPress={() => toggleSettingsGroup('rules')}
            expanded={expandedSettingsGroup === 'rules'}
          />
          {<MotionCollapse open={Boolean(expandedSettingsGroup === 'rules')}>{expandedSettingsGroup === 'rules' && (
            <View style={styles.settingsGroupPanel}>
              {renderMenuCard(
                '解析规则',
                '配置二维码分隔符、字段和前缀',
                'sliders',
                theme.accent,
                () => router.push('/rules'),
                false,
                false,
                `${configStats.rules} 条`
              )}
              {renderMenuCard(
                '解析诊断',
                '检查规则冲突、优先级与供应商归属',
                'activity',
                theme.warning,
                () => router.push('/rule-diagnostics')
              )}
              {renderMenuCard('出库单号规则', '配置订单格式与仓库绑定', 'hash', theme.primary, () =>
                router.push('/outbound-order-rules')
              )}
            </View>
          )}</MotionCollapse>}

          <UiListItem
            title="备份与恢复"
            subtitle="数据库备份、恢复与 NAS 诊断"
            icon="archive"
            color={theme.cyan}
            onPress={() => toggleSettingsGroup('backup')}
            expanded={expandedSettingsGroup === 'backup'}
          />
          {<MotionCollapse open={Boolean(expandedSettingsGroup === 'backup')}>{expandedSettingsGroup === 'backup' && (
            <View style={styles.settingsGroupPanel}>
              <UiListItem title="备份数据库" subtitle="将业务数据和应用设置保存到同一个文件"
                icon="database" color={theme.success} compact onPress={handleDatabaseBackup}
                disabled={dbBackupLoading || dbRestoreLoading} loading={dbBackupLoading} />
              <UiListItem title="恢复数据库" subtitle="从备份还原业务数据和应用设置"
                icon="hard-drive" color={theme.warning} compact onPress={handleDatabaseRestore}
                disabled={dbBackupLoading || dbRestoreLoading} loading={dbRestoreLoading} />
              {draftArchives.length > 0 && renderMenuCard(
                '恢复前作业副本',
                `${draftArchives.length} 份副本，核对后恢复未完成作业`,
                'archive', theme.warning,
                () => {
                  setDraftError('');
                  setSelectedDraftArchiveId(draftArchives[0]?.id || null);
                  setDraftArchiveModalVisible(true);
                }
              )}
              {renderMenuCard(
                'NAS 备份诊断', '', 'activity', theme.primary,
                () => router.push('/settings-tools', { section: 'nas' }), false, false,
                backupDiagnosticFailed ? '读取失败' : backupDiagnostic ? describeBackupDiagnostic(backupDiagnostic).label : '读取中'
              )}
              {renderMenuCard(
                '电池优化与后台权限', '电池优化与后台运行设置', 'battery-charging', theme.primary,
                () => router.push('/settings-tools', { section: 'background' })
              )}
            </View>
          )}</MotionCollapse>}

          <UiListItem title="应用更新" subtitle="检查 APK 版本与热更新" icon="download-cloud" color={theme.primary} onPress={() => router.push('/app-updates')} />

          <UiListItem
            title="关于掌上仓库"
            subtitle={`当前版本 ${APP_VERSION}`}
            icon="info"
            color={theme.textSecondary}
            onPress={() => toggleSettingsGroup('about')}
            expanded={expandedSettingsGroup === 'about'}
          />
        </UiListSection>

        {<MotionCollapse open={Boolean(expandedSettingsGroup === 'about')}>{expandedSettingsGroup === 'about' && (
          <View style={styles.aboutCard}>
            {/* App图标和名称 */}
            <View style={styles.aboutAppSection}>
              <View style={styles.aboutLogo}>
                <AppIcon name="package" size={scaleControlSize(16)} color={theme.primary} />
              </View>
              <Text style={styles.aboutAppName}>{APP_NAME}</Text>
              <View style={styles.aboutVersionBadge}>
                <Text style={styles.aboutVersionText}>{APP_VERSION}</Text>
              </View>
            </View>

            <View style={styles.aboutDivider} />

            {/* 公司信息 */}
            <View style={styles.aboutDetailsSection}>
              <AnimatedButton
                style={styles.aboutDetailRow}
                activeOpacity={0.7}
                onPress={() => Linking.openURL(COMPANY_WEBSITE)}
              >
                <View style={styles.aboutDetailIconWrapper}>
                  <AppIcon name="briefcase" size={scaleControlSize(14)} color={theme.textSecondary} />
                </View>
                <Text style={styles.aboutDetailLabel} numberOfLines={1}>
                  公司
                </Text>
                <View style={styles.aboutDetailRight}>
                  <Text style={styles.aboutDetailValue} numberOfLines={1}>
                    {COMPANY_NAME}
                  </Text>
                  <AppIcon name="external-link" size={scaleControlSize(12)} color={theme.textMuted} />
                </View>
              </AnimatedButton>

              <View style={styles.aboutDetailRow}>
                <View style={styles.aboutDetailIconWrapper}>
                  <AppIcon name="user" size={scaleControlSize(14)} color={theme.textSecondary} />
                </View>
                <Text style={styles.aboutDetailLabel} numberOfLines={1}>
                  作者
                </Text>
                <View style={styles.aboutDetailRight}>
                  <Text style={styles.aboutDetailValue} numberOfLines={1}>
                    {AUTHOR}
                  </Text>
                  <View style={styles.aboutDetailAccessorySpacer} />
                </View>
              </View>



              <AnimatedButton
                style={styles.aboutDetailRow}
                activeOpacity={0.7}
                onPress={() => Linking.openURL(ICP_FILING_URL)}
              >
                <View style={styles.aboutDetailIconWrapper}>
                  <AppIcon name="shield" size={scaleControlSize(14)} color={theme.textSecondary} />
                </View>
                <Text style={styles.aboutDetailLabel} numberOfLines={1}>
                  备案号
                </Text>
                <View style={styles.aboutDetailRight}>
                  <Text style={styles.aboutDetailValue} numberOfLines={1}>
                    {ICP_FILING_NUMBER}
                  </Text>
                  <AppIcon name="external-link" size={scaleControlSize(12)} color={theme.textMuted} />
                </View>
              </AnimatedButton>

              <AnimatedButton
                style={styles.aboutDetailRow}
                activeOpacity={0.7}
                onPress={() => router.push('/privacy-policy')}
              >
                <View style={styles.aboutDetailIconWrapper}>
                  <AppIcon name="lock" size={scaleControlSize(14)} color={theme.textSecondary} />
                </View>
                <Text style={styles.aboutDetailLabel} numberOfLines={1}>
                  隐私政策
                </Text>
                <View style={styles.aboutDetailRight}>
                  <Text style={styles.aboutDetailValue} numberOfLines={1}>
                    查看
                  </Text>
                  <AppIcon name="chevron-right" size={scaleControlSize(12)} color={theme.textMuted} />
                </View>
              </AnimatedButton>
            </View>

            <View style={styles.aboutDivider} />

            {/* 使用说明和更新日志 */}
            <View style={styles.helpRow}>
              <TouchableOpacity
                style={styles.helpEntry}
                activeOpacity={0.86}
                onPress={() => router.push('/help')}
              >
                <AppIcon
                  name="book-open"
                  size={scaleControlSize(14)}
                  color={theme.textMuted}
                  style={styles.helpIconWrapper}
                />
                <Text style={styles.helpText}>使用说明</Text>
                <AppIcon name="chevron-right" size={scaleControlSize(14)} color={theme.textMuted} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.helpEntry}
                activeOpacity={0.86}
                onPress={() => router.push('/changelog')}
              >
                <AppIcon
                  name="clock"
                  size={scaleControlSize(14)}
                  color={theme.textMuted}
                  style={styles.changelogIconWrapper}
                />
                <Text style={styles.changelogText}>更新日志</Text>
                <AppIcon name="chevron-right" size={scaleControlSize(14)} color={theme.textMuted} />
              </TouchableOpacity>
            </View>
          </View>
        )}</MotionCollapse>}

        {/* 底部留白 */}
        <View style={{ height: Spacing['4xl'] }} />
      </ScrollView>}

      {/* ==================== 在线更新模态框 ==================== */}
      <Modal visible={draftArchiveModalVisible && isFocused} transparent animationType="fade"
        onRequestClose={() => !restoringDraftArchive && setDraftArchiveModalVisible(false)}>
        <DraftArchiveDialog styles={styles} archives={draftArchives} selectedId={selectedDraftArchiveId}
          restoring={restoringDraftArchive} error={draftError} onClose={() => setDraftArchiveModalVisible(false)}
          onSelect={id => { setSelectedDraftArchiveId(id); setDraftError(''); }} onRestore={handleRestoreDraftArchive} />
      </Modal>
      <Modal
        visible={updateModalVisible && (isFocused || downloading)}
        transparent
        animationType="fade"
        onRequestClose={() => !downloading && setUpdateModalVisible(false)}
      >
        <ApkUpdateDialog styles={styles} downloading={downloading} info={updateInfo} progress={downloadProgress}
          cachedReady={cachedApkReady} error={apkError} installStage={apkInstallStage}
          onClose={() => setUpdateModalVisible(false)} onDownload={downloadAndInstall} />
      </Modal>

      {(isFocused || showRestartModal) && alert.AlertComponent}
      <ToastContainer />

      {/* 数据库恢复后的重启提示弹窗 - 强制重启 */}
      <Modal
        visible={showRestartModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          // 禁止点击遮罩关闭，必须点击重启按钮
          return false;
        }}
      >
        <AppModalViewport style={styles.restartModalOverlay}>
          <AppModalCard
            title="需要重启应用"
            subtitle={restartMessage}
            style={styles.restartModalContent}
            bodyStyle={styles.restartModalBody}
            size="auto"
            footer={
              <AppModalActions
                containerStyle={styles.modalActions}
                primaryLabel="立即重启应用"
                onPrimaryPress={async () => {
                  try {
                    await Updates.reloadAsync();
                  } catch (error) {
                    logger.error('重启应用失败:', error);
                    setRestartMessage('自动重启失败。请从最近任务中关闭掌上仓库，再重新打开。');
                  }
                }}
              />
            }
          >
            <View style={styles.restartModalIcon}>
              <AppIcon name="refresh-cw" size={48} color={theme.accent} />
            </View>

            <View style={styles.restartModalWarningContainer}>
              <View style={styles.restartModalWarningTitleRow}>
                <AppIcon name="alert-triangle" size={18} color={theme.warning} />
                <Text style={styles.restartModalWarning}>必须重启应用才能继续使用</Text>
              </View>
              <Text style={styles.restartModalWarningSub}>未重启可能导致数据错乱</Text>
            </View>
          </AppModalCard>
        </AppModalViewport>
      </Modal>
    </Screen>
  );
}
