import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { MotionContent } from '@/components/AppMotion';
import { APP_MOTION } from '@/constants/motion';
import { AppPressable as TouchableOpacity } from '@/components/AppPressable';
import { AppModal as Modal } from '@/components/AppModal';
import { useState, useCallback, useRef, useMemo, useEffect, type ElementRef } from 'react';
import { View, Text, FlatList, ActivityIndicator, TextInput, AppState, Keyboard, ScrollView, Platform, UIManager, findNodeHandle, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
  runOnJS,
  LinearTransition,
  cancelAnimation,
} from 'react-native-reanimated';
import {
  getAllRules,
  getAllRuleFolders,
  moveRulesToFolder,
  addRule,
  updateRule,
  deleteRule,
  setRulesDisplayOrder,
  QRCodeRule,
  type QRCodeRuleFolder,
  FIELD_LABELS,
  AVAILABLE_FIELDS,
  MatchCondition,
  analyzeQRCodeRuleDetection,
  inspectQRCodeRule,
  normalizeQRCodeRuleName,
} from '@/utils/database';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { AppEmptyState } from '@/components/AppEmptyState';
import { AppModalHeader } from '@/components/AppModalHeader';
import { AppModalActions } from '@/components/AppModalActions';
import { AppSegmentedOptions } from '@/components/AppSegmentedOptions';
import { createStyles, RULE_CARD_MIN_HEIGHT } from './styles';
import { logger } from '@/utils/logger';
import { Spacing } from '@/constants/theme';
import { rf } from '@/utils/responsive';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useHardwareBack } from '@/hooks/useHardwareBack';
import { Feather } from '@expo/vector-icons';
import { useCustomAlert } from '@/components/CustomAlert';
import { useToast } from '@/utils/toast';
import { decodeRuleTerminator, displayRuleTerminator } from '@/utils/ruleTerminator';
import {
  CONDITION_OPERATORS,
  type ConditionOperator,
  type RuleConditionMode,
  type RuleConditionGroup,
  isIgnoredRuleField,
  nextIgnoredRuleField,
  suggestRuleFieldPrefix,
} from '@/utils/ruleConditions';
import { RuleSamplePanel } from './RuleSamplePanel';
import { RuleOptionPicker } from './RuleOptionPicker';
import { moveRuleForDrag } from './ruleListDrag';
import { RuleCardContent, RuleListItem, RuleFolderCard } from './RuleListItem';
import { RuleFolderManager } from './RuleFolderManager';
import { RuleRowActions } from './RuleRowActions';
import { AppModalFlowActions, createModalFlow } from '@/components/AppModalFlow';
import { SupplierManager } from '@/screens/inventory-binding/SupplierManager';

const SEPARATOR_VALUES: Record<string, string> = {
  '{ * }': '{}',
  '( * )': '()',
  '[ * ]': '[]',
  '< * >': '<>',
  回车换行: '\r\n',
  换行: '\n',
  回车: '\r',
  制表符: '\t',
  GS: '\x1D',
  RS: '\x1E',
};

const EDITOR_SECTIONS = {
  main: '规则',
  format: '分隔符与结束符',
  fields: '手动字段顺序',
  prefixes: '字段前缀',
  conditions: '识别条件',
  packaging: '包装识别',
};

const SORT_LAYOUT_TRANSITION = LinearTransition.springify().damping(APP_MOTION.sortLayout.damping)
  .stiffness(APP_MOTION.sortLayout.stiffness).mass(APP_MOTION.sortLayout.mass);
const INITIAL_RULE_BATCH = 8;
const renderRuleSeparator = () => <View style={{ height: Spacing.sm }} />;
type RuleListEntry = QRCodeRule | QRCodeRuleFolder;
const ruleListKey = (entry: RuleListEntry) => `${'fieldOrder' in entry ? 'rule' : 'folder'}:${entry.id}`;

const CONDITION_MODE_LABELS: Record<RuleConditionMode, string> = {
  all: '全部满足（且）',
  any: '任意满足（或）',
  mixed: '分组满足（且＋或）',
};
const CONDITION_MODE_HINTS: Record<RuleConditionMode, string> = {
  all: '以下每条识别条件都必须满足。',
  any: '以下识别条件满足任意一条即可，例如型号开头是 SF 或 OS。',
  mixed: '必须组全部满足，并且任选组至少满足一项；未配置的组不增加限制。',
};
const CONDITION_PICKER_TITLES = {
  field: '选择条件字段',
  operator: '选择匹配方式',
  logic: '选择条件关系',
  group: '选择新增条件分组',
};

export default function RulesScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const insets = useSafeAreaInsets();
  const router = useSafeRouter();
  const navigation = useNavigation();
  const { editRuleId, returnTo } = useSafeSearchParams<{
    editRuleId?: string;
    returnTo?: string;
  }>();
  const diagnosticEditor = returnTo === 'rule-diagnostics';
  const handledEditRuleRef = useRef('');
  const returningToDiagnosticsRef = useRef(false);
  const alert = useCustomAlert();
  const showRuleLoadError = alert.showError;
  const showRuleConfirm = alert.showConfirm;
  const showRuleSuccess = alert.showSuccess;
  const { showToast, ToastContainer } = useToast();

  const [rules, setRules] = useState<QRCodeRule[]>([]);
  const [folders, setFolders] = useState<QRCodeRuleFolder[]>([]);
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [folderDirection, setFolderDirection] = useState<'forward' | 'back'>('forward');
  const [managerVisible, setManagerVisible] = useState(false);
  const [ruleMenu, setRuleMenu] = useState<{ rule: QRCodeRule; stage: 'actions' | 'move' } | null>(null);
  const [ruleMenuBusy, setRuleMenuBusy] = useState(false);
  const ruleMenuBusyRef = useRef(false);
  const folderOffsetsRef = useRef(new Map<string, number>());
  const loadRequestRef = useRef(0);
  const folderIds = useMemo(() => new Set(folders.map(folder => folder.id)), [folders]);
  const currentFolder = folders.find(folder => folder.id === currentFolderId);
  const visibleRules = useMemo(() => rules.filter(rule =>
    (rule.folderId && folderIds.has(rule.folderId) ? rule.folderId : null) === currentFolderId
  ), [rules, folderIds, currentFolderId]);
  const listEntries = useMemo<RuleListEntry[]>(() => currentFolderId ? visibleRules : [...folders, ...visibleRules],
    [currentFolderId, visibleRules, folders]);
  const [loading, setLoading] = useState(true);
  const [initialRuleCount, setInitialRuleCount] = useState(INITIAL_RULE_BATCH);
  const normalListOffsetRef = useRef({ x: 0, y: 0 });
  const normalListRef = useRef<FlatList<RuleListEntry>>(null);
  const sortListOffsetRef = useRef({ x: 0, y: 0 });
  // 调整顺序模式
  const [sortMode, setSortMode] = useState(false);
  const [sortSaving, setSortSaving] = useState(false);
  const sortSavingRef = useRef(false);
  const sortModeRef = useRef(false);
  const mountedRef = useRef(true);
  const [order, setOrder] = useState<string[]>([]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const orderRef = useRef<string[]>([]);
  const heightsRef = useRef<Record<string, number>>({});
  const dragIndexRef = useRef(-1);
  const accumulatedRef = useRef(0);
  const dragY = useSharedValue(0);
  const dragScale = useSharedValue(1);
  const scrollViewRef = useRef<ElementRef<typeof ScrollView>>(null);
  const scrollOffsetRef = useRef(0);
  const dragStartScrollOffsetRef = useRef(0);
  const lastTranslationYRef = useRef(0);
  const listLayoutRef = useRef<{ top: number; height: number } | null>(null);
  const autoScrollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoScrollDirectionRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const draggingIdRef = useRef<string | null>(null);
  const dragSessionRef = useRef(0);
  const [modalVisible, setModalVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editingRule, setEditingRule] = useState<QRCodeRule | null>(null);
  const [editorSection, setEditorSection] = useState<keyof typeof EDITOR_SECTIONS>('main');
  const editorScrollRef = useRef<ScrollView>(null);
  const [editorIssue, setEditorIssue] = useState<{
    message: string; position: 'section' | 'sample' | 'terminator'; attempt: number;
  } | null>(null);
  const [draftPrefixes, setDraftPrefixes] = useState<Record<string, string>>({});
  const revertSection = useRef<(() => void) | null>(null);
  const finishEditor = () => {
    if (diagnosticEditor) {
      if (returningToDiagnosticsRef.current) return;
      returningToDiagnosticsRef.current = true;
      Keyboard.dismiss();
      // Pop back to the original diagnosis instance so its sample and selections survive.
      // Keep the editor mounted during the stack transition instead of revealing the rule list.
      if (router.canGoBack()) router.back();
      else router.replace('/rule-diagnostics');
      return;
    }
    setModalVisible(false);
  };
  const finishSection = () => {
    Keyboard.dismiss();
    setEditorIssue(null);
    revertSection.current = null;
    setEditorSection('main');
  };
  const editorFlow = createModalFlow({ onClose: finishEditor, busy: saving });
  const editorPrevious = editorSection === 'main' ? undefined : () => {
    revertSection.current?.();
    finishSection();
  };
  const requestEditorBack = () => editorFlow.requestBack(editorPrevious);

  useHardwareBack(() => {
    if (diagnosticEditor) {
      requestEditorBack();
      return true;
    }
    if (managerVisible || ruleMenu || modalVisible) return false;
    if (sortMode) { cancelSort(); return true; }
    if (currentFolderId) { openFolder(null); return true; }
    return false;
  });
  usePreventRemove(diagnosticEditor && saving, ({ data }) => {
    // Saving has completed when finishEditor requests this pop. Resume that action
    // through React Navigation's supported prevented-action path, without a delay.
    if (returningToDiagnosticsRef.current) {
      navigation.dispatch(data.action);
      return;
    }
    showToast('正在保存规则，请稍候', 'warning');
  });

  // 规则名称输入框 ref
  const ruleNameInputRef = useRef<TextInput>(null);

  // 表单状态
  const [ruleName, setRuleName] = useState('');
  const [ruleNameError, setRuleNameError] = useState<string | null>(null);
  const [ruleSeparator, setRuleSeparator] = useState('/');
  const [customSeparator, setCustomSeparator] = useState('');
  const [ruleTerminator, setRuleTerminator] = useState('');
  const [terminatorMode, setTerminatorMode] = useState<'auto' | 'custom'>('auto');
  const [customLeftBracket, setCustomLeftBracket] = useState('');
  const [customRightBracket, setCustomRightBracket] = useState('');
  const [selectedFields, setSelectedFields] = useState<string[]>([]);
  const [supplierName, setSupplierName] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [supplierPickerVisible, setSupplierPickerVisible] = useState(false);
  const [draftFolderId, setDraftFolderId] = useState('');
  const [folderPickerVisible, setFolderPickerVisible] = useState(false);
  const [packagingFields, setPackagingFields] = useState<string[]>([]);
  const availablePackagingFields = selectedFields.filter(field => AVAILABLE_FIELDS.includes(field) && field !== 'traceNo');
  const selectedPackagingFields = packagingFields.filter(field => availablePackagingFields.includes(field));
  const [matchConditions, setMatchConditions] = useState<MatchCondition[]>([]);
  const [conditionMode, setConditionMode] = useState<RuleConditionMode>('all');
  const [newConditionGroup, setNewConditionGroup] = useState<RuleConditionGroup>('any');
  const [newConditionIndex, setNewConditionIndex] = useState('');
  const [newConditionKeyword, setNewConditionKeyword] = useState('');
  const [newConditionOperator, setNewConditionOperator] = useState<ConditionOperator>('contains');
  const [conditionPicker, setConditionPicker] = useState<'field' | 'operator' | 'logic' | 'group' | null>(null);
  const [sample, setSample] = useState('');
  const openSection = (section: keyof typeof EDITOR_SECTIONS) => {
    // Field reordering also remaps conditions and prefixes. Cancel restores the
    // draft as it stood on entry without undoing earlier completed sections.
    revertSection.current = () => {
      setRuleSeparator(ruleSeparator); setCustomSeparator(customSeparator);
      setCustomLeftBracket(customLeftBracket); setCustomRightBracket(customRightBracket);
      setRuleTerminator(ruleTerminator); setTerminatorMode(terminatorMode);
      setSelectedFields(selectedFields); setDraftPrefixes(draftPrefixes); setPackagingFields(packagingFields);
      setMatchConditions(matchConditions); setConditionMode(conditionMode); setNewConditionGroup(newConditionGroup);
      setNewConditionIndex(newConditionIndex); setNewConditionKeyword(newConditionKeyword); setNewConditionOperator(newConditionOperator);
    };
    Keyboard.dismiss();
    setEditorIssue(null);
    setEditorSection(section);
  };
  const showEditorIssue = (message: string, section: keyof typeof EDITOR_SECTIONS = 'main',
    position: 'section' | 'sample' | 'terminator' = 'section') => {
    if (section !== editorSection) openSection(section);
    else Keyboard.dismiss();
    // Re-measure on every failed attempt, including a retry after scrolling away.
    setEditorIssue(previous => ({ message, position, attempt: (previous?.attempt ?? 0) + 1 }));
  };
  const finalEditorSeparator =
    ruleSeparator === 'custom'
      ? (customSeparator === editingRule?.separator ? customSeparator : customSeparator.trim())
      : ruleSeparator === 'special'
        ? customLeftBracket.trim() + customRightBracket.trim()
        : SEPARATOR_VALUES[ruleSeparator] || ruleSeparator;
  const draft = useMemo(() => {
    let terminator = '';
    let error = '';
    try {
      if (terminatorMode === 'custom') {
        terminator = decodeRuleTerminator(ruleTerminator);
        if (!terminator) error = '请输入自定义结束符，或选择自动处理';
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : '结束符格式无效';
    }
    if (!finalEditorSeparator) error = '请选择或填写分隔符';
    const rule: QRCodeRule = {
      id: editingRule?.id ?? '__draft__',
      name: ruleName,
      description: '',
      separator: finalEditorSeparator,
      terminator,
      fieldOrder: selectedFields,
      matchConditions,
      packagingFields: packagingFields.filter(field => selectedFields.includes(field)),
      conditionMode,
      supplierId,
      supplierName,
      folderId: draftFolderId,
      fieldPrefixes: Object.fromEntries(
        Object.entries(draftPrefixes).filter(([field]) => selectedFields.includes(field))
      ),
      isActive: editingRule?.isActive ?? true,
      created_at: '',
      updated_at: '',
    };
    return { rule, error };
  }, [
    editingRule,
    ruleName,
    finalEditorSeparator,
    terminatorMode,
    ruleTerminator,
    selectedFields,
    matchConditions,
    packagingFields,
    conditionMode,
    supplierId,
    supplierName,
    draftFolderId,
    draftPrefixes,
  ]);

  useEffect(() => {
    setEditorIssue(null);
  }, [draft, sample, customLeftBracket, customRightBracket, newConditionKeyword]);

  // 加载数据
  const loadData = useCallback(async (propagateFailure = false) => {
    const request = ++loadRequestRef.current;
    try {
      const [rulesData, folderData] = await Promise.all([getAllRules(), getAllRuleFolders()]);
      if (mountedRef.current && request === loadRequestRef.current) {
        setRules(rulesData);
        setFolders(folderData);
      }
    } catch (error) {
      logger.error('加载解析规则失败:', error);
      if (propagateFailure) throw error;
      if (mountedRef.current && request === loadRequestRef.current) showRuleLoadError('解析规则加载失败，请重试');
    } finally {
      if (mountedRef.current && request === loadRequestRef.current) setLoading(false);
    }
  }, [showRuleLoadError]);
  const refreshOrganization = useCallback(() => loadData(true), [loadData]);
  const moveRuleMembership = useCallback(async (ids: string[], folderId: string | null) => {
    await moveRulesToFolder(ids, folderId);
    if (!mountedRef.current) return;
    // Reflect the committed move even if the background list refresh fails.
    const movedIds = new Set(ids);
    setRules(current => current.map(rule => movedIds.has(rule.id) ? { ...rule, folderId: folderId ?? undefined } : rule));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void loadData();
    }, [loadData])
  );

  // 打开新增弹窗
  const handleAddRule = () => {
    setEditorIssue(null);
    setEditorSection('main');
    setDraftPrefixes({});
    setSample('');
    setNewConditionOperator('contains');
    setConditionPicker(null);
    setEditingRule(null);
    setRuleName('');
    setRuleNameError(null);

    setRuleSeparator('/');
    setCustomSeparator('');
    setRuleTerminator('');
    setTerminatorMode('auto');
    setCustomLeftBracket('');
    setCustomRightBracket('');
    setSelectedFields([]);
    setSupplierName('');
    setSupplierId('');
    setSupplierPickerVisible(false);
    setDraftFolderId(currentFolderId ?? '');
    setFolderPickerVisible(false);
    setMatchConditions([]);
    setPackagingFields([]);
    setConditionMode('all');
    setNewConditionGroup('any');
    setNewConditionIndex('');
    setNewConditionKeyword('');
    setModalVisible(true);
  };

  // 打开编辑弹窗
  const handleEditRule = useCallback((rule: QRCodeRule) => {
    setEditorIssue(null);
    setDraftFolderId(rule.folderId || '');
    setFolderPickerVisible(false);
    setEditorSection('main');
    setDraftPrefixes(rule.fieldPrefixes || {});
    setSample('');
    setNewConditionIndex('');
    setNewConditionKeyword('');
    setNewConditionOperator('contains');
    setConditionPicker(null);
    setEditingRule(rule);
    setRuleName(rule.name);
    setRuleNameError(null);
    setRuleTerminator(displayRuleTerminator(rule.terminator || ''));
    setTerminatorMode(rule.terminator ? 'custom' : 'auto');
    setCustomLeftBracket('');
    setCustomRightBracket('');

    const separatorToDisplay: Record<string, string> = {
      '{}': '{ * }',
      '()': '( * )',
      '[]': '[ * ]',
      '<>': '< * >',
      '\r\n': '回车换行',
      '\n': '换行',
      '\r': '回车',
      '\t': '制表符',
      '\x1D': 'GS',
      '\x1E': 'RS',
    };

    const presetSeparators = [
      '/',
      '|',
      ',',
      '*',
      '#',
      ' ',
      ';',
      ':',
      '{}',
      '()',
      '[]',
      '<>',
      '\r\n',
      '\n',
      '\r',
      '\t',
      '\x1D',
      '\x1E',
    ];
    const [leftBracket, rightBracket, ...rest] = Array.from(rule.separator);
    if (presetSeparators.includes(rule.separator)) {
      setRuleSeparator(separatorToDisplay[rule.separator] || rule.separator);
      setCustomSeparator('');
    } else if (
      !rest.length && leftBracket?.trim() && rightBracket?.trim() &&
      leftBracket !== rightBracket && /[{}()[\]]/.test(rule.separator)
    ) {
      // 自定义包裹格式恰好由两个字符组成；更长的分隔符必须按原值保留。
      setRuleSeparator('special');
      setCustomLeftBracket(leftBracket);
      setCustomRightBracket(rightBracket);
      setCustomSeparator('');
    } else {
      // 其他分隔符（如 ||、:: 等）→ 自定义
      setRuleSeparator('custom');
      setCustomSeparator(rule.separator);
    }

    setSelectedFields(rule.fieldOrder || []);

    setSupplierName(rule.supplierName || '');
    setSupplierId(rule.supplierId || '');
    setSupplierPickerVisible(false);
    setMatchConditions(rule.matchConditions || []);
    setPackagingFields(rule.packagingFields || []);
    setConditionMode(rule.conditionMode ?? 'all');
    setNewConditionGroup('any');

    setModalVisible(true);
  }, []);

  useEffect(() => {
    if (loading || typeof editRuleId !== 'string' || !editRuleId || handledEditRuleRef.current === editRuleId) return;
    handledEditRuleRef.current = editRuleId;
    const target = rules.find(rule => rule.id === editRuleId);
    if (target) handleEditRule(target);
    else showRuleLoadError('该解析规则已删除或不存在，请返回诊断页重新检查');
  }, [editRuleId, handleEditRule, loading, rules, showRuleLoadError]);

  const changeConditionMode = (nextMode: RuleConditionMode) => {
    if (nextMode === 'mixed' && conditionMode !== 'mixed') {
      // Entering groups retains the meaning of the mode the user just had.
      const group: RuleConditionGroup = conditionMode === 'any' ? 'any' : 'all';
      setMatchConditions(previous => previous.map(condition => ({ ...condition, group })));
    }
    setConditionMode(nextMode);
  };

  // 添加匹配条件
  const handleAddMatchCondition = () => {
    const index = parseInt(newConditionIndex, 10);
    if (isNaN(index) || index < 1 || index > selectedFields.length) {
      alert.showWarning('请选择字段');
      return;
    }
    if (!newConditionKeyword.trim()) {
      alert.showWarning('请输入关键字');
      return;
    }

    if (
      matchConditions.some(
        (condition) =>
          condition.fieldIndex === index - 1 &&
          (condition.operator ?? 'contains') === newConditionOperator &&
          condition.keyword.trim().toLowerCase() === newConditionKeyword.trim().toLowerCase()
      )
    ) {
      alert.showWarning('该识别条件已经存在');
      return;
    }
    setMatchConditions((prev) => [
      ...prev,
      {
        fieldIndex: index - 1,
        keyword: newConditionKeyword.trim(),
        operator: newConditionOperator,
        ...(conditionMode === 'mixed' ? { group: newConditionGroup } : {}),
      },
    ]);
    setNewConditionIndex('');
    setNewConditionKeyword('');
  };

  // 保存规则
  const handleSaveRule = async () => {
    if (saving) {
      return;
    }
    if (!ruleName.trim()) {
      setEditorIssue(null);
      setRuleNameError('解析规则名称为必填项');
      editorScrollRef.current?.scrollTo({ y: 0, animated: false });
      ruleNameInputRef.current?.focus();
      return;
    }
    if (selectedFields.length < 2) {
      if (sample) showEditorIssue('请至少选择2个字段', 'main', 'sample');
      else showEditorIssue('请至少选择2个字段', 'fields');
      return;
    }

    if (ruleSeparator === 'special') {
      if (!customLeftBracket.trim() || !customRightBracket.trim()) {
        showEditorIssue('请输入左右分隔符', 'format');
        return;
      }
      if (customLeftBracket.trim() === customRightBracket.trim()) {
        showEditorIssue('左右分隔符不能相同', 'format');
        return;
      }
    }

    const finalSeparator = finalEditorSeparator;
    if (!finalSeparator) {
      showEditorIssue('请输入分隔符', 'format');
      return;
    }

    let terminator: string;
    try {
      terminator = terminatorMode === 'custom' ? decodeRuleTerminator(ruleTerminator) : '';
      if (terminatorMode === 'custom' && !terminator) {
        showEditorIssue('请输入自定义结束符，或选择自动处理', 'format', 'terminator');
        return;
      }
    } catch (error) {
      showEditorIssue(error instanceof Error ? error.message : '结束符格式无效', 'format', 'terminator');
      return;
    }

    const getFieldDisplayName = (field: string): string => {
      if (isIgnoredRuleField(field)) return '忽略此段';
      return FIELD_LABELS[field] || field;
    };

    const separatorToDisplayFormat: Record<string, string> = {
      '{}': '{ * }',
      '()': '( * )',
      '[]': '[ * ]',
      '<>': '< * >',
      '\r\n': '回车换行',
      '\n': '换行',
      '\r': '回车',
      '\t': '制表符',
      '\x1D': 'GS',
      '\x1E': 'RS',
    };

    const separatorForDisplay = separatorToDisplayFormat[finalSeparator] || finalSeparator;
    const separatorDisplay = finalSeparator === ' ' ? '空格' : `"${separatorForDisplay}"`;
    const fieldDisplay = selectedFields.map((f) => getFieldDisplayName(f)).join(' → ');
    const autoDescription = `分隔符: ${separatorDisplay} | 字段: ${fieldDisplay}`;
    const fieldPrefixes = Object.fromEntries(
      Object.entries(draftPrefixes).filter(
        ([fieldName, prefix]) => selectedFields.includes(fieldName) && prefix.trim().length > 0
      )
    );

    // 保存的规则数据（避免 undefined 被 JSON.stringify 忽略）
    const ruleData: Parameters<typeof addRule>[0] = {
      name: ruleName.trim(),
      description: autoDescription,
      separator: finalSeparator,
      terminator,
      fieldOrder: selectedFields,
      isActive: editingRule?.isActive ?? true,
      supplierName: supplierName.trim(),
      supplierId,
      folderId: draftFolderId,
      matchConditions: matchConditions.length > 0 ? matchConditions : [],
      packagingFields: selectedPackagingFields,
      conditionMode,
      fieldPrefixes,
      customFieldIds: [],
    };
    const candidateRule: QRCodeRule = {
      ...draft.rule,
      ...ruleData,
      id: editingRule?.id ?? '__draft__',
    };
    const prefixesOnly = editingRule && selectedFields.some(field =>
      (editingRule.fieldPrefixes?.[field] || '') !== (fieldPrefixes[field] || '')
    ) && ruleData.name === editingRule.name.trim() && ruleData.separator === editingRule.separator &&
      ruleData.terminator === (editingRule.terminator || '') &&
      ruleData.supplierName === (editingRule.supplierName?.trim() || '') &&
      ruleData.supplierId === (editingRule.supplierId || '') &&
      ruleData.folderId === (editingRule.folderId || '') &&
      ruleData.conditionMode === (editingRule.conditionMode ?? 'all') &&
      JSON.stringify([ruleData.fieldOrder, ruleData.matchConditions, ruleData.packagingFields]) ===
        JSON.stringify([editingRule.fieldOrder, editingRule.matchConditions || [], editingRule.packagingFields || []]);

    const persist = async () => {
      setSaving(true);
      try {
        if (editingRule) {
          await updateRule(editingRule.id, prefixesOnly ? { fieldPrefixes } : ruleData);
        } else {
          await addRule(ruleData);
        }
        finishEditor();
        if (returnTo === 'rule-diagnostics') return;
        alert.showSuccess(editingRule ? '规则已更新' : '规则已添加');
        await loadData();
        if (!editingRule && mountedRef.current) {
          normalListOffsetRef.current = { x: 0, y: 0 };
          scrollOffsetRef.current = 0;
          normalListRef.current?.scrollToOffset({ offset: 0, animated: false });
        }
      } catch (error) {
        logger.error('保存规则失败:', error);
        showEditorIssue(error instanceof Error ? error.message : '保存失败');
      } finally {
        setSaving(false);
      }
    };
    if (newConditionKeyword.trim()) {
      showEditorIssue('有尚未添加的识别条件，请先添加或清空关键字', 'conditions');
      return;
    }
    if (sample) {
      const inspection = inspectQRCodeRule(sample, { ...draft.rule, ...ruleData });
      if (!inspection.matched) {
        showEditorIssue(`样本校验未通过：\n${inspection.errors.join('\n')}`, 'main', 'sample');
        return;
      }
    }
    setSaving(true);
    setEditorIssue(null);
    Keyboard.dismiss();
    try {
      const currentRules = await getAllRules();
      const duplicateName = currentRules.find(
        (other) =>
          other.id !== editingRule?.id &&
          normalizeQRCodeRuleName(other.name) === normalizeQRCodeRuleName(ruleData.name)
      );
      if (duplicateName) {
        setRuleNameError('解析规则名称已存在，请更换名称');
        editorScrollRef.current?.scrollTo({ y: 0, animated: false });
        ruleNameInputRef.current?.focus();
        return;
      }
      if (sample && ruleData.isActive) {
        const analysis = analyzeQRCodeRuleDetection(sample, [
          ...currentRules.filter((other) => other.isActive && other.id !== editingRule?.id),
          candidateRule,
        ]);
        const conflictNames = analysis.conflictingRules.map((rule) => rule.name);
        if (conflictNames.length > 1) {
          setSaving(false);
          alert.showAlert(
            '规则冲突',
            `当前样本与 ${conflictNames.join('、')} 优先级相同，扫码无法自动区分。请补充字段前缀、识别条件或结束符。`,
            [
              { text: '返回检查', style: 'cancel' },
              {
                text: '仍然保存',
                onPress: () => {
                  void persist();
                },
              },
            ],
            'warning'
          );
          return;
        }

        if (analysis.selectedRule && analysis.selectedRule.id !== candidateRule.id) {
          setSaving(false);
          alert.showAlert(
            '规则优先级提醒',
            `当前样本扫码时会优先使用“${analysis.selectedRule.name}”，本规则不会处理该样本。请检查字段前缀、识别条件或规则结构。`,
            [
              { text: '返回检查', style: 'cancel' },
              {
                text: '仍然保存',
                onPress: () => {
                  void persist();
                },
              },
            ],
            'warning'
          );
          return;
        }
      }
      await persist();
    } catch (error) {
      showEditorIssue(error instanceof Error ? error.message : '规则冲突检查失败');
    } finally {
      setSaving(false);
    }
  };

  // 切换规则启用状态
  const handleToggleRule = useCallback(async (rule: QRCodeRule) => {
    try {
      await updateRule(rule.id, { isActive: !rule.isActive });
      await loadData();
      showToast(rule.isActive ? '规则已禁用' : '规则已启用', 'success');
    } catch (error) {
      logger.error('更新规则失败:', error);
      showToast('切换失败', 'error');
    }
  }, [loadData, showToast]);

  // 删除规则
  const handleDeleteRule = useCallback((rule: QRCodeRule) => {
    showRuleConfirm(
      '确认删除',
      `确定要删除规则"${rule.name}"吗？`,
      async () => {
        try {
          await deleteRule(rule.id);
          showRuleSuccess('规则已删除');
          await loadData();
        } catch (error) {
          logger.error('删除规则失败:', error);
          showRuleLoadError('删除失败');
        }
      },
      true
    );
  }, [loadData, showRuleConfirm, showRuleSuccess, showRuleLoadError]);

  const openFolder = useCallback((id: string | null) => {
    if (sortSavingRef.current || ruleMenuBusyRef.current) return;
    folderOffsetsRef.current.set(currentFolderId ?? '__root__', scrollOffsetRef.current);
    const offset = folderOffsetsRef.current.get(id ?? '__root__') ?? 0;
    normalListOffsetRef.current = { x: 0, y: offset };
    scrollOffsetRef.current = offset;
    setInitialRuleCount(offset ? Math.max(INITIAL_RULE_BATCH,
      Math.ceil((offset + viewportHeightRef.current) / RULE_CARD_MIN_HEIGHT) + 1) : INITIAL_RULE_BATCH);
    setFolderDirection(id ? 'forward' : 'back');
    setCurrentFolderId(id);
  }, [currentFolderId]);

  useEffect(() => {
    if (!loading && currentFolderId && !folderIds.has(currentFolderId)) openFolder(null);
  }, [loading, currentFolderId, folderIds, openFolder]);

  const openRuleMenu = useCallback((rule: QRCodeRule) => setRuleMenu({ rule, stage: 'actions' }), []);
  const closeRuleMenu = () => { if (!ruleMenuBusyRef.current) setRuleMenu(null); };
  const ruleMenuFolderId = ruleMenu?.rule.folderId && folderIds.has(ruleMenu.rule.folderId) ? ruleMenu.rule.folderId : null;
  const moveSingleRule = async (folderId: string | null) => {
    if (!ruleMenu || ruleMenuBusyRef.current || folderId === ruleMenuFolderId) return;
    ruleMenuBusyRef.current = true;
    setRuleMenuBusy(true);
    let committed = false;
    try {
      await moveRuleMembership([ruleMenu.rule.id], folderId);
      committed = true;
      await refreshOrganization();
      if (mountedRef.current) {
        setRuleMenu(null);
        showToast('规则已移动', 'success');
      }
    } catch (error) {
      if (mountedRef.current) {
        if (committed) setRuleMenu(null);
        showRuleLoadError(committed ? '规则已移动，但列表刷新失败，请重新进入解析规则查看。'
          : error instanceof Error ? error.message : '移动失败，请重试');
      }
    } finally {
      ruleMenuBusyRef.current = false;
      if (mountedRef.current) setRuleMenuBusy(false);
    }
  };

  const prepareNormalList = useCallback(() => {
    const offset = Math.max(0, scrollOffsetRef.current);
    normalListOffsetRef.current = { x: 0, y: offset };
    // A return from the fully measured sort view may start far down the list.
    // Mount a sufficient prefix once to restore that offset without assuming
    // fixed row heights. Ordinary page entry always starts with eight rows.
    setInitialRuleCount(offset > 0
      ? Math.min(listEntries.length, Math.max(INITIAL_RULE_BATCH,
        Math.ceil((offset + viewportHeightRef.current) / RULE_CARD_MIN_HEIGHT) + 1))
      : INITIAL_RULE_BATCH);
  }, [listEntries.length]);

  // 调整顺序模式
  const enterSortMode = useCallback(() => {
    if (visibleRules.length < 2 || sortSavingRef.current) return;
    setManagerVisible(false);
    sortListOffsetRef.current = { x: 0, y: folders.length ? 0 : scrollOffsetRef.current };
    const ids = visibleRules.map((rule) => rule.id);
    orderRef.current = ids;
    setOrder(ids);
    dragIndexRef.current = -1;
    accumulatedRef.current = 0;
    setDraggingId(null);
    draggingIdRef.current = null;
    sortModeRef.current = true;
    setSortMode(true);
  }, [visibleRules, folders.length]);

  const stopAutoScroll = useCallback(() => {
    autoScrollDirectionRef.current = 0;
    if (autoScrollTimerRef.current) {
      clearInterval(autoScrollTimerRef.current);
      autoScrollTimerRef.current = null;
    }
  }, []);

  const resetDrag = useCallback(() => {
    stopAutoScroll();
    dragSessionRef.current += 1;
    cancelAnimation(dragY);
    cancelAnimation(dragScale);
    if (mountedRef.current) setDraggingId(null);
    draggingIdRef.current = null;
    dragY.value = 0;
    dragScale.value = 1;
    dragIndexRef.current = -1;
    accumulatedRef.current = 0;
  }, [dragY, dragScale, stopAutoScroll]);

  const cancelSort = useCallback(() => {
    if (sortSavingRef.current) return;
    resetDrag();
    prepareNormalList();
    sortModeRef.current = false;
    setSortMode(false);
  }, [resetDrag, prepareNormalList]);

  const confirmSort = useCallback(async () => {
    if (sortSavingRef.current || draggingIdRef.current || !sortModeRef.current) return;
    const ids = orderRef.current.slice();
    sortSavingRef.current = true;
    setSortSaving(true);
    resetDrag();
    try {
      // 只调整当前分组在全局展示序列中的子序列，其他分组的相对顺序保持不变。
      const latestRules = await getAllRules();
      const latestFolderIds = new Set((await getAllRuleFolders()).map(folder => folder.id));
      const scopedIds = new Set(latestRules.filter(rule =>
        (rule.folderId && latestFolderIds.has(rule.folderId) ? rule.folderId : null) === currentFolderId
      ).map(rule => rule.id));
      if (scopedIds.size !== ids.length || ids.some(id => !scopedIds.has(id))) {
        throw new Error('规则列表已变化，请取消排序后重新调整');
      }
      let cursor = 0;
      await setRulesDisplayOrder(latestRules.map(rule => scopedIds.has(rule.id) ? ids[cursor++] : rule.id));
      if (!mountedRef.current) return;
      prepareNormalList();
      sortModeRef.current = false;
      setSortMode(false);
      await loadData();
      if (mountedRef.current) showToast('顺序已保存', 'success');
    } catch (error) {
      logger.error('保存规则排序失败:', error);
      if (mountedRef.current) {
        const staleOrderMessage = '规则列表已变化，请取消排序后重新调整';
        showToast(error instanceof Error && error.message === staleOrderMessage
          ? staleOrderMessage : '保存失败，请重试', 'error');
      }
    } finally {
      sortSavingRef.current = false;
      if (mountedRef.current) setSortSaving(false);
    }
  }, [resetDrag, prepareNormalList, loadData, showToast, currentFolderId]);

  const clearDragState = useCallback((session: number) => {
    if (!mountedRef.current || session !== dragSessionRef.current) return;
    setDraggingId(null);
    dragIndexRef.current = -1;
    accumulatedRef.current = 0;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') resetDrag();
    });
    return () => {
      mountedRef.current = false;
      subscription.remove();
      resetDrag();
    };
  }, [resetDrag]);

  useFocusEffect(useCallback(() => () => resetDrag(), [resetDrag]));

  const measureListLayout = useCallback(() => {
    const view = scrollViewRef.current;
    if (view == null) return;
    if (Platform.OS === 'web') {
      const node = (view as unknown as { getScrollableNode?: () => Element | null }).getScrollableNode?.();
      if (node) {
        const rect = node.getBoundingClientRect();
        listLayoutRef.current = { top: rect.top, height: rect.height };
      }
      return;
    }
    const node = findNodeHandle(view);
    if (node == null) return;
    UIManager.measureInWindow(node, (x, y, width, height) => {
      listLayoutRef.current = { top: y, height };
    });
  }, []);

  // 进入排序模式后重新测量列表可视区域，确保边缘自动滚动使用最新位置
  useEffect(() => {
    if (!sortMode) return;
    const timer = setTimeout(() => {
      measureListLayout();
    }, 100);
    return () => clearTimeout(timer);
  }, [sortMode, measureListLayout]);

  const handleDragStart = useCallback(
    (id: string) => {
      if (!mountedRef.current || !sortModeRef.current || sortSavingRef.current) return;
      resetDrag();
      dragIndexRef.current = orderRef.current.indexOf(id);
      if (dragIndexRef.current < 0) return;
      accumulatedRef.current = 0;
      lastTranslationYRef.current = 0;
      dragStartScrollOffsetRef.current = scrollOffsetRef.current;
      dragY.value = 0;
      draggingIdRef.current = id;
      setDraggingId(id);
      dragScale.value = withSpring(1.02, APP_MOTION.sortSpring);
      if (!listLayoutRef.current) {
        measureListLayout();
      }
    },
    [dragY, dragScale, measureListLayout, resetDrag]
  );

  const applyDragPosition = useCallback(
    (effectiveTranslationY: number) => {
      if (!draggingIdRef.current) return;
      const next = moveRuleForDrag(orderRef.current, dragIndexRef.current,
        accumulatedRef.current, effectiveTranslationY, heightsRef.current, Spacing.sm);
      dragIndexRef.current = next.index;
      accumulatedRef.current = next.accumulated;
      dragY.value = next.offset;

      if (next.order !== orderRef.current) {
        orderRef.current = next.order;
        setOrder(next.order);
      }
    },
    [dragY]
  );

  const handleDragUpdate = useCallback(
    (translationY: number, absoluteY: number) => {
      if (!draggingIdRef.current) return;
      lastTranslationYRef.current = translationY;
      const effectiveY =
        translationY + (scrollOffsetRef.current - dragStartScrollOffsetRef.current);
      applyDragPosition(effectiveY);

      const layout = listLayoutRef.current;
      if (!layout) return;
      const edgeSize = Math.min(72, layout.height / 3);
      const topEdge = layout.top + edgeSize;
      const bottomEdge = layout.top + layout.height - edgeSize;
      let direction = 0;
      if (absoluteY < topEdge) direction = -1;
      else if (absoluteY > bottomEdge) direction = 1;

      autoScrollDirectionRef.current = direction;
      if (direction !== 0 && !autoScrollTimerRef.current) {
        autoScrollTimerRef.current = setInterval(() => {
          const maxOffset = Math.max(0, contentHeightRef.current - viewportHeightRef.current);
          const target = Math.min(maxOffset, Math.max(0,
            scrollOffsetRef.current + autoScrollDirectionRef.current * 10));
          if (target !== scrollOffsetRef.current) {
            scrollViewRef.current?.scrollTo({ y: target, animated: false });
          }
        }, 16);
      } else if (direction === 0) {
        stopAutoScroll();
      }
    },
    [applyDragPosition, stopAutoScroll]
  );

  const handleListScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
      if (draggingIdRef.current) {
        const effectiveY =
          lastTranslationYRef.current +
          (scrollOffsetRef.current - dragStartScrollOffsetRef.current);
        applyDragPosition(effectiveY);
      }
    },
    [applyDragPosition]
  );

  const handleDragEnd = useCallback((id: string, success: boolean) => {
    if (draggingIdRef.current !== id) return;
    if (!success) {
      resetDrag();
      return;
    }
    stopAutoScroll();
    draggingIdRef.current = null;
    const session = dragSessionRef.current;
    dragScale.value = withSpring(1, APP_MOTION.sortSpring);
    dragY.value = withSpring(0, APP_MOTION.sortReturnSpring, (finished) => {
      if (finished) {
        runOnJS(clearDragState)(session);
      }
    });
  }, [clearDragState, dragY, dragScale, resetDrag, stopAutoScroll]);

  const dragAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: dragY.value }, { scale: dragScale.value }],
  }));

  const gestureCacheRef = useRef<Map<string, ReturnType<typeof Gesture.Pan>>>(new Map());
  const getDragGesture = useCallback(
    (id: string) => {
      const cached = gestureCacheRef.current.get(id);
      if (cached) return cached;
      const gesture = Gesture.Pan()
        .minDistance(4)
        .runOnJS(true)
        .onStart(() => handleDragStart(id))
        .onUpdate((event) => handleDragUpdate(event.translationY, event.absoluteY))
        .onFinalize((_event, success) => handleDragEnd(id, success));
      gestureCacheRef.current.set(id, gesture);
      return gesture;
    },
    [handleDragStart, handleDragUpdate, handleDragEnd]
  );

  useEffect(() => {
    const ids = new Set(rules.map(rule => rule.id));
    for (const id of gestureCacheRef.current.keys()) {
      if (!ids.has(id)) {
        gestureCacheRef.current.delete(id);
        delete heightsRef.current[id];
      }
    }
  }, [rules]);

  // 切换字段选择
  const toggleField = (fieldKey: string) => {
    const removedIndex = selectedFields.indexOf(fieldKey);
    if (removedIndex >= 0) {
      setDraftPrefixes((current) => {
        const next = { ...current };
        delete next[fieldKey];
        return next;
      });
      setSelectedFields(selectedFields.filter((f) => f !== fieldKey));
      setNewConditionIndex((current) => {
        if (!current) return current;
        const selectedIndex = Number.parseInt(current, 10) - 1;
        if (!Number.isInteger(selectedIndex)) return '';
        if (selectedIndex === removedIndex) return '';
        return selectedIndex > removedIndex ? String(selectedIndex) : current;
      });
      setMatchConditions((current) =>
        current.flatMap((condition) => {
          if (condition.fieldIndex === removedIndex) {
            return [];
          }
          return [
            condition.fieldIndex > removedIndex
              ? { ...condition, fieldIndex: condition.fieldIndex - 1 }
              : condition,
          ];
        })
      );
    } else {
      setSelectedFields([...selectedFields, fieldKey]);
    }
  };

  // 移动字段顺序
  const moveFieldUp = (index: number) => {
    if (index > 0) {
      const newFields = [...selectedFields];
      [newFields[index - 1], newFields[index]] = [newFields[index], newFields[index - 1]];
      setSelectedFields(newFields);
      setNewConditionIndex((current) => {
        const selectedIndex = Number.parseInt(current, 10) - 1;
        if (!Number.isInteger(selectedIndex)) return current;
        if (selectedIndex === index) return String(index);
        if (selectedIndex === index - 1) return String(index + 1);
        return current;
      });
      setMatchConditions((current) =>
        current.map((condition) => {
          if (condition.fieldIndex === index) return { ...condition, fieldIndex: index - 1 };
          if (condition.fieldIndex === index - 1) return { ...condition, fieldIndex: index };
          return condition;
        })
      );
    }
  };

  const moveFieldDown = (index: number) => {
    if (index < selectedFields.length - 1) {
      const newFields = [...selectedFields];
      [newFields[index], newFields[index + 1]] = [newFields[index + 1], newFields[index]];
      setSelectedFields(newFields);
      setNewConditionIndex((current) => {
        const selectedIndex = Number.parseInt(current, 10) - 1;
        if (!Number.isInteger(selectedIndex)) return current;
        if (selectedIndex === index) return String(index + 2);
        if (selectedIndex === index + 1) return String(index + 1);
        return current;
      });
      setMatchConditions((current) =>
        current.map((condition) => {
          if (condition.fieldIndex === index) return { ...condition, fieldIndex: index + 1 };
          if (condition.fieldIndex === index + 1) return { ...condition, fieldIndex: index };
          return condition;
        })
      );
    }
  };

  // 获取字段显示名称
  const getFieldDisplayName = (fieldKey: string): string => {
    if (isIgnoredRuleField(fieldKey)) return '忽略此段';
    return FIELD_LABELS[fieldKey] || fieldKey;
  };

  const assignSampleField = (index: number, field: string, count: number, rawValue = '') => {
    const next = [...selectedFields];
    while (next.length < count) next.push(nextIgnoredRuleField(next));
    if (
      field !== '__ignore__' &&
      next.some((value, position) => position !== index && value === field)
    )
      return;
    const oldField = next[index];
    const nextField =
      field === '__ignore__'
        ? isIgnoredRuleField(oldField)
          ? oldField
          : nextIgnoredRuleField(next)
        : field;
    next[index] = nextField;
    setSelectedFields(next);
    const suggestedPrefix = isIgnoredRuleField(nextField)
      ? ''
      : suggestRuleFieldPrefix(rawValue, finalEditorSeparator);
    setDraftPrefixes((current) => {
      const prefixes = { ...current };
      if (oldField !== nextField) delete prefixes[oldField];
      if (suggestedPrefix && !prefixes[nextField]?.trim()) {
        prefixes[nextField] = suggestedPrefix;
      }
      return prefixes;
    });
  };

  const selectSuggestedSeparator = (separator: string) => {
    const display = Object.entries(SEPARATOR_VALUES).find(([, value]) => value === separator)?.[0];
    if (display || ['/', '|', ',', '*', '#', ' ', ';', ':'].includes(separator)) {
      setRuleSeparator(display ?? separator);
      setCustomSeparator('');
    } else {
      setRuleSeparator('custom');
      setCustomSeparator(separator);
    }
  };

  const rulesById = useMemo(() => new Map(rules.map((rule) => [rule.id, rule])), [rules]);

  const conditionPickerValue = () => {
    switch (conditionPicker) {
      case 'field': return newConditionIndex;
      case 'operator': return newConditionOperator;
      case 'logic': return conditionMode;
      case 'group': return newConditionGroup;
      default: return '';
    }
  };

  const conditionPickerOptions = () => {
    switch (conditionPicker) {
      case 'field': return selectedFields.map((field, index) => ({
        value: String(index + 1), label: `第${index + 1}段 · ${getFieldDisplayName(field)}`,
      }));
      case 'operator': return Object.entries(CONDITION_OPERATORS).map(([value, label]) => ({ value, label }));
      case 'logic': return Object.entries(CONDITION_MODE_LABELS).map(([value, label]) => ({ value, label }));
      case 'group': return [{ value: 'all', label: '必须组（全部满足）' }, { value: 'any', label: '任选组（至少一项）' }];
      default: return [];
    }
  };

  const renderConditionRow = (condition: MatchCondition, index: number) => {
    const fieldKey = selectedFields[condition.fieldIndex];
    const displayName = fieldKey ? getFieldDisplayName(fieldKey) : `第${condition.fieldIndex + 1}个字段`;
    return (
      <View key={index} style={styles.conditionItem}>
        <Text style={styles.conditionText}>
          {`第${condition.fieldIndex + 1}段 · ${displayName} ${CONDITION_OPERATORS[condition.operator ?? 'contains']} "${condition.keyword}"`}
        </Text>
        {conditionMode === 'mixed' && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`将条件${index + 1}移到${(condition.group ?? 'all') === 'all' ? '任选' : '必须'}组`}
            style={styles.conditionGroupAction}
            onPress={() => setMatchConditions(previous => previous.map((item, itemIndex) => itemIndex === index
              ? { ...item, group: (item.group ?? 'all') === 'all' ? 'any' : 'all' }
              : item))}
          >
            <Text style={styles.conditionLabel}>{(condition.group ?? 'all') === 'all' ? '移到任选' : '移到必须'}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`删除条件${index + 1}`}
          style={styles.fieldAction}
          activeOpacity={0.86}
          onPress={() => setMatchConditions(previous => previous.filter((_, itemIndex) => itemIndex !== index))}
        >
          <Feather name="trash-2" size={17} color={theme.error} />
        </TouchableOpacity>
      </View>
    );
  };

  const renderNormalRule = useCallback(({ item, index }: { item: RuleListEntry; index: number }) => {
    if (!('fieldOrder' in item)) return <RuleFolderCard folder={item}
      count={rules.filter(rule => rule.folderId === item.id).length} onOpen={openFolder} />;
    return <View>
      {!currentFolderId && folders.length > 0 && index === folders.length &&
        <Text style={styles.ungroupedHeading}>未分组 · {visibleRules.length} 条规则</Text>}
      <RuleListItem rule={item} onEdit={handleEditRule} onToggle={handleToggleRule} onMore={openRuleMenu} />
    </View>;
  }, [rules, openFolder, currentFolderId, folders.length, styles, visibleRules.length,
    handleEditRule, handleToggleRule, openRuleMenu]);
  const listContentStyle = useMemo(() => [styles.scrollContent, { paddingBottom: 100 }], [styles]);
  const normalListEmpty = useMemo(() => loading ? (
    <View style={styles.emptyContainer}>
      <ActivityIndicator accessibilityLabel="正在加载解析规则" color={theme.primary} />
      <Text style={styles.noFieldsHint}>正在加载解析规则</Text>
    </View>
  ) : <AppEmptyState icon={currentFolderId ? 'folder' : 'sliders'} title={currentFolderId ? '文件夹内暂无规则' : '暂无解析规则'}
    description={currentFolderId ? '可以在这里新增规则，或通过管理移入已有规则。' : '添加后可按不同二维码格式进行识别。'} style={styles.emptyContainer} />,
  [loading, currentFolderId, styles, theme.primary]);

  const issueMessage = editorIssue && (
    <Text key={editorIssue.attempt} accessibilityRole="alert" accessibilityLiveRegion="polite"
      style={[styles.validationText, styles.validationMessage]}
      onLayout={({ nativeEvent }) => {
        editorScrollRef.current?.scrollTo({ y: nativeEvent.layout.y, animated: false });
      }}>
      {editorIssue.message}
    </Text>
  );
  const editorContent = modalVisible ? (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']}
      disableAutoScroll
    >
      <View style={styles.ruleEditorScreen}>
        <View style={styles.ruleEditorHeader}>
          <View style={{ flex: 1 }}>
            <AppModalHeader
              title={
                editorSection === 'main'
                  ? editingRule
                    ? '编辑规则'
                    : '添加规则'
                  : EDITOR_SECTIONS[editorSection]
              }
              onClose={editorFlow.headerClose}
            />
          </View>
        </View>

        <MotionContent contentKey={editorSection} direction={editorSection === 'main' ? 'back' : 'forward'} style={{ flex: 1 }}><ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          key={editorSection}
          ref={editorScrollRef}
          style={styles.ruleEditorBody}
          contentContainerStyle={[{ flexGrow: 1 }, styles.ruleEditorBodyContent]}
          showsVerticalScrollIndicator={true}
        >
          {editorIssue?.position === 'section' && issueMessage}
          {editorSection === 'main' && (
            <>
              <Text style={[styles.inputLabel, ruleNameError && styles.validationText]}>
                规则名称 *
              </Text>
              <TextInput
                accessibilityLabel="规则名称"
                accessibilityHint={ruleNameError ?? undefined}
                ref={ruleNameInputRef}
                style={[styles.textInput, ruleNameError && styles.invalidInput]}
                placeholder="如：极海半导体"
                placeholderTextColor={theme.textMuted}
                value={ruleName}
                onChangeText={(value) => {
                  setRuleName(value);
                  setRuleNameError(value.trim() ? null : '解析规则名称为必填项');
                }}
              />
              {ruleNameError && (
                <Text
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                  style={[styles.validationText, styles.validationMessage]}
                >
                  {ruleNameError}
                </Text>
              )}

              <Text style={styles.inputLabel}>规则文件夹</Text>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="选择规则文件夹"
                style={[styles.textInput, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}
                onPress={() => { Keyboard.dismiss(); setFolderPickerVisible(true); }}>
                <Text style={[styles.fieldSelectText, { flex: 1, flexShrink: 1 }]} numberOfLines={1}>
                  {folders.find(folder => folder.id === draftFolderId)?.name ?? '未分组'}
                </Text>
                <Feather name="chevron-down" size={18} color={theme.textSecondary} />
              </TouchableOpacity>

              <Text style={styles.inputLabel}>规则供应商（可选）</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="选择规则供应商"
                accessibilityValue={{ text: supplierId ? supplierName : supplierName ? `${supplierName}，历史备注未关联` : '未指定，通用规则' }}
                style={[styles.textInput, { flexDirection: 'row', alignItems: 'center', gap: 8 }]}
                onPress={() => { Keyboard.dismiss(); setSupplierPickerVisible(true); }}
              >
                <Text style={[styles.fieldSelectText, { flex: 1, flexShrink: 1 }]}>
                  {supplierId ? supplierName : supplierName ? `${supplierName}（历史备注，未关联）` : '请选择供应商，或保留通用规则'}
                </Text>
                <Feather name="chevron-down" size={18} color={theme.textSecondary} />
              </TouchableOpacity>
              <Text style={styles.conditionHint}>
                {supplierName && !supplierId
                  ? '原供应商备注已保留，选择名录中的供应商后才参与归属核对。'
                  : '多条规则可以关联同一供应商；未指定时沿用原有识别流程。'}
              </Text>

              {editorIssue?.position === 'sample' && issueMessage}
              <RuleSamplePanel
                sample={sample}
                onSampleChange={setSample}
                rule={draft.rule}
                rules={rules}
                configurationError={draft.error}
                fieldLabel={getFieldDisplayName}
                onAssign={assignSampleField}
                onSeparatorSelect={selectSuggestedSeparator}
                onCloseFlow={editorFlow.headerClose}
              />

              <Text style={styles.sectionTitle}>规则设置</Text>
              {(
                [
                  {
                    section: 'format',
                    icon: 'sliders',
                    value:
                      draft.error ||
                      `${finalEditorSeparator === ' ' ? '空格' : displayRuleTerminator(finalEditorSeparator)} · ${terminatorMode === 'custom' ? '自定义结束符' : '自动处理末尾'}`,
                  },
                  { section: 'fields', icon: 'list', value: `${selectedFields.length} 段` },
                  {
                    section: 'prefixes',
                    icon: 'tag',
                    value: `${Object.values(draft.rule.fieldPrefixes || {}).filter((prefix) => prefix.trim()).length} 个前缀`,
                  },
                  {
                    section: 'conditions',
                    icon: 'filter',
                    value: `${CONDITION_MODE_LABELS[conditionMode]} · ${matchConditions.length} 个条件${newConditionKeyword.trim() ? ' · 有待添加条件' : ''}`,
                  },
                  {
                    section: 'packaging',
                    icon: 'box',
                    value: selectedPackagingFields.length ? selectedPackagingFields.map(getFieldDisplayName).join(' + ') : '未启用',
                  },
                ] as const
              ).map((item) => (
                <TouchableOpacity
                  key={item.section}
                  accessibilityRole="button"
                  accessibilityLabel={EDITOR_SECTIONS[item.section]}
                  style={styles.settingsRow}
                  onPress={() => openSection(item.section)}
                >
                  <Feather name={item.icon} size={18} color={theme.textSecondary} />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={styles.settingsTitle}>{EDITOR_SECTIONS[item.section]}</Text>
                    <Text
                      style={[
                        styles.settingsValue,
                        item.section === 'format' && !!draft.error && { color: theme.error },
                      ]}
                    >
                      {item.value}
                    </Text>
                  </View>
                  <Feather name="chevron-right" size={18} color={theme.textMuted} />
                </TouchableOpacity>
              ))}
            </>
          )}

          {editorSection === 'packaging' && (
            <>
              <Text style={styles.inputLabel}>勾选用于区分每一包货的字段</Text>
              <Text style={styles.settingsValue}>有原厂追溯码时按追溯码识别。无码时，勾选箱号并搭配能区分每包的字段，例如型号和批次。</Text>
              <Text style={styles.settingsValue}>未勾选箱号或标签没有箱号时，无码标签可重复扫描。数量会随作业变化，通常无需勾选。</Text>
              {availablePackagingFields.length === 0 && <Text style={styles.noFieldsHint}>请先设置手动字段顺序</Text>}
              {availablePackagingFields.map(field => {
                const checked = selectedPackagingFields.includes(field);
                return (
                  <TouchableOpacity
                    key={field}
                    accessibilityRole="checkbox"
                    accessibilityLabel={getFieldDisplayName(field)}
                    accessibilityState={{ checked }}
                    style={styles.settingsRow}
                    onPress={() => setPackagingFields(previous => checked ? previous.filter(item => item !== field) : [...previous, field])}
                  >
                    <Feather name={checked ? 'check-square' : 'square'} size={18} color={theme.textSecondary} />
                    <Text style={styles.settingsTitle}>{getFieldDisplayName(field)}</Text>
                  </TouchableOpacity>
                );
              })}
            </>
          )}

          {editorSection === 'format' && (
            <>
              <Text style={styles.inputLabel}>分隔符 *</Text>
              <View style={styles.separatorOptions}>
                {[
                  '/',
                  '|',
                  ',',
                  '*',
                  '#',
                  ' ',
                  ';',
                  ':',
                  '回车',
                  '换行',
                  '回车换行',
                  '制表符',
                  'GS',
                  'RS',
                  '{ * }',
                  '( * )',
                  '[ * ]',
                  '< * >',
                ].map((sep) => (
                  <TouchableOpacity
                    key={sep}
                    style={[
                      styles.separatorBtn,
                      ruleSeparator === sep && styles.separatorBtnActive,
                    ]}
                    activeOpacity={0.86}
                    onPress={() => {
                      setRuleSeparator(sep);
                      setCustomSeparator('');
                      setCustomLeftBracket('');
                      setCustomRightBracket('');
                    }}
                  >
                    <Text
                      style={[
                        styles.separatorBtnText,
                        ruleSeparator === sep && styles.separatorBtnTextActive,
                      ]}
                    >
                      {sep === ' ' ? '空格' : sep}
                    </Text>
                  </TouchableOpacity>
                ))}
                <TouchableOpacity
                  style={[
                    styles.separatorBtn,
                    ruleSeparator === 'custom' && styles.separatorBtnActive,
                  ]}
                  activeOpacity={0.86}
                  onPress={() => {
                    setRuleSeparator('custom');
                    setCustomLeftBracket('');
                    setCustomRightBracket('');
                  }}
                >
                  <Text
                    style={[
                      styles.separatorBtnText,
                      ruleSeparator === 'custom' && styles.separatorBtnTextActive,
                    ]}
                  >
                    自定义
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.separatorBtn,
                    ruleSeparator === 'special' && styles.separatorBtnActive,
                  ]}
                  activeOpacity={0.86}
                  onPress={() => {
                    setRuleSeparator('special');
                    setCustomSeparator('');
                  }}
                >
                  <Text
                    style={[
                      styles.separatorBtnText,
                      ruleSeparator === 'special' && styles.separatorBtnTextActive,
                    ]}
                  >
                    特殊
                  </Text>
                </TouchableOpacity>
              </View>

              {/* 自定义分隔符输入框 */}
              {ruleSeparator === 'custom' && (
                <TextInput
                  style={[styles.textInput, { marginTop: Spacing.sm }]}
                  placeholder="请输入自定义分隔符"
                  placeholderTextColor={theme.textMuted}
                  value={customSeparator}
                  onChangeText={setCustomSeparator}
                  maxLength={3}
                />
              )}

              {/* 特殊分隔符输入框 */}
              {ruleSeparator === 'special' && (
                <View
                  style={{
                    marginTop: Spacing.sm,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: Spacing.md,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[
                        styles.inputLabel,
                        { marginBottom: Spacing.xs, fontSize: rf(12) },
                      ]}
                    >
                      左符号
                    </Text>
                    <TextInput
                      style={styles.textInput}
                      placeholder="如 { ( ["
                      placeholderTextColor={theme.textMuted}
                      value={customLeftBracket}
                      onChangeText={setCustomLeftBracket}
                      maxLength={1}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[
                        styles.inputLabel,
                        { marginBottom: Spacing.xs, fontSize: rf(12) },
                      ]}
                    >
                      右符号
                    </Text>
                    <TextInput
                      style={styles.textInput}
                      placeholder="如 } ) ]"
                      placeholderTextColor={theme.textMuted}
                      value={customRightBracket}
                      onChangeText={setCustomRightBracket}
                      maxLength={1}
                    />
                  </View>
                  {customLeftBracket && customRightBracket && (
                    <Text style={{ color: theme.textSecondary, fontSize: rf(12) }}>
                      示例: {customLeftBracket}字段1{customRightBracket}
                      {customLeftBracket}字段2{customRightBracket}
                    </Text>
                  )}
                </View>
              )}

              {editorIssue?.position === 'terminator' && issueMessage}
              <View style={styles.terminatorSection}>
                <Text style={styles.terminatorTitle}>末尾处理</Text>
                <AppSegmentedOptions
                  value={terminatorMode}
                  onChange={setTerminatorMode}
                  options={[
                    { value: 'auto', label: '自动处理', icon: 'check-circle' },
                    { value: 'custom', label: '自定义', icon: 'edit-3' },
                  ]}
                />
                {terminatorMode === 'custom' && (
                  <View style={styles.terminatorDetails}>
                    <Text style={styles.terminatorLabel}>结束符内容</Text>
                    <TextInput
                      accessibilityLabel="规则结束符"
                      style={styles.textInput}
                      placeholder="例如 ; 或 END"
                      placeholderTextColor={theme.textMuted}
                      value={ruleTerminator}
                      onChangeText={setRuleTerminator}
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={384}
                    />
                    <Text style={styles.terminatorLabel}>常用结束符</Text>
                    <View style={styles.separatorOptions}>
                      {[
                        [';', ';'],
                        ['回车', '\\r'],
                        ['换行', '\\n'],
                        ['回车换行', '\\r\\n'],
                        ['制表符', '\\t'],
                        ['GS', '\\x1D'],
                        ['RS', '\\x1E'],
                        ['EOT', '\\x04'],
                      ].map(([label, value]) => (
                        <TouchableOpacity
                          key={label}
                          accessibilityRole="radio"
                          accessibilityLabel={`结束符：${label}`}
                          accessibilityState={{ checked: ruleTerminator === value }}
                          style={[
                            styles.separatorBtn,
                            ruleTerminator === value && styles.separatorBtnActive,
                          ]}
                          activeOpacity={0.86}
                          onPress={() => setRuleTerminator(value)}
                        >
                          <Text
                            style={[
                              styles.separatorBtnText,
                              ruleTerminator === value && styles.separatorBtnTextActive,
                            ]}
                          >
                            {label}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </View>
                )}
              </View>
            </>
          )}
          {editorSection === 'fields' && (
            <>
              <Text style={styles.inputLabel}>标准字段（点击添加/移除）</Text>
              <View style={styles.fieldOptions}>
                {AVAILABLE_FIELDS.map((field) => (
                  <TouchableOpacity
                    key={field}
                    style={[
                      styles.fieldBtn,
                      selectedFields.includes(field) && styles.fieldBtnActive,
                    ]}
                    activeOpacity={0.86}
                    onPress={() => toggleField(field)}
                  >
                    <Text
                      style={[
                        styles.fieldBtnText,
                        selectedFields.includes(field) && styles.fieldBtnTextActive,
                      ]}
                    >
                      {FIELD_LABELS[field]}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="添加忽略段"
                style={styles.ignoreButton}
                onPress={() =>
                  setSelectedFields((fields) => [...fields, nextIgnoredRuleField(fields)])
                }
              >
                <Feather name="plus" size={18} color={theme.primary} />
                <Text style={{ color: theme.primary }}>添加忽略段</Text>
              </TouchableOpacity>

              {/* 已选字段顺序 */}
              {selectedFields.length > 0 && (
                <View style={styles.selectedFieldsContainer}>
                  <Text style={styles.selectedFieldsLabel}>字段顺序（可调整）：</Text>
                  {selectedFields.map((fieldKey, index) => {
                    const displayName = getFieldDisplayName(fieldKey);
                    return (
                      <View key={fieldKey} style={styles.selectedFieldItem}>
                        <Text style={styles.selectedFieldIndex}>{index + 1}.</Text>
                        <Text style={styles.selectedFieldName}>{displayName}</Text>
                        <View style={styles.selectedFieldActions}>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={`上移第${index + 1}段`}
                            disabled={index === 0}
                            style={styles.fieldAction}
                            onPress={() => moveFieldUp(index)}
                          >
                            <Feather
                              name="arrow-up"
                              size={17}
                              color={index === 0 ? theme.textMuted : theme.primary}
                            />
                          </TouchableOpacity>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={`下移第${index + 1}段`}
                            disabled={index === selectedFields.length - 1}
                            style={styles.fieldAction}
                            onPress={() => moveFieldDown(index)}
                          >
                            <Feather name="arrow-down" size={17} color={theme.primary} />
                          </TouchableOpacity>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel={`移除第${index + 1}段`}
                            style={styles.fieldAction}
                            onPress={() => toggleField(fieldKey)}
                          >
                            <Feather name="x" size={17} color={theme.textSecondary} />
                          </TouchableOpacity>
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          )}

          {editorSection === 'prefixes' && (
            <>
              {selectedFields.length === 0 && (
                <Text style={styles.noFieldsHint}>尚未分配字段</Text>
              )}
              {selectedFields.map((field, index) => (
                <View key={field} style={styles.prefixRow}>
                  <Text style={styles.inputLabel}>
                    第{index + 1}段 · {getFieldDisplayName(field)}
                  </Text>
                  <TextInput
                    accessibilityLabel={`第${index + 1}段前缀`}
                    style={styles.textInput}
                    placeholder="未设置"
                    placeholderTextColor={theme.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={draftPrefixes[field] || ''}
                    onChangeText={(value) =>
                      setDraftPrefixes((current) => ({ ...current, [field]: value }))
                    }
                  />
                </View>
              ))}
            </>
          )}

          {/* 识别条件配置 */}
          {editorSection === 'conditions' && (
            <>
              <View style={styles.sectionContainer}>
                <Text style={styles.inputLabel}>识别条件（可选）</Text>

                <View style={styles.conditionInputRow}>
                  <Text style={styles.inputRowLabel}>条件关系</Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="选择条件关系"
                    style={[styles.fieldSelectBtn, styles.conditionPickerButton]}
                    onPress={() => setConditionPicker('logic')}
                  >
                    <Text style={styles.fieldSelectText}>{CONDITION_MODE_LABELS[conditionMode]}</Text>
                    <Feather name="chevron-down" size={16} color={theme.textSecondary} />
                  </TouchableOpacity>
                </View>
                <Text style={styles.conditionHint}>{CONDITION_MODE_HINTS[conditionMode]}</Text>

                {/* 匹配条件列表 */}
                {(matchConditions.length > 0 || conditionMode === 'mixed') && (
                  <View style={styles.conditionsList}>
                    {(conditionMode === 'mixed' ? ['all', 'any'] as const : ['single'] as const).map((group) => (
                      <View key={group}>
                        {group !== 'single' && (
                          <Text style={styles.conditionGroupTitle}>
                            {group === 'all' ? '必须组：以下条件全部满足' : '且 · 任选组：以下条件至少满足一项'}
                          </Text>
                        )}
                        {group !== 'single' && !matchConditions.some(condition => (condition.group ?? 'all') === group) && (
                          <Text style={styles.conditionHint}>未配置此组，不增加限制</Text>
                        )}
                        {matchConditions.map((condition, index) =>
                          group === 'single' || (condition.group ?? 'all') === group
                            ? renderConditionRow(condition, index) : null)}
                      </View>
                    ))}
                  </View>
                )}

                {/* 添加匹配条件 */}
                <View style={styles.addConditionContainer}>
                  {selectedFields.length > 0 ? (
                    <>
                      {conditionMode === 'mixed' && (
                        <View style={styles.conditionInputRow}>
                          <Text style={styles.inputRowLabel}>新增到</Text>
                          <TouchableOpacity
                            accessibilityRole="button"
                            accessibilityLabel="选择新增条件分组"
                            style={[styles.fieldSelectBtn, styles.conditionPickerButton]}
                            onPress={() => setConditionPicker('group')}
                          >
                            <Text style={styles.fieldSelectText}>{newConditionGroup === 'all' ? '必须组（全部满足）' : '任选组（至少一项）'}</Text>
                            <Feather name="chevron-down" size={16} color={theme.textSecondary} />
                          </TouchableOpacity>
                        </View>
                      )}
                      <View style={styles.conditionInputRow}>
                        <Text style={styles.inputRowLabel}>匹配条件</Text>
                        <TouchableOpacity
                          style={styles.fieldSelectBtn}
                          accessibilityRole="button"
                          accessibilityLabel="选择条件字段"
                          activeOpacity={0.86}
                          onPress={() => setConditionPicker('field')}
                        >
                          <Text style={styles.fieldSelectText} numberOfLines={1}>
                            {newConditionIndex &&
                            selectedFields[parseInt(newConditionIndex, 10) - 1]
                              ? getFieldDisplayName(
                                  selectedFields[parseInt(newConditionIndex, 10) - 1]
                                )
                              : '点击选择'}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel="选择匹配方式"
                          style={styles.fieldAction}
                          onPress={() => setConditionPicker('operator')}
                        >
                          <Text style={styles.conditionLabel}>
                            {CONDITION_OPERATORS[newConditionOperator]}
                          </Text>
                          <Feather name="chevron-down" size={14} color={theme.textSecondary} />
                        </TouchableOpacity>
                      </View>
                      <View style={styles.conditionInputRow}>
                        <Text style={styles.inputRowLabel}>关键字</Text>
                        <TextInput
                          accessibilityLabel="识别条件关键字"
                          style={styles.conditionKeywordInput}
                          placeholder="请输入"
                          placeholderTextColor={theme.textMuted}
                          value={newConditionKeyword}
                          onChangeText={setNewConditionKeyword}
                        />
                        <TouchableOpacity
                          style={styles.addConditionBtn}
                          accessibilityRole="button"
                          accessibilityLabel="添加识别条件"
                          activeOpacity={0.86}
                          onPress={handleAddMatchCondition}
                        >
                          <Feather name="plus" size={20} color={theme.buttonPrimaryText} />
                        </TouchableOpacity>
                      </View>
                    </>
                  ) : (
                    <Text style={styles.noFieldsHint}>请先选择字段</Text>
                  )}
                </View>
              </View>
            </>
          )}
        </ScrollView></MotionContent>

        {<RuleOptionPicker
            title={CONDITION_PICKER_TITLES[conditionPicker || 'logic']}
            value={conditionPickerValue()}
            options={conditionPickerOptions()}
            onClose={() => setConditionPicker(null)}
            onSelect={(value) => {
              if (conditionPicker === 'field') setNewConditionIndex(value);
              else if (conditionPicker === 'logic' && (value === 'all' || value === 'any' || value === 'mixed')) changeConditionMode(value);
              else if (conditionPicker === 'group' && (value === 'all' || value === 'any')) setNewConditionGroup(value);
              else if (conditionPicker === 'operator') setNewConditionOperator(value as ConditionOperator);
              setConditionPicker(null);
            }}
           visible={Boolean(conditionPicker)} />}

        <View style={[styles.ruleEditorFooter, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          {editorSection === 'main' ? (
            <AppModalActions
              containerStyle={styles.ruleEditorActions}
              secondaryLabel="取消"
              onSecondaryPress={() => editorFlow.back()}
              secondaryDisabled={saving}
              primaryLabel={saving ? '保存中...' : '保存'}
              onPrimaryPress={handleSaveRule}
              primaryDisabled={saving}
            />
          ) : (
            <AppModalFlowActions flow={editorFlow} onPrevious={editorPrevious} containerStyle={styles.ruleEditorActions} backLabel="取消"
              primary={{ label: '完成', onPress: finishSection }} />
          )}
        </View>
      </View>
    </Screen>
  ) : null;
  const supplierPickerContent = <SupplierManager
          mode="select"
          value={supplierId ? supplierName : ''}
          onSelect={(name, id) => {
            setSupplierName(name);
            setSupplierId(id || '');
            setSupplierPickerVisible(false);
          }}
          onDeleted={() => undefined}
          onClose={() => setSupplierPickerVisible(false)}
         visible={Boolean(supplierPickerVisible)} />;
  const folderPickerContent = folderPickerVisible ? <RuleOptionPicker title="选择规则文件夹"
    value={draftFolderId} options={[{ value: '', label: '未分组' }, ...folders.map(folder => ({ value: folder.id, label: folder.name }))]}
    onSelect={id => { setDraftFolderId(id); setFolderPickerVisible(false); }}
    onClose={() => setFolderPickerVisible(false)} /> : null;

  // Diagnosis opens an editor page, so only the stack performs its enter/exit transition.
  // The ordinary settings list retains its existing native Modal editor.
  if (diagnosticEditor) {
    return (
      <>
        {editorContent ?? (
          <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
            safeAreaEdges={['top', 'left', 'right']} disableAutoScroll>
            <View style={styles.ruleEditorHeader}>
              <AppModalHeader title="编辑规则" onClose={editorFlow.headerClose} />
            </View>
            <View style={styles.emptyContainer}>
              {loading ? <ActivityIndicator accessibilityLabel="正在加载解析规则" color={theme.primary} /> : null}
              <Text style={styles.noFieldsHint}>{loading ? '正在加载解析规则' : '该解析规则暂时无法打开，请返回诊断页重新检查'}</Text>
            </View>
          </Screen>
        )}
        {supplierPickerContent}
        {folderPickerContent}
        {alert.AlertComponent}
        <ToastContainer />
      </>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'} disableAutoScroll>
      <View style={styles.container}>
        {/* 头部 */}
        <View style={styles.header}>
          {sortMode ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="取消排序"
              style={[styles.headerAction, sortSaving && styles.actionDisabled]}
              activeOpacity={0.86}
              onPress={cancelSort}
              disabled={sortSaving}
              accessibilityState={{ disabled: sortSaving }}
            >
              <Text style={styles.headerActionText}>取消</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={styles.backButton}
              activeOpacity={0.86}
              onPress={() => currentFolderId ? openFolder(null) : router.back()}
              accessibilityLabel={currentFolderId ? '返回规则列表' : '返回上一页'}
            >
              <Feather name="arrow-left" size={20} color={theme.textPrimary} />
            </TouchableOpacity>
          )}
          <View style={styles.headerContent}>
            <Text style={styles.title} numberOfLines={1}>{sortMode ? '调整顺序' : currentFolder?.name ?? '解析规则'}</Text>
          </View>
          {sortMode ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="完成排序"
              style={[styles.addButton, (sortSaving || draggingId !== null) && styles.actionDisabled]}
              activeOpacity={0.86}
              onPress={confirmSort}
              disabled={sortSaving || draggingId !== null}
              accessibilityState={{ disabled: sortSaving || draggingId !== null, busy: sortSaving }}
            >
              <Text style={styles.addButtonText}>{sortSaving ? '保存中' : '完成'}</Text>
            </TouchableOpacity>
          ) : (
            <>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel="管理解析规则"
              onPress={() => setManagerVisible(true)} style={styles.manageButton}>
              <Feather name="more-horizontal" size={22} color={theme.textPrimary} />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="新增解析规则"
              style={styles.addButton}
              activeOpacity={0.86}
              onPress={handleAddRule}
            >
              <Feather name="plus" size={18} color={theme.buttonPrimaryText} />
              <Text style={styles.addButtonText}>新增</Text>
            </TouchableOpacity>
            </>
          )}
        </View>

        {/* 普通浏览只挂载可视批次；排序时保留完整布局及原拖动算法。 */}
        <MotionContent contentKey={currentFolderId ?? '__root__'} direction={folderDirection} style={{ flex: 1 }}>
        {sortMode ? (
          <ScrollView
            ref={scrollViewRef}
            style={styles.container}
            scrollEnabled={!draggingId}
            contentOffset={sortListOffsetRef.current}
            contentContainerStyle={listContentStyle}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={handleListScroll}
            onLayout={(event) => {
              viewportHeightRef.current = event.nativeEvent.layout.height;
              measureListLayout();
            }}
            onContentSizeChange={(_width, height) => { contentHeightRef.current = height; }}
          >
            <View style={{ gap: Spacing.sm }}>
              <Text style={styles.sortHint}>拖动右侧手柄调整当前列表顺序，完成后点右上角完成</Text>
              {order.map((id) => {
                const rule = rulesById.get(id);
                if (!rule) return null;
                const isDragging = draggingId === id;
                return (
                    <Animated.View
                      key={id}
                      onLayout={(event) => { heightsRef.current[id] = event.nativeEvent.layout.height; }}
                      layout={isDragging ? undefined : SORT_LAYOUT_TRANSITION}
                      style={[
                        styles.ruleItem,
                        isDragging && styles.ruleItemDragging,
                        draggingId !== null && !isDragging && styles.ruleItemDimmed,
                        isDragging && dragAnimatedStyle,
                      ]}
                    >
                      <View style={styles.ruleContent}><RuleCardContent rule={rule} styles={styles} /></View>
                      <GestureDetector gesture={getDragGesture(id)}><View
                        accessibilityLabel={`拖动排序${rule.name}`} style={styles.dragHandle}>
                        <Feather name="menu" size={20} color={isDragging ? theme.primary : theme.textMuted} />
                      </View></GestureDetector>
                    </Animated.View>
                );
              })}
            </View>
          </ScrollView>
        ) : (
          <FlatList
            key={currentFolderId ?? '__root__'}
            ref={normalListRef}
            data={listEntries}
            renderItem={renderNormalRule}
            keyExtractor={ruleListKey}
            initialNumToRender={initialRuleCount}
            maxToRenderPerBatch={6}
            windowSize={5}
            removeClippedSubviews={false}
            contentOffset={normalListOffsetRef.current}
            style={styles.container}
            contentContainerStyle={listContentStyle}
            ItemSeparatorComponent={renderRuleSeparator}
            ListEmptyComponent={normalListEmpty}
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={handleListScroll}
            onLayout={(event) => { viewportHeightRef.current = event.nativeEvent.layout.height; }}
          />
        )}
        </MotionContent>
      </View>

      {/* 普通规则列表仍使用原有编辑弹窗。 */}
      {<Modal
        visible={Boolean(modalVisible)}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={requestEditorBack}
      >{modalVisible ? <>
        {editorContent}
        {alert.AlertComponent}
      </> : null}</Modal>}

      {supplierPickerContent}
      {folderPickerContent}
      <RuleFolderManager visible={managerVisible} rules={rules} folders={folders} currentFolderId={currentFolderId}
        onClose={() => setManagerVisible(false)} onMoveRules={moveRuleMembership} onChanged={refreshOrganization} onSortRules={enterSortMode} />
      <RuleRowActions visible={Boolean(ruleMenu)} title={ruleMenu?.stage === 'move' ? '移动到文件夹' : '管理规则'}
        detail={ruleMenu?.rule.name} onClose={closeRuleMenu}
        busy={ruleMenuBusy} onPrevious={ruleMenu?.stage === 'move' ? () => {
          if (!ruleMenuBusyRef.current) setRuleMenu({ ...ruleMenu, stage: 'actions' });
        } : undefined}
        options={ruleMenu?.stage === 'move' ? [
          ...(ruleMenuFolderId ? [{ value: '', label: '移回未分组' }] : []),
          ...folders.filter(folder => folder.id !== ruleMenuFolderId).map(folder => ({ value: folder.id, label: folder.name })),
        ].map(option => ({ ...option, disabled: ruleMenuBusy, onPress: () => { void moveSingleRule(option.value || null); } }))
          : [
            { value: 'move', label: '移动到文件夹', disabled: folders.length === 0,
              onPress: () => { if (ruleMenu) setRuleMenu({ ...ruleMenu, stage: 'move' }); } },
            { value: 'delete', label: '删除规则', danger: true, onPress: () => {
              if (!ruleMenu) return;
              const target = ruleMenu.rule;
              setRuleMenu(null);
              handleDeleteRule(target);
            } },
          ]} />

      {/* 自定义弹窗 */}
      {!modalVisible && alert.AlertComponent}
      <ToastContainer />
    </Screen>
  );
}
