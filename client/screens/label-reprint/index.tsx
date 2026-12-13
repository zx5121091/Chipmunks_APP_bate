import { useResponsiveStyles } from '@/hooks/useResponsiveStyles';
import { useScannerSession } from '@/hooks/useScannerSession';
import { AppModal as Modal } from '@/components/AppModal';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, ScrollView, Text, View, useWindowDimensions, type TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { AppIcon } from '@/components/AppIcon';
import { AppModalCard } from '@/components/AppModalCard';
import { AppModalViewport } from '@/components/AppModalViewport';
import { IntegerInput } from '@/components/IntegerInput';
import { CustomAlert, type AlertButtonType } from '@/components/CustomAlert';
import { Screen } from '@/components/Screen';
import { UiTabHeader, UiToolbarButton } from '@/components/UiRedesign';
import { WarehouseScanInput, type WarehouseScanInputHandle } from '@/components/WarehouseScanInput';
import { useTheme } from '@/hooks/useTheme';
import { Spacing } from '@/constants/theme';
import { ERP_ACCOUNTS, isErpAccountAvailable } from '@/utils/erpAccounts';
import { feedbackError, feedbackPrintResult } from '@/utils/feedback';
import {
  activateInternalLabelCorrection, cancelInternalLabelCorrection, createInternalLabelTasks, loadInternalLabelTasks,
  type InternalLabelStock,
} from '@/utils/internalLabels';
import {
  applyLabelQuantityCorrection, getLabelPrintCopies, IgnoredLabelReprintScan,
  LabelReprintValidationError, parseLabelCorrectionQuantity, prepareLabelReprint,
  submitLabelReprint, type LabelReprintTask,
} from '@/utils/labelReprint';
import { InternalLabelForm } from './InternalLabelForm';
import { RelabelEditor } from './RelabelEditor';
import { buildRelabelRecords, openRelabel, type RelabelDraft } from '@/utils/relabel';
import { loadRelabelJobs, runRelabelJob, stageRelabelJob, type RelabelJob, type ResumeAction } from '@/utils/relabelJobs';
import { preflightRelabel } from '@/utils/labelReprint';
import { createStyles } from './styles';

const AUTO_SUBMIT_DELAY_MS = 150;

type InternalLabelChange = { task: LabelReprintTask; action: 'activate' | 'cancel' };
type Notice = { title: string; message: string; retryTask?: LabelReprintTask; internalChange?: InternalLabelChange;
  resume?: { job: RelabelJob; action: ResumeAction } };

const needsInternalLabelReplacement = (task: LabelReprintTask) =>
  task.internalAction === 'correction' && !task.internalActivated && !task.internalCanceled;

// A missing receipt is not evidence that a second print is safe.
const printOutcome = (task: LabelReprintTask) => {
  if (task.status === 'submitted') return needsInternalLabelReplacement(task) ? 'replacement' : 'submitted';
  return task.status === 'failed' && !task.resultUnknown ? 'failed' : 'pending';
};

const canRetryLabelTask = (task: LabelReprintTask) =>
  !task.internalCanceled && (task.status === 'failed' || task.status === 'pending') && task.retryAllowed !== false;

const getTaskStatusLabel = (task: LabelReprintTask) => {
  if (task.internalCanceled) return '已取消换贴';
  if (task.status === 'submitted' && needsInternalLabelReplacement(task)) return '已提交打印，待确认换贴';
  if (task.status === 'submitted' && task.internalActivated) return '已换贴，新标签已启用';
  if (task.status === 'submitted') return '已提交同步助手';
  if (task.status === 'submitting') return '正在提交';
  if (task.status === 'pending') return '待提交';
  return task.retryAllowed === false ? '本次未打印' : '失败待处理';
};

const describeTaskLabel = (task: LabelReprintTask) => [
  task.record.specification?.trim() || task.model,
  task.internalPackageId ? `包号：${task.internalPackageId}` : task.batch ? `批次：${task.batch}` : '',
  task.internalPackageId ? '' : task.traceNo ? `追溯码：${task.traceNo}` : task.boxNo ? `箱号：${task.boxNo}` : '',
].filter(Boolean).join('\n');

export default function LabelReprintScreen() {
  const { theme, isDark } = useTheme();
  const styles = useResponsiveStyles(theme, createStyles);
  const { height: windowHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [taskViewportHeight, setTaskViewportHeight] = useState(0);
  const taskOverlayPadding = {
    paddingTop: Math.max(Spacing.md, insets.top),
    paddingBottom: Math.max(Spacing.md, insets.bottom),
  };
  const modalHeightLimit = Math.max(0, Math.min(
    windowHeight * 0.82,
    680,
    windowHeight - taskOverlayPadding.paddingTop - taskOverlayPadding.paddingBottom,
  ));
  const taskModalHeight = Math.min(modalHeightLimit, taskViewportHeight || windowHeight);
  const scannerRef = useRef<WarehouseScanInputHandle>(null);
  const activeRef = useRef(false);
  const sessionRef = useRef(0);
  const pendingScansRef = useRef<string[]>([]);
  const busyRef = useRef(false);
  const modalOpenRef = useRef(false);
  const quantityModeRef = useRef(false);
  const relabelModeRef = useRef(false);
  const [relabelMode, setRelabelMode] = useState(false);
  const [draft, setDraft] = useState<RelabelDraft | null>(null);
  const [relabelError, setRelabelError] = useState('');
  const [jobs, setJobs] = useState<RelabelJob[]>([]);
  const [printingJobId, setPrintingJobId] = useState<string | null>(null);
  const [jobsError, setJobsError] = useState('');
  const jobsRead = useRef(0);
  const refreshJobs = useCallback(async () => {
    const read = ++jobsRead.current;
    const session = sessionRef.current;
    const current = () => activeRef.current && sessionRef.current === session && jobsRead.current === read;
    try {
      const stored = await loadRelabelJobs();
      if (current()) { setJobs(stored); setJobsError(''); }
    } catch {
      if (current()) setJobsError('改标任务未能加载，请重新读取');
    }
  }, []);
  const correctionScanPendingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const [processing, setProcessing] = useState(false);
  // Supplier reprints are visit-local. Internal label jobs are restored on focus.
  const [tasks, setTasks] = useState<LabelReprintTask[]>([]);
  const [unreadableTaskIds, setUnreadableTaskIds] = useState<string[]>([]);
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const loadingHistorySession = useRef<number | null>(null);
  const [queueVersion, setQueueVersion] = useState(0);
  const [showTasks, setShowTasks] = useState(false);
  const taskHistoryRef = useRef({ tasks, historyStatus, unreadableTaskIds });
  useLayoutEffect(() => {
    taskHistoryRef.current = { tasks, historyStatus, unreadableTaskIds };
  }, [tasks, historyStatus, unreadableTaskIds]);
  const [showInternalForm, setShowInternalForm] = useState(false);
  const [internalLabelAccount, setInternalLabelAccount] = useState(
    () => (ERP_ACCOUNTS.find(isErpAccountAvailable) ?? ERP_ACCOUNTS[0]).key,
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [feedback, setFeedback] = useState('');
  const [feedbackIsError, setFeedbackIsError] = useState(false);
  const [quantityMode, setQuantityMode] = useState(false);
  const [correctionTask, setCorrectionTask] = useState<LabelReprintTask | null>(null);
  const [quantityInput, setQuantityInput] = useState('');
  const quantityInputRef = useRef<TextInput>(null);
  const [quantityError, setQuantityError] = useState('');

  const quantityPreview = useMemo(() => {
    if (!correctionTask || !quantityInput.trim()) return null;
    try {
      const quantity = parseLabelCorrectionQuantity(quantityInput);
      return { quantity, error: '' };
    } catch (error) {
      return { quantity: null, error: error instanceof Error ? error.message : '请输入大于 0 的整数' };
    }
  }, [correctionTask, quantityInput]);

  const focusScanner = useCallback((delay = 0) => {
    if (activeRef.current && !modalOpenRef.current && !(relabelModeRef.current && correctionScanPendingRef.current)) scannerRef.current?.focus(delay);
  }, []);

  const {
    inputValue, handleInputChange, handleSubmitEditing, resetScannerInput, submitScannerInput,
  } = useScannerSession({
    inputRef: scannerRef,
    getSession: () => activeRef.current ? sessionRef.current : null,
    canAccept: () => activeRef.current && !modalOpenRef.current && !correctionScanPendingRef.current,
    getTiming: (text) => text.trim() ? { delay: AUTO_SUBMIT_DELAY_MS } : null,
    onScan: (raw) => {
      pendingScansRef.current.push(raw);
      // The correction mode captures exactly one label, including when native
      // input delivers the end of this scan together with a second label.
      if (quantityModeRef.current || relabelModeRef.current) correctionScanPendingRef.current = true;
      setQueueVersion((value) => value + 1);
      focusScanner();
    },
  });

  const clearScannerInput = useCallback(() => {
    resetScannerInput({ clearNative: true });
  }, [resetScannerInput]);

  const updateTask = useCallback((task: LabelReprintTask) => {
    setTasks((previous) => {
      const existing = previous.findIndex((item) => item.id === task.id);
      if (existing < 0) return [task, ...previous];
      return previous.map((item) => item.id === task.id ? task : item);
    });
  }, []);

  const loadTaskHistory = useCallback(async () => {
    const session = sessionRef.current;
    if (!activeRef.current || loadingHistorySession.current === session) return;
    loadingHistorySession.current = session;
    setHistoryStatus('loading');
    try {
      const { tasks: stored, unreadableIds } = await loadInternalLabelTasks(result => {
        if (activeRef.current && sessionRef.current === session) updateTask(result);
      });
      if (!activeRef.current || sessionRef.current !== session) return;
      setUnreadableTaskIds(unreadableIds);
      setTasks(current => {
        const ids = new Set(current.map(task => task.id));
        return [...current, ...stored.filter(job => !ids.has(job.id))];
      });
      setHistoryStatus('ready');
    } catch {
      if (activeRef.current && sessionRef.current === session) setHistoryStatus('failed');
    } finally {
      if (loadingHistorySession.current === session) loadingHistorySession.current = null;
    }
  }, [updateTask]);

  useFocusEffect(useCallback(() => {
    sessionRef.current += 1;
    activeRef.current = true;
    busyRef.current = false;
    modalOpenRef.current = false;
    quantityModeRef.current = false;
    relabelModeRef.current = false;
    setRelabelMode(false);
    setDraft(null);
    setRelabelError('');
    setJobs([]);
    setPrintingJobId(null);
    setJobsError('');
    correctionScanPendingRef.current = false;
    pendingScansRef.current = [];
    clearScannerInput();
    setProcessing(false);
    setTasks([]);
    setUnreadableTaskIds([]);
    setTaskViewportHeight(0);
    setShowTasks(false);
    setShowInternalForm(false);
    setNotice(null);
    setFeedback('');
    setFeedbackIsError(false);
    setQuantityMode(false);
    setCorrectionTask(null);
    setQuantityInput('');
    setQuantityError('');
    focusScanner(120);
    void loadTaskHistory();
    void refreshJobs();
    return () => {
      activeRef.current = false;
      sessionRef.current += 1;
      clearScannerInput();
      abortRef.current?.abort();
      abortRef.current = null;
      pendingScansRef.current = [];
      busyRef.current = false;
      modalOpenRef.current = false;
      quantityModeRef.current = false;
      correctionScanPendingRef.current = false;
      setDraft(null);
      setRelabelError('');
      setProcessing(false);
      setTasks([]);
      setShowTasks(false);
      setShowInternalForm(false);
      setNotice(null);
      setFeedback('');
      setFeedbackIsError(false);
      setQuantityMode(false);
      setCorrectionTask(null);
      setQuantityInput('');
      setQuantityError('');
    };
  }, [clearScannerInput, focusScanner, loadTaskHistory, refreshJobs]));

  const displayResult = useCallback((result: LabelReprintTask, source: 'scan' | 'quantity' | 'retry') => {
    updateTask(result);
    const outcome = printOutcome(result);
    void feedbackPrintResult(outcome);
    const needsReplacement = outcome === 'replacement';
    setFeedback(result.status === 'submitted'
      ? needsReplacement ? '已提交两张新标签，换贴后请在任务中确认'
        : result.lastMessage || `已提交${getLabelPrintCopies(result) === 1 ? '一' : '两'}张标签，请核对是否实际出纸`
      : result.lastError || '标签打印提交失败');
    setFeedbackIsError(result.status !== 'submitted');
    if (needsReplacement) {
      modalOpenRef.current = true;
      setShowTasks(true);
      setNotice(null);
    } else if (result.status === 'submitted' && source === 'retry') {
      // 历史任务可能在等待打印回执时才加载完成，按最新列表决定是否返回扫码。
      const history = taskHistoryRef.current;
      const outstanding = history.tasks.some(task => task.id !== result.id &&
        (canRetryLabelTask(task) || needsInternalLabelReplacement(task) || task.status === 'submitting'));
      if (history.historyStatus === 'ready' && !history.unreadableTaskIds.length && !outstanding) {
        modalOpenRef.current = false;
        setShowTasks(false);
        setTaskViewportHeight(0);
      }
    } else if (result.status === 'submitted' && source === 'quantity') {
      modalOpenRef.current = false;
    } else if (result.status === 'failed') {
      clearScannerInput();
      modalOpenRef.current = true;
      setShowTasks(true);
    }
  }, [clearScannerInput, updateTask]);

  const processNextScan = useCallback(async () => {
    if (!activeRef.current || busyRef.current || modalOpenRef.current) return;
    const raw = pendingScansRef.current.shift();
    if (!raw) return;
    const session = sessionRef.current;
    const correctingQuantity = quantityModeRef.current;
    const isCurrent = () => activeRef.current && sessionRef.current === session;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setProcessing(true);
    setFeedback(relabelModeRef.current ? '正在读取原标签' : correctingQuantity ? '正在解析标签，请稍后输入正确数量' : '正在解析标签并提交补打');
    setFeedbackIsError(false);
    let submitting = false;
    try {
      const prepared = await prepareLabelReprint(raw);
      if (!isCurrent()) return;
      if (relabelModeRef.current) {
        const editor = openRelabel(prepared);
        clearScannerInput();
        Keyboard.dismiss();
        modalOpenRef.current = true;
        setRelabelError('');
        setDraft(editor);
        setFeedback('');
        return;
      }
      if (correctingQuantity) {
        clearScannerInput();
        modalOpenRef.current = true;
        setCorrectionTask(prepared);
        setQuantityInput('');
        setQuantityError('');
        setFeedback('请输入正确数量，确认后打印两张标签');
        return;
      }
      updateTask({ ...prepared, status: 'submitting' });
      submitting = true;
      const result = await submitLabelReprint(prepared, { signal: controller.signal, shouldContinue: isCurrent });
      if (!isCurrent()) return;
      displayResult(result, 'scan');
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof IgnoredLabelReprintScan) {
        correctionScanPendingRef.current = false;
        setFeedback('');
        setFeedbackIsError(false);
        return;
      }
      const message = error instanceof Error ? error.message : '无法识别标签，请检查解析规则和型号绑定';
      if (submitting) void feedbackPrintResult('failed');
      else void feedbackError('scanInvalid');
      correctionScanPendingRef.current = false;
      setFeedback(message);
      setFeedbackIsError(true);
      clearScannerInput();
      modalOpenRef.current = true;
      setNotice({ title: error instanceof LabelReprintValidationError ? error.title : '无法补打', message });
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        busyRef.current = false;
        setProcessing(false);
        if (pendingScansRef.current.length > 0) setQueueVersion((value) => value + 1);
        focusScanner(80);
      }
    }
  }, [clearScannerInput, displayResult, focusScanner, updateTask]);

  // Accept hardware scans while one task submits, and process them in order.
  useEffect(() => { void processNextScan(); }, [processNextScan, queueVersion, processing, showTasks, showInternalForm, notice, correctionTask]);

  const toggleQuantityMode = useCallback(() => {
    if (!activeRef.current || busyRef.current || modalOpenRef.current || pendingScansRef.current.length > 0) return;
    clearScannerInput();
    quantityModeRef.current = !quantityModeRef.current;
    correctionScanPendingRef.current = false;
    setQuantityMode(quantityModeRef.current);
    setFeedback('');
    setFeedbackIsError(false);
    focusScanner(80);
  }, [clearScannerInput, focusScanner]);

  const toggleRelabel = () => {
    if (!activeRef.current || busyRef.current || modalOpenRef.current || pendingScansRef.current.length) return;
    clearScannerInput();
    relabelModeRef.current = !relabelModeRef.current;
    setRelabelMode(relabelModeRef.current);
    setDraft(null);
    setRelabelError('');
    correctionScanPendingRef.current = false;
    setFeedback('');
    Keyboard.dismiss();
    focusScanner(80);
  };

  const closeRelabelEditor = () => {
    if (busyRef.current) return;
    Keyboard.dismiss();
    clearScannerInput();
    modalOpenRef.current = false;
    correctionScanPendingRef.current = false;
    setDraft(null);
    setRelabelError('');
    setFeedback('已取消改标，本次未打印');
    focusScanner(80);
  };

  const printEdited = async (input: { values: string[]; serial: boolean; count: string } | { job: RelabelJob; action: ResumeAction }) => {
    if (!activeRef.current || busyRef.current) return;
    const session = sessionRef.current;
    const current = () => activeRef.current && sessionRef.current === session;
    const controller = new AbortController();
    abortRef.current = controller;
    const showProgress = (job: RelabelJob) => {
      if (!current()) return;
      // An older history read must not replace a newly persisted print receipt.
      jobsRead.current += 1;
      setJobs(previous => previous.some(item => item.id === job.id)
        ? previous.map(item => item.id === job.id ? job : item)
        : [...previous, job].sort((a, b) => b.created.localeCompare(a.created)));
    };
    const options = { signal: controller.signal, shouldContinue: current };
    busyRef.current = true;
    setProcessing(true);
    setRelabelError('');
    setNotice(null);
    let staged = 'job' in input;
    try {
      let job: RelabelJob;
      let target;
      if ('job' in input) job = input.job;
      else {
        if (!draft) return;
        Keyboard.dismiss();
        const records = await buildRelabelRecords(draft, input.values, input.serial, input.count);
        target = await preflightRelabel(records, options);
        if (!current()) return;
        job = await stageRelabelJob(records);
        staged = true;
        if (!current()) return;
        setDraft(null);
        modalOpenRef.current = false;
        setFeedback('正在按份提交改标任务');
      }
      setPrintingJobId(job.id);
      showProgress(job);
      const result = await runRelabelJob(job, 'action' in input ? input.action : 'continue', { ...options, onProgress: showProgress }, target);
      if (!current()) return;
      const done = result.state === 'done';
      // Manually acknowledging the last sheet does not submit another print.
      const acknowledgedLast = 'action' in input && input.action === 'printed' && job.next + 1 === job.total;
      if (!acknowledgedLast) {
        void feedbackPrintResult(done ? 'submitted' : result.next > 0 ? 'partial'
          : result.state === 'ready' ? 'failed' : 'pending');
      }
      setFeedback(done ? `改标 ${result.total} 份已处理，请核对实际出纸` : result.message || '请在打印任务中继续处理');
      setFeedbackIsError(!done);
      if (!done) { modalOpenRef.current = true; setShowTasks(true); }
    } catch (e) {
      if (!current()) return;
      const message = e instanceof Error ? e.message : '改标任务处理失败';
      void feedbackPrintResult(staged ? 'pending' : 'failed');
      if (staged) { modalOpenRef.current = true; setShowTasks(true); setNotice({ title: '请核对改标任务', message }); }
      else setRelabelError(message);
    } finally {
      if (current()) {
        if (staged) { correctionScanPendingRef.current = false; await refreshJobs(); }
        if (current()) {
          setPrintingJobId(null);
          busyRef.current = false;
          abortRef.current = null;
          setProcessing(false);
          focusScanner(80);
        }
      }
    }
  };

  const closeQuantityCorrection = useCallback(() => {
    if (busyRef.current) return;
    clearScannerInput();
    pendingScansRef.current = [];
    quantityModeRef.current = false;
    correctionScanPendingRef.current = false;
    modalOpenRef.current = false;
    setQuantityMode(false);
    setCorrectionTask(null);
    setQuantityInput('');
    setQuantityError('');
    setFeedback('已取消修改数量，本次未打印');
    setFeedbackIsError(false);
    Keyboard.dismiss();
    focusScanner(80);
  }, [clearScannerInput, focusScanner]);

  const confirmQuantityCorrection = useCallback(async () => {
    if (!activeRef.current || busyRef.current || !correctionTask) return;
    let quantity: number;
    try {
      quantity = parseLabelCorrectionQuantity(quantityInput);
    } catch (error) {
      setQuantityError(error instanceof Error ? error.message : '请输入大于 0 的整数');
      return;
    }
    const session = sessionRef.current;
    const isCurrent = () => activeRef.current && sessionRef.current === session;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setProcessing(true);
    setQuantityError('');
    let editedTask: LabelReprintTask | null = null;
    try {
      editedTask = await applyLabelQuantityCorrection(correctionTask, quantity);
      if (!isCurrent()) return;
      updateTask({ ...editedTask, status: 'submitting' });
      const result = await submitLabelReprint(editedTask, { signal: controller.signal, shouldContinue: isCurrent });
      if (!isCurrent()) return;
      quantityModeRef.current = false;
      correctionScanPendingRef.current = false;
      setQuantityMode(false);
      setCorrectionTask(null);
      setQuantityInput('');
      Keyboard.dismiss();
      // A failed print uses the existing receipt/retry flow, retaining this
      // task's already corrected QR and trace number without incrementing again.
      displayResult(result, 'quantity');
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '数量修改失败，请核对标签和解析规则';
      if (!editedTask) {
        void feedbackPrintResult('failed');
        setQuantityError(message);
      } else {
        quantityModeRef.current = false;
        correctionScanPendingRef.current = false;
        setQuantityMode(false);
        setCorrectionTask(null);
        setQuantityInput('');
        Keyboard.dismiss();
        displayResult({ ...editedTask, status: 'failed', lastError: message }, 'quantity');
      }
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        busyRef.current = false;
        setProcessing(false);
        focusScanner(80);
      }
    }
  }, [correctionTask, displayResult, focusScanner, quantityInput, updateTask]);

  const closeTasks = useCallback(() => {
    if (busyRef.current) return;
    setShowTasks(false);
    setTaskViewportHeight(0);
    modalOpenRef.current = false;
    focusScanner(80);
  }, [focusScanner]);

  const openInternalForm = () => {
    if (!activeRef.current || busyRef.current || modalOpenRef.current || quantityModeRef.current || pendingScansRef.current.length > 0) return;
    modalOpenRef.current = true;
    clearScannerInput();
    setShowInternalForm(true);
  };

  const closeInternalForm = () => {
    setShowInternalForm(false);
    modalOpenRef.current = false;
    focusScanner(80);
  };

  const printInternalLabels = async (stock: InternalLabelStock, quantities: number[], allowExistingStock: boolean) => {
    if (!activeRef.current || busyRef.current) return;
    const session = sessionRef.current;
    const isCurrent = () => activeRef.current && sessionRef.current === session;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setProcessing(true);
    try {
      const prepared = await createInternalLabelTasks(stock, quantities, { allowExistingStock });
      if (!isCurrent()) return;
      for (const task of prepared) updateTask(task);
      Keyboard.dismiss();
      setFeedback('正在提交内部标签打印任务');
      setFeedbackIsError(false);

      let submittedCount = 0;
      let submittedCopies = 0;
      let needsVerification = false;
      for (const task of prepared) {
        updateTask({ ...task, status: 'submitting' });
        let result: LabelReprintTask;
        try {
          result = await submitLabelReprint(task, { signal: controller.signal, shouldContinue: isCurrent });
        } catch (error) {
          const message = error instanceof Error ? error.message : '打印任务提交失败';
          result = { ...task, status: 'failed', lastError: message };
        }
        if (!isCurrent()) return;
        updateTask(result);
        if (result.status === 'submitted') { submittedCount += 1; submittedCopies += getLabelPrintCopies(result); }
        else if (printOutcome(result) === 'pending') needsVerification = true;
      }
      const pendingCount = prepared.length - submittedCount;
      if (prepared.length) {
        void feedbackPrintResult(!pendingCount ? 'submitted' : submittedCount ? 'partial'
          : needsVerification ? 'pending' : 'failed');
      }
      const receipt = pendingCount ? `已提交 ${submittedCount} 包，${pendingCount} 包待处理`
        : `已提交 ${submittedCount} 包、${submittedCopies} 张标签，请核对是否实际出纸`;
      setFeedback(receipt);
      setFeedbackIsError(pendingCount > 0);
      if (pendingCount > 0) {
        setShowInternalForm(false);
        setShowTasks(true);
        return;
      }
      return receipt;
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        busyRef.current = false;
        setProcessing(false);
      }
    }
  };

  const retryTask = useCallback(async (task: LabelReprintTask) => {
    if (!activeRef.current || busyRef.current) return;
    const session = sessionRef.current;
    const isCurrent = () => activeRef.current && sessionRef.current === session;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setProcessing(true);
    setNotice(null);
    updateTask({ ...task, status: 'submitting' });
    try {
      const result = await submitLabelReprint(task, { retryConfirmed: true, signal: controller.signal, shouldContinue: isCurrent });
      if (isCurrent()) displayResult(result, 'retry');
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof Error ? error.message : '提交失败，请稍后重试';
      void feedbackPrintResult(task.resultUnknown ? 'pending' : 'failed');
      updateTask({ ...task, status: 'failed', lastError: message });
      setFeedback(message);
      setFeedbackIsError(true);
    } finally {
      if (isCurrent()) {
        abortRef.current = null;
        busyRef.current = false;
        setProcessing(false);
        focusScanner(80);
      }
    }
  }, [displayResult, focusScanner, updateTask]);

  const confirmInternalLabelChange = async ({ task, action }: InternalLabelChange) => {
    if (!activeRef.current || busyRef.current || !needsInternalLabelReplacement(task) ||
      task.status === 'submitting' || (action === 'activate' && task.status !== 'submitted')) return;
    const session = sessionRef.current;
    const isCurrent = () => activeRef.current && sessionRef.current === session;
    busyRef.current = true;
    setProcessing(true);
    setNotice(null);
    try {
      if (action === 'activate') await activateInternalLabelCorrection(task);
      else await cancelInternalLabelCorrection(task);
      if (!isCurrent()) return;
      updateTask(action === 'activate' ? { ...task, internalActivated: true } : { ...task, internalCanceled: true });
      setFeedback(action === 'activate' ? '已启用新标签，旧版标签已作废' : '已取消此次换贴，原标签仍可使用');
      setFeedbackIsError(false);
    } catch (error) {
      if (!isCurrent()) return;
      setNotice({ title: '无法更新换贴任务', message: error instanceof Error ? error.message : '更新换贴任务失败，请稍后重试' });
    } finally {
      if (isCurrent()) {
        busyRef.current = false;
        setProcessing(false);
      }
    }
  };

  const closeNotice = useCallback(() => {
    setNotice(null);
    modalOpenRef.current = showTasks;
    focusScanner(80);
  }, [focusScanner, showTasks]);

  const noticeButtons: AlertButtonType[] = notice?.resume ? [
    { text: '返回', onPress: closeNotice },
    { text: '确认', onPress: () => { if (notice.resume) void printEdited(notice.resume); } },
  ] : notice?.retryTask ? [
    { text: '稍后', onPress: closeNotice },
    { text: '核对并提交', onPress: () => { if (notice.retryTask) void retryTask(notice.retryTask); } },
  ] : notice?.internalChange ? [
    { text: '稍后', onPress: closeNotice },
    { text: notice.internalChange.action === 'activate' ? '已换贴，启用新版' : '确认取消换贴',
      onPress: () => { if (notice.internalChange) void confirmInternalLabelChange(notice.internalChange); } },
  ] : [{ text: '知道了', onPress: closeNotice }];

  const latestTask = useMemo(() => tasks.reduce<LabelReprintTask | undefined>((latest, task) =>
    !latest || Date.parse(task.createdAt) > Date.parse(latest.createdAt) ? task : latest, undefined), [tasks]);
  const newestJob = jobs[0];
  const latest = newestJob && (!latestTask || Date.parse(newestJob.created) > Date.parse(latestTask.createdAt))
    ? newestJob : latestTask;
  const taskStatusColor = (task: LabelReprintTask) => {
    if (task.internalCanceled) return theme.textMuted;
    if (task.status === 'submitted') return theme.success;
    if (task.status === 'failed') return theme.error;
    return theme.textSecondary;
  };
  const renderTaskReceipt = (task: LabelReprintTask, showActions = false) => {
    const inventoryCode = task.record.inventory_code?.trim() || task.inventoryCode || (task.internalPackageId ? task.model : '');
    const specification = task.record.specification?.trim() || (task.internalPackageId ? '' : task.model);
    const canRetry = canRetryLabelTask(task);
    const canCancelReplacement = task.status !== 'submitting' && needsInternalLabelReplacement(task);
    const canActivateReplacement = task.status === 'submitted' && canCancelReplacement;
    const showError = Boolean(task.lastError) && !canRetry;
    const actionProps = { compact: true, disabled: processing, containerStyle: styles.taskActionSlot, style: styles.taskActionButton };

    return (
      <View key={task.id} testID={showActions ? undefined : 'label-reprint-latest-task'} style={[styles.card, styles.taskCard]}>
        <View style={styles.taskRow}>
          <Text style={[styles.model, styles.taskText]} numberOfLines={1}
            accessibilityLabel={`存货编码：${inventoryCode || '未记录'}`}>{inventoryCode || '—'}</Text>
          <Text style={styles.quantity} accessibilityLabel={`数量：${task.quantity}`}>{`${task.quantity} PCS`}</Text>
        </View>
        <View style={styles.taskRow}>
          <Text style={[styles.detail, styles.taskText]} numberOfLines={2}
            accessibilityLabel={`规格型号：${specification || '未记录'}`}>{specification || '—'}</Text>
          <Text style={[styles.status, styles.taskStatus, { color: taskStatusColor(task) }]}>{getTaskStatusLabel(task)}</Text>
        </View>
        {showActions && (canRetry || canCancelReplacement || showError) ? <View style={styles.taskActions}>
          {canRetry ? <UiToolbarButton {...actionProps} label={task.status === 'pending' ? '核对后提交' : '核对后重试'}
            onPress={() => setNotice({ title: '重试标签任务', retryTask: task,
              message: [describeTaskLabel(task), task.lastError,
                `请先核对${getLabelPrintCopies(task) === 1 ? '一' : '两'}张标签是否已出纸。确认仍需补打后，将重新提交原任务。`,
              ].filter(Boolean).join('\n') })} /> : null}
          {canActivateReplacement ? <UiToolbarButton {...actionProps} label="确认换贴"
            onPress={() => setNotice({ title: '确认内部标签已换贴',
              message: `${describeTaskLabel(task)}\n核对两张新标签已打印，实物上的旧标签已换下。确认后新标签生效，旧版二维码作废。`,
              internalChange: { task, action: 'activate' } })} /> : null}
          {canCancelReplacement ? <UiToolbarButton {...actionProps} label="取消换贴"
            onPress={() => setNotice({ title: '取消内部标签换贴',
              message: `${describeTaskLabel(task)}\n原标签继续有效。请废弃此任务已打印的新标签。`,
              internalChange: { task, action: 'cancel' } })} /> : null}
          {showError ? <UiToolbarButton {...actionProps} label="查看原因"
            onPress={() => setNotice({ title: getTaskStatusLabel(task), message: `${describeTaskLabel(task)}\n${task.lastError}` })} /> : null}
        </View> : null}
      </View>
    );
  };

  const renderRelabelReceipt = (job: RelabelJob, showActions = false) => {
    const sending = printingJobId === job.id && job.state === 'sending';
    const uncertain = job.state === 'unknown' || (job.state === 'sending' && !sending);
    const nextPart = `第 ${job.next + 1} 份`;
    const status = job.state === 'done' ? `已处理 ${job.total} 份`
      : `已处理 ${job.next}/${job.total} 份 · ${nextPart}${sending ? '正在提交' : uncertain ? '待核对出纸' : '待提交'}`;
    const id = [job.trace && `追溯码 ${job.trace}`, job.box && `箱号 ${job.box}`].filter(Boolean).join('　');
    const confirm = (action: ResumeAction) => setNotice({ title: `核对${nextPart}`,
      message: `${job.model}\n${id}\n${action === 'printed' ? '确认这份已经完整出纸，将从下一份继续。' : '确认这份仍需打印，将沿用原编号提交。'}`,
      resume: { job, action } });
    return <View key={job.id} testID={showActions ? undefined : 'label-reprint-latest-task'} style={[styles.card, styles.taskCard]}>
      <Text style={styles.model} numberOfLines={2}>{showActions ? `改标 · ${job.model}` : job.model}</Text>
      <Text style={styles.detail}>{status}</Text>
      {showActions && job.state !== 'done' && <>{id ? <Text selectable style={styles.detail}>{id}</Text> : null}
        {job.message ? <Text style={styles.correctionError}>{job.message}</Text> : null}
        <View style={styles.taskActions}>{uncertain ? <>
          <UiToolbarButton compact label="已出纸，继续" disabled={processing} onPress={() => confirm('printed')} />
          <UiToolbarButton compact label="核对后重试" disabled={processing} onPress={() => confirm('retry')} />
        </> : <UiToolbarButton compact label="继续打印" disabled={processing} onPress={() => { void printEdited({ job, action: 'continue' }); }} />}</View>
      </>}
    </View>;
  };

  const reprintScannerEnabled = !showTasks && !showInternalForm && !notice && !correctionTask && !draft;

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']} disableAutoScroll>
      <View style={styles.container}>
        <View style={styles.header}>
          <UiTabHeader title="标签打印" />
          <View style={styles.headerActions}>
            <UiToolbarButton label="新建标签" accessibilityLabel="新建内部标签" icon="plus" primary={!relabelMode && !quantityMode}
              compact disabled={quantityMode || relabelMode || processing} containerStyle={styles.headerActionSlot}
              style={[styles.boundedAction, styles.headerButton]} onPress={openInternalForm} />
            <UiToolbarButton label="改标打印" accessibilityLabel={relabelMode ? '退出改标打印' : '改标打印'} icon="edit" primary={relabelMode}
              compact disabled={quantityMode || processing} containerStyle={styles.headerActionSlot}
              style={[styles.boundedAction, styles.headerButton]} onPress={toggleRelabel} />
            <UiToolbarButton label={quantityMode ? '取消修改' : '修改数量'} primary={quantityMode}
              icon={quantityMode ? 'x' : 'edit-3'}
              compact disabled={relabelMode || processing} containerStyle={styles.headerActionSlot} style={[styles.boundedAction, styles.headerButton]}
              onPress={toggleQuantityMode} />
            <UiToolbarButton label="…" accessibilityLabel="打印任务"
              compact disabled={quantityMode || processing}
              containerStyle={styles.moreSlot} style={[styles.boundedAction, styles.headerButton]} onPress={() => {
                clearScannerInput();
                void refreshJobs();
                modalOpenRef.current = true;
                setShowTasks(true);
              }} />
          </View>
        </View>
        <View style={styles.scanArea}>
          <WarehouseScanInput inputRef={scannerRef} value={inputValue} onChangeText={handleInputChange}
            placeholder={relabelMode ? '扫描需要改标的供应商原标签' : quantityMode ? '扫描需要修改数量的标签' : '扫描需要补打的标签'} active processing={processing}
            acceptInputWhileProcessing={!quantityMode && !relabelMode} editable={reprintScannerEnabled}
            autoFocus={reprintScannerEnabled} actionDisabled={!reprintScannerEnabled}
            actionLabel={quantityMode || relabelMode ? '扫描标签' : '补打标签'} actionIcon="maximize"
            onActionPress={() => submitScannerInput()} onSubmitEditing={handleSubmitEditing} />
          <Text style={[styles.hint, (quantityMode || relabelMode) && styles.modeHint]}>{relabelMode ? '改标模式 · 扫码后编辑，确认后打印' : quantityMode
            ? '扫码后输入正确数量。普通标签仅本次补打有效，内部标签换贴后确认启用。'
            : '扫码后自动补打两张相同标签'}</Text>
          <Text accessibilityLiveRegion="polite" style={[styles.feedback, { color: feedbackIsError ? theme.error : theme.success }]}>{feedback}</Text>
        </View>
        <ScrollView style={styles.scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          {historyStatus === 'failed' && <Text style={styles.correctionError} accessibilityLiveRegion="polite">
            内部标签任务未能加载，可在「打印任务」中重试。
          </Text>}
          {unreadableTaskIds.length > 0 && <Text style={styles.correctionError} accessibilityLiveRegion="polite">
            {unreadableTaskIds.length} 条内部标签任务记录异常，请在「打印任务」中核对编号。
          </Text>}
          {jobsError ? <Text style={styles.correctionError} accessibilityLiveRegion="polite">改标任务未能加载，可在「打印任务」中重试。</Text> : null}
          {latest ? <>
            <Text style={styles.sectionTitle}>最近标签任务 · {'created' in latest ? '改标打印' : latest.internalAction === 'create' ? '新建标签' : '标签补打'}</Text>
            {'created' in latest ? renderRelabelReceipt(latest) : renderTaskReceipt(latest)}
          </> : (
            <View style={styles.empty}>
              <AppIcon name="maximize" size={30} color={theme.textMuted} />
              <Text style={styles.emptyTitle}>等待扫码</Text>
              <Text style={styles.emptyDescription}>扫描原标签二维码，即可补打</Text>
            </View>
          )}
        </ScrollView>
      </View>
      <Modal transparent statusBarTranslucent navigationBarTranslucent visible={Boolean(draft)}
        animationType="fade" onRequestClose={closeRelabelEditor}>
        {draft ? <RelabelEditor key={draft.source.id} draft={draft} busy={processing} error={relabelError}
          onClose={closeRelabelEditor} onDraftChange={() => setRelabelError('')}
          onPrint={(values, serial, count) => { void printEdited({ values, serial, count }); }} /> : null}
      </Modal>
      {showInternalForm ? <InternalLabelForm styles={styles} overlayPadding={taskOverlayPadding} modalHeight={modalHeightLimit}
        accountKey={internalLabelAccount} onAccountChange={setInternalLabelAccount}
        onClose={closeInternalForm} onPrint={printInternalLabels} /> : null}
      {<Modal transparent visible={Boolean(correctionTask)} animationType="fade"
        initialFocusRef={quantityInputRef} onRequestClose={closeQuantityCorrection}>{correctionTask ? <>
          <AppModalViewport style={[styles.modalOverlay, taskOverlayPadding]}>
              <AppModalCard title="修改标签数量" subtitle="确认后打印两张相同标签"
                size="auto" style={{ maxHeight: modalHeightLimit }}
                onClose={processing ? undefined : closeQuantityCorrection}
                footer={<View style={styles.correctionActions}>
                  <UiToolbarButton label="取消" disabled={processing} onPress={closeQuantityCorrection}
                    containerStyle={styles.correctionAction} style={styles.boundedAction} />
                  <UiToolbarButton label="确认打印" icon="printer" primary loading={processing} disabled={processing}
                    onPress={() => { void confirmQuantityCorrection(); }}
                    containerStyle={styles.correctionAction} style={styles.boundedAction} />
                </View>}>
                <View style={styles.correctionContent} testID="label-quantity-form">
                  <Text style={styles.model}>{correctionTask.model}</Text>
                  <Text style={styles.detail}>原数量：{correctionTask.quantity}</Text>
                  <Text style={styles.detail}>{correctionTask.internalPackageId
                    ? `包号：${correctionTask.internalPackageId}` : `原追溯码：${correctionTask.traceNo || '无'}`}</Text>
                  <Text style={styles.sectionTitle}>正确数量</Text>
                  <IntegerInput ref={quantityInputRef} value={quantityInput}
                    onChangeText={(value) => { setQuantityInput(value); setQuantityError(''); }}
                    accessibilityLabel="正确数量" placeholder="请输入大于 0 的整数"
                    editable={!processing} returnKeyType="done" onSubmitEditing={() => Keyboard.dismiss()} />
                  {quantityError || quantityPreview?.error ? <Text accessibilityLiveRegion="polite"
                    style={styles.correctionError}>{quantityError || quantityPreview?.error}</Text> : null}
                  {quantityPreview?.quantity !== null && quantityPreview?.quantity !== undefined && !quantityPreview.error ? <>
                    {correctionTask.internalPackageId ? null :
                      <Text style={styles.trace}>新追溯码：{quantityPreview.quantity === correctionTask.quantity
                        ? correctionTask.traceNo || '无（保持为空）'
                        : correctionTask.traceNo ? '提交时分配' : '无（保持为空）'}</Text>}
                    {quantityPreview.quantity === correctionTask.quantity
                      ? <Text style={styles.detail}>{correctionTask.internalPackageId
                        ? '数量未变，将原样补打' : '数量未变，将原样补打，追溯码保持不变'}</Text>
                      : null}
                  </> : null}
                  <Text style={styles.modalHint}>可大于原数量；只修改标签，不改变库存和订单记录。</Text>
                  {correctionTask.internalPackageId ? <Text style={styles.modalHint}>数量有变更时包号保持不变，换贴后请在打印任务中确认启用新标签。</Text>
                    : correctionTask.traceNo ? <Text style={styles.modalHint}>数量改变时自动分配可用序号。同一原标签补打改量会沿用已分配的新码。</Text> : null}
                </View>
              </AppModalCard>
          </AppModalViewport>
        </> : null}</Modal>}
      {<Modal transparent visible={Boolean(showTasks && !notice)} animationType="fade" onRequestClose={closeTasks}>{showTasks && !notice ? <>
          <View testID="label-reprint-task-overlay" style={[styles.modalOverlay, taskOverlayPadding]}>
            <View style={styles.modalViewport} testID="label-reprint-task-viewport"
              onLayout={({ nativeEvent }) => {
                const height = nativeEvent.layout.height;
                if (height > 0) setTaskViewportHeight(height);
              }}>
              <AppModalCard title="补打标签任务" subtitle="任务回执由同步助手提供，请核对标签是否实际出纸"
                size="list" stableListHeight stretchBody scrollMode="body"
                style={{ maxHeight: taskModalHeight }} bodyStyle={styles.modalBody}
                onClose={processing ? undefined : closeTasks} footer={<UiToolbarButton label="稍后" disabled={processing} onPress={closeTasks} />}>
                <ScrollView style={styles.taskScroll} contentContainerStyle={styles.taskList}
                  testID="label-reprint-task-list" keyboardShouldPersistTaps="handled"
                  scrollEnabled showsVerticalScrollIndicator keyboardDismissMode="on-drag">
                  {historyStatus === 'loading' && <Text style={styles.modalHint}>正在读取内部标签任务…</Text>}
                  {historyStatus === 'failed' && <>
                    <Text accessibilityLiveRegion="polite" style={styles.correctionError}>内部标签任务未能加载，当前列表可能不完整。</Text>
                    <UiToolbarButton label="重新加载任务" compact onPress={() => { void loadTaskHistory(); }} />
                  </>}
                  {jobsError ? <UiToolbarButton label={jobsError} compact onPress={() => { void refreshJobs(); }} /> : null}
                  {jobs.map(job => renderRelabelReceipt(job, true))}
                  {historyStatus === 'ready' && <Text style={styles.modalHint}>{jobs.length ? '改标任务已按份保存' : unreadableTaskIds.length > 0 || tasks.some((task) => task.internalAction)
                    ? '内部标签建标和换贴任务可在重新打开页面后继续处理' : '仅显示本次页面内的任务，离开页面后清空'}</Text>}
                  {tasks.map(task => renderTaskReceipt(task, true))}
                  {unreadableTaskIds.map(id => <Text key={id} selectable style={styles.correctionError}>
                    { `任务记录异常，已保留待核对\n编号：${id}` }
                  </Text>)}
                  {historyStatus === 'ready' && !jobsError && !jobs.length && tasks.length === 0 && unreadableTaskIds.length === 0 ? <View style={styles.taskEmpty}><Text style={styles.emptyTitle}>暂无补打任务</Text></View> : null}
                </ScrollView>
              </AppModalCard>
            </View>
          </View>
        </> : null}</Modal>}
      <CustomAlert visible={Boolean(notice)} title={notice?.title || ''} message={notice?.message}
        icon="warning" buttons={noticeButtons} onClose={closeNotice} />
    </Screen>
  );
}
