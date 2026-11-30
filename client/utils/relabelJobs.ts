import AsyncStorage from '@react-native-async-storage/async-storage';
import { generateId } from '@/utils/database';
import { preflightRelabel, submitLabelReprint, type LabelReprintRecord, type LabelReprintSubmitOptions } from '@/utils/labelReprint';

const prefix = 'relabel_job_v1:';
const dataKey = (id: string) => 'relabel_records_v1:' + id;
const running = new Set<string>();
export type RelabelJob = {
  id: string; model: string; total: number; next: number; state: 'ready' | 'sending' | 'unknown' | 'done';
  trace: string; box: string; message: string; created: string;
};
export type ResumeAction = 'continue' | 'retry' | 'printed';
const save = (job: RelabelJob) => AsyncStorage.setItem(prefix + job.id, JSON.stringify(job));
const readJob = (key: string, raw: string | null): RelabelJob => {
  const job: RelabelJob | null = raw && JSON.parse(raw);
  if (!job || prefix + job.id !== key || !Number.isInteger(job.total) || job.total < 1 || job.total > 99 ||
      !Number.isInteger(job.next) || job.next < 0 || job.next > job.total ||
      !['ready', 'sending', 'unknown', 'done'].includes(job.state) || (job.next === job.total) !== (job.state === 'done')) {
    throw new Error('改标任务记录异常，请核对已出纸标签');
  }
  return job;
};
export async function loadRelabelJobs() {
  const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
  const rows = keys.length ? await AsyncStorage.multiGet(keys) : [];
  return rows.map(([key, value]) => readJob(key, value)).sort((a, b) => b.created.localeCompare(a.created));
}

/** Save the immutable payload once. Only the small cursor is rewritten between print jobs. */
export async function stageRelabelJob(records: LabelReprintRecord[]) {
  if (!records.length || records.length > 99) throw new Error('改标份数须为 1 至 99');
  const id = 'relabel-' + generateId();
  const job: RelabelJob = { id, model: records[0].model, total: records.length, next: 0, state: 'ready',
    trace: records[0].trace_no, box: records[0].source_no, message: '', created: new Date().toISOString() };
  await AsyncStorage.multiSet([[dataKey(id), JSON.stringify(records)], [prefix + id, JSON.stringify(job)]]);
  return job;
}

export async function runRelabelJob(snapshot: RelabelJob, action: ResumeAction,
  { onProgress, ...options }: LabelReprintSubmitOptions & { onProgress?: (job: RelabelJob) => void },
  validated?: Awaited<ReturnType<typeof preflightRelabel>>) {
  if (running.has(snapshot.id)) throw new Error('此批改标任务正在提交');
  running.add(snapshot.id);
  try {
    let job = readJob(prefix + snapshot.id, await AsyncStorage.getItem(prefix + snapshot.id));
    const persistProgress = async () => {
      await save(job);
      onProgress?.(job);
    };
    if (job.state === 'done') return job;
    if (snapshot.next !== job.next || snapshot.state !== job.state) throw new Error('任务进度已更新，请重新查看');
    const uncertain = job.state === 'sending' || job.state === 'unknown';
    if (uncertain === (action === 'continue')) throw new Error('请先核对当前份是否已经出纸');
    const records: LabelReprintRecord[] = JSON.parse(await AsyncStorage.getItem(dataKey(job.id)) || 'null');
    if (!Array.isArray(records) || records.length !== job.total) throw new Error('改标数据不完整，请核对已出纸标签');
    const moveNext = async () => {
      const next = job.next + 1;
      job = { ...job, next, state: next === records.length ? 'done' : 'ready', message: '',
        trace: records[next]?.trace_no || '', box: records[next]?.source_no || '' };
      await persistProgress();
      if (job.state === 'done') await AsyncStorage.removeItem(dataKey(job.id));
    };
    if (action === 'printed') await moveNext();
    if (job.next === job.total) return job;
    const target = validated ?? await preflightRelabel(records.slice(job.next), options, job.next);
    while (job.next < job.total && !options.signal?.aborted && options.shouldContinue?.() !== false) {
      const i = job.next;
      const r = records[i];
      job = { ...job, state: 'sending', message: '' };
      // Process death after this write requires verifying this physical pack before retry.
      await persistProgress();
      const result = await submitLabelReprint({
        id: job.id + '-' + (i + 1), model: r.model, version: r.version, batch: r.batch, quantity: r.quantity,
        traceNo: r.trace_no, boxNo: r.source_no, supplier: r.supplier, sourceQr: r.source_qr, record: r,
        createdAt: job.created, updatedAt: job.created, status: 'pending', attemptCount: 0, lastError: '', lastMessage: '',
      }, { ...options, ...target, retryConfirmed: action === 'retry' && i === snapshot.next });
      if (result.status !== 'submitted') {
        job = { ...job, state: result.resultUnknown || (uncertain && i === snapshot.next) ? 'unknown' : 'ready', message: result.lastError };
        await persistProgress();
        break;
      }
      await moveNext();
    }
    return job;
  } finally { running.delete(snapshot.id); }
}
