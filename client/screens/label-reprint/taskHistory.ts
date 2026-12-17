import { getLabelPrintState } from '@/components/PrintTaskFeedback';
import type { LabelReprintTask } from '@/utils/labelReprint';
import { parsePrintTaskTime } from '@/utils/printTaskTime';
import type { RelabelJob } from '@/utils/relabelJobs';

const RECENT_TASK_LIMIT = 3;

// Only these display fields survive a tab switch for a non-persistent task.
function summarizeTask(task: LabelReprintTask) {
  return {
    id: task.id,
    createdAt: task.createdAt,
    title: task.internalAction === 'create' ? '新建内部标签'
      : task.internalAction === 'correction' || task.quantityCorrection ? '修改数量' : '标签补打',
    inventoryCode: task.record.inventory_code?.trim() || task.inventoryCode || (task.internalPackageId ? task.model : ''),
    specification: task.record.specification?.trim() || (task.internalPackageId ? '' : task.model),
    quantity: task.quantity,
    state: getLabelPrintState(task),
  };
}

export type TaskSummary = ReturnType<typeof summarizeTask>;
export type LabelReceipt = TaskSummary & { task?: LabelReprintTask };
export type HistoryEntry = LabelReceipt | RelabelJob;

export const needsInternalLabelReplacement = (task: LabelReprintTask) =>
  task.internalAction === 'correction' && !task.internalActivated && !task.internalCanceled;

// A missing receipt is not evidence that a second print is safe.
export const printOutcome = (task: LabelReprintTask) => {
  if (task.status === 'submitted') return needsInternalLabelReplacement(task) ? 'replacement' : 'submitted';
  return task.status === 'failed' && !task.resultUnknown ? 'failed' : 'pending';
};

// Keep the original order for ties (in particular, packages created in one millisecond).
// A retry changes the receipt, never the creation time or the job's place in the list.
function newestFirst<T extends HistoryEntry>(entries: T[]): T[] {
  return entries.map(entry => ({
    entry,
    time: parsePrintTaskTime('created' in entry ? entry.created : entry.createdAt)?.getTime() ?? -Infinity,
  })).sort((a, b) => a.time === b.time ? 0 : b.time - a.time).map(({ entry }) => entry);
}

export function rememberReceipt(previous: TaskSummary[], task: LabelReprintTask) {
  const summary = summarizeTask(task);
  if (previous.some(item => item.id === task.id)) {
    return previous.map(item => item.id === task.id ? summary : item);
  }
  return newestFirst([summary, ...previous]).slice(0, RECENT_TASK_LIMIT);
}

export function buildTaskHistory(tasks: LabelReprintTask[], jobs: RelabelJob[], previous: TaskSummary[]) {
  const activeIds = new Set(tasks.map(task => task.id));
  const all = newestFirst<HistoryEntry>([
    ...tasks.map(task => ({ ...summarizeTask(task), task })),
    ...jobs,
    ...previous.filter(item => !activeIds.has(item.id)),
  ]);
  const recent = all.slice(0, RECENT_TASK_LIMIT);
  const olderReplacements = all.slice(RECENT_TASK_LIMIT).filter((entry): entry is LabelReceipt =>
    'task' in entry && !!entry.task && needsInternalLabelReplacement(entry.task));
  return { all, recent, olderReplacements };
}
