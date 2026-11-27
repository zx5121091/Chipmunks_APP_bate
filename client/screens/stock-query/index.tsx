import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionContent } from '@/components/AppMotion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Platform, Text, View, type NativeSyntheticEvent, type TextInputSubmitEditingEventData } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { AppEmptyState } from '@/components/AppEmptyState';
import { Screen } from '@/components/Screen';
import { UiPageHeader, UiWorkflowSummary } from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { useTheme } from '@/hooks/useTheme';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import {
  ERP_ACCOUNTS,
  isErpAccountAvailable,
  type ErpAccountConfig,
} from '@/utils/erpAccounts';
import {
  fetchCurrentStockByInventoryCode,
  type CurrentStockRow,
} from '@/utils/erpCurrentStock';
import { detectRule, getActiveRules, getInventoryCodeByModel, initDatabase, parseWithRule, requireActiveInternalLabel, type QRCodeRule } from '@/utils/database';
import { assertInternalLabelStockMatches, isInternalLabelInput } from '@/utils/internalLabelCode';
import { feedbackNotBound, feedbackQueryFailed, feedbackQuerySuccess } from '@/utils/feedback';
import { isQRCode, shouldWaitForQRCodeContinuation } from '@/utils/qrcodeParser';
import { cancelScanSubmit, MATERIAL_SCAN_QUIET_MS, RECENT_SCAN_DUPLICATE_WINDOW_MS, resolvePendingScannerSubmit, scheduleScanSubmitWithCompletionCheck, sanitizeStructuredScannerInput } from '@/utils/scannerInput';
import { logger } from '@/utils/logger';
import {
  getStockQuerySelectedAccount,
  clearStockQueryOutcome,
  getStockQueryOutcome,
  rememberStockQueryAccount,
  saveStockQueryOutcome,
} from '@/utils/stockQuerySession';
import { formatDateTime } from '@/utils/time';
import { formatUserFacingErrorMessage } from '@/utils/userFacingError';
import { createStyles } from './styles';

type ParsedStockScan = {
  model: string;
  version: string;
};

const ACCOUNT_LABELS: Record<ErpAccountConfig['key'], string> = {
  'wuxi-duneng': '无锡笃能',
  'shanghai-chipmunk': '上海花栗鼠',
};

const getAccountLabel = (account: ErpAccountConfig) => ACCOUNT_LABELS[account.key] || account.name;

const formatQueryCompletedAt = (timestamp: string) => {
  const completedAt = new Date(timestamp);
  if (!Number.isFinite(completedAt.getTime())) return '-';
  const seconds = String(completedAt.getSeconds()).padStart(2, '0');
  return `${formatDateTime(timestamp)}:${seconds}`;
};

const formatQuantity = (value: number | null) => {
  if (value === null) return '-';
  if (value > 0 && value < 0.00005) return '<0.0001';
  return value.toLocaleString(undefined, { maximumFractionDigits: 4 });
};

const STOCK_QUERY_AUTO_SUBMIT_DEBOUNCE_MS = 150;
const EMPTY_STOCK_ROWS: CurrentStockRow[] = [];

const parseStockScan = async (content: string, rules: readonly QRCodeRule[]): Promise<ParsedStockScan> => {
  const rule = await detectRule(content, rules);

  if (rule) {
    const { standardFields } = parseWithRule(content, rule);
    return {
      model: standardFields.model || '',
      version: standardFields.version || '',
    };
  }

  throw new Error('未找到匹配的二维码解析规则，请先到设置中配置规则');
};

export default function StockQueryScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const router = useSafeRouter();
  const inputRef = useRef<WarehouseScanInputHandle>(null);
  const autoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const screenActiveRef = useRef(false);
  const queryRevisionRef = useRef(0);
  const liveInputRef = useRef('');
  const inputRevisionRef = useRef(0);
  const pendingNativeSubmitTextRef = useRef<string | null>(null);
  const lastConsumedInputRef = useRef<{ text: string; at: number } | null>(null);
  const activeRulesRef = useRef<QRCodeRule[] | null>(null);
  const focusSessionRef = useRef(0);
  const rulesPreparationRef = useRef<{
    session: number;
    promise: Promise<QRCodeRule[]>;
  } | null>(null);
  const queryingRef = useRef(false);
  const [selectedAccount, setSelectedAccount] = useState(() =>
    ERP_ACCOUNTS.find(account => account.key === getStockQuerySelectedAccount()) ?? ERP_ACCOUNTS[0]
  );
  const selectedAccountRef = useRef(selectedAccount);
  const [inputValue, setInputValue] = useState('');
  const [querying, setQuerying] = useState(false);
  const [lastQuery, setLastQuery] = useState(() => getStockQueryOutcome(selectedAccount.key)?.result ?? null);
  const [errorMessage, setErrorMessage] = useState(() => getStockQueryOutcome(selectedAccount.key)?.error ?? '');
  const stockRows = useMemo(() => {
    const rows = lastQuery?.rows ?? EMPTY_STOCK_ROWS;
    return rows.filter(row => row.quantity !== null && Number.isFinite(row.quantity) && row.quantity > 0);
  }, [lastQuery]);
  const stockQuantity = useMemo(() => {
    return stockRows.reduce((sum, row) => sum + (row.quantity ?? 0), 0);
  }, [stockRows]);
  const selectedAccountAvailable = isErpAccountAvailable(selectedAccount);

  const focusScannerInput = useCallback((delay = 0) => {
    if (screenActiveRef.current) inputRef.current?.focus(delay);
  }, []);

  const prepareActiveRules = useCallback((): Promise<QRCodeRule[]> => {
    if (activeRulesRef.current) return Promise.resolve(activeRulesRef.current);
    const session = focusSessionRef.current;
    const existing = rulesPreparationRef.current;
    if (existing?.session === session) return existing.promise;

    const promise = (async () => {
      // 保留数据库恢复检查，在进入页面时提前准备，首扫复用同一次读取。
      await initDatabase();
      const rules = await getActiveRules();
      if (screenActiveRef.current && focusSessionRef.current === session) {
        activeRulesRef.current = rules;
      }
      return rules;
    })();
    const preparation = { session, promise };
    rulesPreparationRef.current = preparation;
    const release = () => {
      if (rulesPreparationRef.current === preparation) rulesPreparationRef.current = null;
    };
    void promise.then(release, release);
    return promise;
  }, []);

  useFocusEffect(
    useCallback(() => {
      screenActiveRef.current = true;
      const session = ++focusSessionRef.current;
      activeRulesRef.current = null;
      rulesPreparationRef.current = null;
      queryingRef.current = false;
      setQuerying(false);
      const outcome = getStockQueryOutcome(selectedAccountRef.current.key);
      setLastQuery(outcome?.result ?? null);
      setErrorMessage(outcome?.error ?? '');
      focusScannerInput(120);
      void prepareActiveRules().catch((error) => {
        if (screenActiveRef.current && focusSessionRef.current === session) {
          logger.warn('[库存查询] 预读解析规则失败，将在扫码时重试:', error);
        }
      });
      return () => {
        screenActiveRef.current = false;
        focusSessionRef.current += 1;
        activeRulesRef.current = null;
        rulesPreparationRef.current = null;
        liveInputRef.current = '';
        queryRevisionRef.current = ++inputRevisionRef.current;
        pendingNativeSubmitTextRef.current = null;
        setInputValue('');
        inputRef.current?.clear({ discardPendingSubmits: true });
        cancelScanSubmit(autoSubmitTimerRef);
      };
    }, [focusScannerInput, prepareActiveRules])
  );

  const workflowSummaryItems = useMemo(
    () => [
      {
        key: 'account',
        label: '账套',
        value: getAccountLabel(selectedAccount),
        icon: 'briefcase' as const,
        color: theme.primary,
      },
      {
        key: 'stock',
        label: '库存',
        value: lastQuery ? `${stockRows.length} 仓库` : selectedAccountAvailable ? '待查询' : '未开放',
        icon: 'package' as const,
        color: lastQuery ? theme.success : selectedAccountAvailable ? theme.textMuted : theme.warning,
      },
    ],
    [
      lastQuery,
      selectedAccount,
      selectedAccountAvailable,
      stockRows.length,
      theme.primary,
      theme.success,
      theme.textMuted,
      theme.warning,
    ]
  );

  const handleQuery = useCallback(
    async (nextInput?: string) => {
      cancelScanSubmit(autoSubmitTimerRef);

      const rawContent = sanitizeStructuredScannerInput(nextInput ?? liveInputRef.current);
      if (!screenActiveRef.current || !rawContent) {
        return;
      }
      lastConsumedInputRef.current = { text: rawContent, at: Date.now() };

      liveInputRef.current = '';
      const revision = ++inputRevisionRef.current;
      pendingNativeSubmitTextRef.current = null;
      setInputValue('');
      const account = selectedAccountRef.current;
      const focusSession = focusSessionRef.current;
      const isCurrentScope = () => screenActiveRef.current && focusSessionRef.current === focusSession
        && selectedAccountRef.current.key === account.key;
      const isCurrent = () => isCurrentScope() && queryRevisionRef.current === revision;
      const isLatestIdleInput = () => isCurrentScope() && inputRevisionRef.current === revision
        && !queryingRef.current;
      const presentError = (error: string) => {
        saveStockQueryOutcome(account.key, { error });
        setErrorMessage(error);
        setLastQuery(null);
      };

      try {
        const internalInput = isInternalLabelInput(rawContent);
        const rules = internalInput ? [] : await prepareActiveRules();
        // An ignored scan must not take ownership from a valid query in flight.
        if (!isCurrentScope() || queryRevisionRef.current >= revision || !isQRCode(rawContent, rules)) return;
        queryRevisionRef.current = revision;
        queryingRef.current = true;
        setQuerying(true);
        setErrorMessage('');
        setLastQuery(null);
        clearStockQueryOutcome(account.key);
        if (!isErpAccountAvailable(account)) {
          throw new Error(`${getAccountLabel(account)}账套暂未开放，暂不能查询库存`);
        }
        const label = internalInput ? await requireActiveInternalLabel(rawContent) : null;
        const parsed = label ? { model: label.inventoryName, version: '' } : await parseStockScan(rawContent, rules);
        if (!isCurrent()) return;
        const model = parsed.model.trim();

        if (!model) {
          throw new Error('未识别到型号');
        }

        const inventoryCode = label?.inventoryCode ?? await getInventoryCodeByModel(model, parsed.version);
        if (!isCurrent()) return;

        if (!inventoryCode) {
          presentError(
            `未找到物料绑定：${model}${parsed.version ? ` / ${parsed.version}` : ''}`
          );
          void feedbackNotBound();
          return;
        }

        const result = await fetchCurrentStockByInventoryCode(account, inventoryCode);
        if (!isCurrent()) return;
        if (result.accountKey !== account.key) {
          throw new Error('ERP返回的账套与当前账套不一致，请重新查询');
        }
        if (label && label.accountKey !== account.key) assertInternalLabelStockMatches(label, result.rows);
        const snapshot = {
          inventoryCode:
            result.rows.find((row) => row.inventoryCode)?.inventoryCode || result.inventoryCode,
          specification: result.rows.find((row) => row.specification)?.specification || '-',
          queriedAt: new Date().toISOString(),
          rows: result.rows,
        };
        saveStockQueryOutcome(account.key, { result: snapshot });
        setLastQuery(snapshot);
        void feedbackQuerySuccess();
      } catch (error) {
        if (!isCurrent() && !isLatestIdleInput()) return;
        logger.error('[库存查询] 查询失败:', error);
        presentError(formatUserFacingErrorMessage(error, '库存查询失败，请稍后重试'));
        void feedbackQueryFailed();
      } finally {
        if (isCurrent()) {
          queryingRef.current = false;
          setQuerying(false);
          focusScannerInput(120);
        } else if (isLatestIdleInput()) {
          focusScannerInput(120);
        }
      }
    },
    [focusScannerInput, prepareActiveRules]
  );

  const handleInputChange = useCallback((text: string) => {
    cancelScanSubmit(autoSubmitTimerRef);
    if (!screenActiveRef.current) return;
    const revision = ++inputRevisionRef.current;
    if (pendingNativeSubmitTextRef.current !== text) pendingNativeSubmitTextRef.current = null;
    liveInputRef.current = text;
    setInputValue(text);
    if (!sanitizeStructuredScannerInput(text)) return;

    const isCurrent = () => screenActiveRef.current
      && inputRevisionRef.current === revision
      && liveInputRef.current === text;
    scheduleScanSubmitWithCompletionCheck(autoSubmitTimerRef, {
      delay: STOCK_QUERY_AUTO_SUBMIT_DEBOUNCE_MS,
      minimumQuietMs: MATERIAL_SCAN_QUIET_MS,
      isConfirmed: () => pendingNativeSubmitTextRef.current === text,
      isCurrent,
      shouldWaitForMore: async () => {
        if (pendingNativeSubmitTextRef.current === text) return false;
        const rules = await prepareActiveRules();
        if (!isCurrent()) return false;
        return shouldWaitForQRCodeContinuation(sanitizeStructuredScannerInput(text), rules);
      },
      submit: () => { void handleQuery(text); },
    });
  }, [handleQuery, prepareActiveRules]);

  const handleSubmitEditing = useCallback((event?: NativeSyntheticEvent<TextInputSubmitEditingEventData>) => {
    const nativeText = sanitizeStructuredScannerInput(event?.nativeEvent.text ?? '');
    const previous = lastConsumedInputRef.current;
    if (previous && nativeText === previous.text && nativeText !== liveInputRef.current
      && Date.now() - previous.at < RECENT_SCAN_DUPLICATE_WINDOW_MS) return;
    const pending = resolvePendingScannerSubmit(liveInputRef.current, event?.nativeEvent.text);
    if (!pending) return;
    if (pending.advanced || pendingNativeSubmitTextRef.current === pending.text) {
      pendingNativeSubmitTextRef.current = pending.text;
      handleInputChange(pending.text);
      return;
    }
    void handleQuery(pending.text);
  }, [handleInputChange, handleQuery]);

  const renderAccountButton = useCallback(
    (account: ErpAccountConfig) => {
      const active = account.key === selectedAccount.key;
      const available = isErpAccountAvailable(account);
      return (
        <TouchableOpacity
          key={account.key}
          style={[styles.accountButton, active && styles.accountButtonActive]}
          activeOpacity={0.86}
          disabled={querying}
          onPress={() => {
            if (queryingRef.current) return;
            cancelScanSubmit(autoSubmitTimerRef);
            inputRef.current?.clear({ discardPendingSubmits: true });
            liveInputRef.current = '';
            queryRevisionRef.current = ++inputRevisionRef.current;
            pendingNativeSubmitTextRef.current = null;

            selectedAccountRef.current = account;
            rememberStockQueryAccount(account.key);
            setSelectedAccount(account);
            setInputValue('');
            const outcome = available ? getStockQueryOutcome(account.key) : undefined;
            setLastQuery(outcome?.result ?? null);
            setErrorMessage(available ? outcome?.error ?? '' : `${getAccountLabel(account)}账套暂未开放，暂不能查询库存`);
            focusScannerInput(120);
          }}
        >
          <Text
            style={[styles.accountButtonText, active && styles.accountButtonTextActive]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {available ? getAccountLabel(account) : `${getAccountLabel(account)}（未开放）`}
          </Text>
        </TouchableOpacity>
      );
    },
    [focusScannerInput, querying, selectedAccount.key, styles]
  );

  const renderStockRow = useCallback(
    ({ item }: { item: CurrentStockRow }) => (
      <View style={styles.stockCard}>
        <View style={styles.stockCardHeader}>
          <View style={styles.stockTitleBlock}>
            <Text style={styles.stockWarehouseName}>
              {item.warehouseName || '未命名仓库'}
            </Text>
            <Text style={styles.stockWarehouseCode}>
              {item.warehouseCode || '-'}
            </Text>
          </View>
          <View style={styles.stockQuantityBlock}>
            <Text style={styles.stockQuantity}>{formatQuantity(item.quantity)}</Text>
            <Text style={styles.stockQuantityLabel}>现存量</Text>
          </View>
        </View>
      </View>
    ),
    [styles]
  );

  const stockKeyExtractor = useCallback(
    (item: CurrentStockRow, index: number) =>
      `${item.inventoryCode}-${item.warehouseCode || item.warehouseName}-${index}`,
    []
  );

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <View style={styles.container}>
        <View style={styles.topPanel}>
          <UiPageHeader
            title="库存查询"
            onBack={() => router.back()}
            rightIcon="crosshair"
            rightLabel="聚焦库存查询输入框"
            onRightPress={() => focusScannerInput(0)}
          />

          <UiWorkflowSummary items={workflowSummaryItems} />
        </View>

        <View style={styles.accountPanel}>{ERP_ACCOUNTS.map(renderAccountButton)}</View>

        <WarehouseScanInput
          inputRef={inputRef}
          active={inputValue.length > 0 || querying}
          processing={querying}
          acceptInputWhileProcessing
          statusLabel={
            querying
              ? '正在查询ERP库存'
              : selectedAccountAvailable
                ? '库存扫码查询'
                : `${getAccountLabel(selectedAccount)}账套暂未开放`
          }
          value={inputValue}
          onChangeText={handleInputChange}
          onSubmitEditing={handleSubmitEditing}
          placeholder={
            querying
              ? '正在查询ERP库存...'
              : selectedAccountAvailable
                ? '扫描物料二维码'
                : `${getAccountLabel(selectedAccount)}账套暂未开放`
          }
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          editable={selectedAccountAvailable}
          showSoftInputOnFocus={false}
          actionLabel="查询ERP库存"
          actionDisabled={!selectedAccountAvailable}
          actionLoading={querying}
          onActionPress={() => {
            if (inputValue.trim()) {
              void handleQuery();
              return;
            }
            focusScannerInput(0);
          }}
        />

        <MotionContent contentKey={querying ? 'loading' : errorMessage ? 'error' : lastQuery ? 'result' : 'empty'} direction="fade" style={{ flex: 1 }}><View style={styles.resultSection}>
          {lastQuery ? (
            <View style={styles.queryCard}>
              <View style={styles.queryMain}>
                <View style={styles.queryFieldRow}>
                  <Text style={styles.queryLabel}>规格型号</Text>
                  <Text style={styles.queryValue}>
                    {lastQuery.specification}
                  </Text>
                </View>
                <View style={styles.queryFieldRow}>
                  <Text style={styles.queryLabel}>存货编码</Text>
                  <Text style={styles.queryValue}>
                    {lastQuery.inventoryCode}
                  </Text>
                </View>
                <View style={styles.queryFieldRow}>
                  <Text style={styles.queryLabel}>现存量合计</Text>
                  <Text style={styles.queryValue}>{formatQuantity(stockQuantity)}</Text>
                </View>
                <Text style={styles.queryTime}>
                  {`查询完成于 ${formatQueryCompletedAt(lastQuery.queriedAt)}\n查询时可能有约 30 秒缓存延迟`}
                </Text>
              </View>
              <View style={styles.queryBadge}>
                <Text style={styles.queryBadgeText}>{stockRows.length} 仓库</Text>
              </View>
            </View>
          ) : null}

          {errorMessage ? (
            <View style={styles.errorCard}>
              <Feather name="alert-circle" size={18} color={theme.error} />
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          ) : null}

          {querying ? (
            <View style={styles.loadingCard}>
              <ActivityIndicator color={theme.primary} />
              <Text style={styles.loadingText}>正在读取ERP库存...</Text>
            </View>
          ) : (
            <FlatList
              data={stockRows}
              keyExtractor={stockKeyExtractor}
              renderItem={renderStockRow}
              style={styles.list}
              contentContainerStyle={
                !lastQuery && stockRows.length === 0 ? styles.listEmptyContent : styles.listContent
              }
              keyboardShouldPersistTaps="handled"
              removeClippedSubviews={Platform.OS === 'android'}
              ListEmptyComponent={
                <AppEmptyState
                  icon="search"
                  title={lastQuery ? '当前账套暂无可显示的库存' : '等待查询'}
                  description={lastQuery
                    ? '仅显示当前账套现存量大于 0 的仓库'
                    : '扫描物料二维码后显示现存量'}
                  compact
                  style={styles.empty}
                />
              }
            />
          )}
        </View></MotionContent>
      </View>
    </Screen>
  );
}
