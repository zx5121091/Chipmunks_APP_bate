import { Platform } from 'react-native';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { ErpAccountKey } from './erpAccounts';
import { buildInternalLabel, internalLabelPackageKey, isInternalInventoryCode, type InternalLabelPackage } from './internalLabelCode';
import type { LabelReprintTask } from './labelReprint';
import { isWorkDraftStorageKey, workDraftStorage } from './workDraftIsolation';

export const INTERNAL_LABEL_PAGE_SIZE = 10;

export interface InternalLabelRow {
  id: string;
  label_json: string;
  state: 'active' | 'split' | 'void';
  issued_revision: number;
  pending_job_id: string | null;
}

export interface ManagedInternalLabel {
  label: InternalLabelPackage;
  createdAt: string;
  printBlock: string;
  deleteBlock: string;
}

// Ordinary scan reprints live only in memory. They still protect the package
// while the printer request is outstanding, even after leaving the print tab.
const printing = new Map<string, string>();
export function trackInternalPrint(task: LabelReprintTask) {
  if (task.internalPackageId) printing.set(task.id, task.internalPackageId);
  return () => printing.delete(task.id);
}

const web = Platform.OS === 'web';
const placeholders = (ids: string[]) => ids.map(() => '?').join(', ');

export async function registryPage(
  db: SQLiteDatabase, account: ErpAccountKey, query: string, page: number, exactId?: string,
) {
  const term = query.trim().toUpperCase();
  const prefix = term.startsWith('#');
  const offset = (page - 1) * INTERNAL_LABEL_PAGE_SIZE;
  if (web) {
    const rows = await db.getAllAsync<InternalLabelRow>('SELECT * FROM internal_label_packages WHERE account_key = ?', [account]);
    const matches = rows.reverse().filter(row => {
      if (row.state !== 'active') return false;
      if (exactId) return row.id === exactId;
      if (prefix) return row.id.endsWith(term.slice(1));
      const label: InternalLabelPackage = JSON.parse(row.label_json);
      return [label.inventoryName, label.inventoryCode, label.specification, row.id].some(s => s.toUpperCase().includes(term));
    });
    return { total: matches.length, rows: matches.slice(offset, offset + INTERNAL_LABEL_PAGE_SIZE) };
  }
  // Search literal strings, including % and _ in model numbers. Only cross the
  // native bridge with the visible page, independent of print history limits.
  const condition = exactId ? ' AND id = ?' : !term ? '' : prefix ? ' AND substr(id, -length(?)) = ?'
    : ` AND (instr(id, ?) OR instr(upper(inventory_code), ?) OR instr(upper(json_extract(label_json, '$.inventoryName')), ?)
       OR instr(upper(json_extract(label_json, '$.specification')), ?))`;
  const args = exactId ? [exactId] : !term ? [] : prefix ? [term.slice(1), term.slice(1)] : [term, term, term, term];
  const where = " FROM internal_label_packages WHERE account_key = ? AND state = 'active'" + condition;
  const count = await db.getFirstAsync<{ total: number }>('SELECT COUNT(*) AS total' + where, [account, ...args]);
  const rows = await db.getAllAsync<InternalLabelRow>('SELECT *' + where + ' ORDER BY rowid DESC LIMIT ? OFFSET ?',
    [account, ...args, INTERNAL_LABEL_PAGE_SIZE, offset]);
  return { total: count?.total ?? 0, rows };
}

export async function registryJobs(
  db: SQLiteDatabase, ids: string[], decode: (id: string, json: string) => LabelReprintTask | null,
) {
  const jobs = new Map<string, LabelReprintTask[]>();
  if (!ids.length) return jobs;
  const rows = await db.getAllAsync<{ id: string; task_json: string }>(
    'SELECT id, task_json FROM internal_label_print_jobs' +
    (web ? '' : ` WHERE json_extract(task_json, '$.internalPackageId') IN (${placeholders(ids)})`),
    web ? [] : ids);
  for (const row of rows) {
    const task = decode(row.id, row.task_json);
    if (!task?.internalPackageId) throw new Error('内部标签任务记录异常，请核对原任务');
    const id = task.internalPackageId;
    if (!jobs.has(id)) jobs.set(id, []);
    jobs.get(id)!.push(task);
  }
  return jobs;
}

export async function registryReferences(db: SQLiteDatabase, ids: string[], columns: Record<string, string[]>) {
  const used = new Map<string, string>();
  if (!ids.length) return used;
  const keys = ids.map(internalLabelPackageKey);
  const selects = Object.entries(columns).flatMap(([table, names]) =>
    names.map(column => ({ table, column })));
  if (web) {
    for (const { table, column } of selects) {
      const rows = await db.getAllAsync<Record<string, string>>('SELECT * FROM ' + table);
      for (const row of rows) if (keys.includes(row[column])) used.set(row[column], '已有业务记录');
    }
  } else {
    const sql = selects.map(({ table, column }) =>
      `SELECT ${column} AS ref FROM ${table} WHERE ${column} IN (${placeholders(keys)})`).join(' UNION ');
    const refs = await db.getAllAsync<{ ref: string }>(sql, selects.flatMap(() => keys));
    for (const { ref } of refs) used.set(ref, '已有业务记录');
  }
  // The native draft lives in the same database. Read through this transaction
  // so queued storage calls cannot deadlock, or race the deletion check.
  const drafts = web
    ? await workDraftStorage.multiGet((await workDraftStorage.getAllKeys()).filter(isWorkDraftStorageKey))
    : (await db.getAllAsync<{ key: string; value: string }>(
      "SELECT key, value FROM system_config WHERE instr(value, 'HLS:') OR instr(value, 'HLS~#~')"))
      .filter(row => isWorkDraftStorageKey(row.key)).map(row => [row.key, row.value] as const);
  for (const [, value] of drafts) {
    if (!value) continue;
    ids.forEach((id, i) => {
      if (value.includes(keys[i]) || value.includes('~#~' + id + '~#~')) used.set(keys[i], '作业草稿使用中');
    });
  }
  return used;
}

export class InternalPrintMismatchError extends Error {}

/** 换贴只能改数量和版本。只有打印字段的大小写可以修正，二维码必须与登记逐字一致。 */
export function verifyInternalPrintTask(
  task: LabelReprintTask, label: InternalLabelPackage, row: InternalLabelRow,
): LabelReprintTask {
  const correction = task.internalAction === 'correction';
  const expected = correction ? { ...label, quantity: task.quantity, revision: row.issued_revision } : label;
  const wrongRevision = correction
    ? row.pending_job_id !== task.id || row.issued_revision <= label.revision
    : !!row.pending_job_id;
  if (row.state !== 'active' || row.id !== label.packageId || task.internalPackageId !== label.packageId || wrongRevision ||
      task.sourceQr !== buildInternalLabel(expected) || task.record.source_qr !== task.sourceQr ||
      task.quantity !== expected.quantity || task.record.quantity !== expected.quantity) {
    throw new InternalPrintMismatchError('内部标签的包号、版本、编码或数量与登记不一致，请核对当前标签');
  }
  const code = task.record.inventory_code;
  if (code === label.inventoryCode) return task;
  if (!code || !isInternalInventoryCode(code) || code.toUpperCase() !== label.inventoryCode.toUpperCase()) {
    throw new InternalPrintMismatchError('打印任务的存货编码与内部标签登记不一致，请核对原包装');
  }
  return { ...task, record: { ...task.record, inventory_code: label.inventoryCode } };
}

export const isRejectedInternalPrint = (task: LabelReprintTask) =>
  task.status === 'failed' && task.retryAllowed === false && task.errorCode === 'INVALID_LABEL_CONTENT' &&
  !task.internalCanceled && !task.internalActivated;

// The helper rejects malformed content before printing and normally disables retries.
// Reopen only a verifiable case-only mismatch. Reading history never writes or sends a job.
export function recoverRejectedInternalPrint(task: LabelReprintTask, label: InternalLabelPackage, row: InternalLabelRow) {
  if (!isRejectedInternalPrint(task)) return task;
  try {
    const checked = verifyInternalPrintTask(task, label, row);
    return checked === task ? task : { ...checked, retryAllowed: true };
  } catch {
    return task;
  }
}

export function managementState(label: InternalLabelPackage, row: InternalLabelRow, jobs: LabelReprintTask[], used?: string) {
  const live = jobs.filter(job => !job.internalCanceled && job.status !== 'submitted');
  const busy = row.pending_job_id ? '待换贴，请到标签打印页处理'
    : [...printing.values()].includes(label.packageId) ? '正在打印'
    : live.some(job => job.resultUnknown || job.status === 'submitting') ? '打印结果待核对，请查看打印任务'
    : live.some(job => job.status === 'pending') ? '待打印，请查看打印任务' : '';
  const printBlock = busy || (live.some(job => recoverRejectedInternalPrint(job, label, row).retryAllowed !== false)
    ? '打印失败，请在原任务重试' : '');
  const deleteBlock = busy || (label.parentPackageId ? '拆包生成，保留追溯' : used || '');
  return { printBlock, deleteBlock };
}
