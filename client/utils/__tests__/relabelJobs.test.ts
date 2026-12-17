import { preflightRelabel, submitLabelReprint, type LabelReprintRecord } from '../labelReprint';
import { changePortableEntries } from '../portableSettings';
import { loadRelabelJobs, runRelabelJob, stageRelabelJob } from '../relabelJobs';
import { beginRelabelRestoreBarrier } from '../relabelRestoreBarrier';

let mockValues = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../portableSettings', () => ({
  PORTABLE_RELABEL_PREFIXES: jest.requireActual('../portableSettings').PORTABLE_RELABEL_PREFIXES,
  getPortableSetting: async (key: string) => mockValues.get(key) ?? null,
  listPortableEntries: async (prefix: string) => [...mockValues].filter(([key]) => key.startsWith(prefix)),
  setPortableSetting: async (key: string, value: string) => { mockValues.set(key, value); },
  changePortableEntries: jest.fn(async (entries: [string, string | null][]) => {
    const next = new Map(mockValues);
    for (const [key, value] of entries) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    mockValues = next;
  }),
}));
jest.mock('../labelReprint', () => ({ preflightRelabel: jest.fn(), submitLabelReprint: jest.fn() }));
const records: LabelReprintRecord[] = ['T-3', 'T-4', 'T-5'].map(trace => ({
  model: 'M', batch: 'LOT', package: '', production_date: '', supplier: 'S', version: '', quantity: 20,
  trace_no: trace, source_no: '', source_qr: 'M/20/' + trace,
}));
beforeEach(() => {
  mockValues.clear();
  jest.clearAllMocks();
  jest.mocked(preflightRelabel).mockResolvedValue({ validatedSession: '1', syncConfig: { ip: 'localhost', port: '12' } });
  jest.mocked(submitLabelReprint).mockImplementation(async task => ({ ...task, status: 'submitted' }));
});
it.each(['retry', 'printed'] as const)('resumes uncertain copies with %s and never resubmits an earlier receipt', async action => {
  const job = await stageRelabelJob(records);
  jest.mocked(submitLabelReprint).mockImplementationOnce(async t => ({ ...t, status: 'submitted' }))
    .mockImplementationOnce(async t => ({ ...t, status: 'failed', resultUnknown: true, lastError: '断线' }));
  const progress = jest.fn();
  await runRelabelJob(job, 'continue', { onProgress: progress });
  expect(progress.mock.calls.map(([part]) => [part.next, part.state])).toEqual([
    [0, 'sending'], [1, 'ready'], [1, 'sending'], [1, 'unknown'],
  ]);
  // A reopened storage connection sees the same persisted cursor and payload from the backup.
  mockValues = new Map(mockValues);
  const [stored] = await loadRelabelJobs();
  expect(stored).toMatchObject({ next: 1, state: 'unknown', trace: 'T-4' });
  await expect(runRelabelJob(stored, 'continue', {})).rejects.toThrow('核对');
  const done = await runRelabelJob(stored, action, {});
  expect(done.state).toBe('done');
  expect(mockValues.has('relabel_records_v1:' + job.id)).toBe(false);
  const ids = jest.mocked(submitLabelReprint).mock.calls.map(([t]) => t.id);
  for (const [, options] of jest.mocked(submitLabelReprint).mock.calls) {
    expect(options?.notificationAction).toBe('relabel');
  }
  expect(ids).toEqual((action === 'retry' ? [1, 2, 2, 3] : [1, 2, 3]).map(i => job.id + '-' + i));
});

it('keeps each LX and APM print template, P/N and QR when resuming two interrupted batches in reverse order', async () => {
  const batch = (model: string, supplier: string, inventoryCode: string): LabelReprintRecord[] =>
    [1, 2, 3].map(i => ({
      model, supplier, inventory_code: inventoryCode, batch: 'LOT', package: 'QFN36', version: 'V1',
      production_date: '2527', quantity: 20, trace_no: `T-${i}`, source_no: `BOX-${i}`,
      source_qr: `${model}/LOT/QFN36/V1/20/2527/T-${i}/BOX-${i}`,
    }));
  const pending = new Map<string, LabelReprintRecord[]>();
  const submit = jest.mocked(submitLabelReprint);
  for (const parts of [
    batch('LX32F003F6P6', '珠海领芯科技有限公司', 'IC.00000742.00'),
    batch('APM32F402TBU7', '珠海极海半导体有限公司', 'IC.00000991.00'),
  ]) {
    const job = await stageRelabelJob(parts);
    pending.set(job.id, parts);
    submit.mockImplementationOnce(async t => ({ ...t, status: 'submitted' }))
      .mockImplementationOnce(async t => ({ ...t, status: 'failed', resultUnknown: true, lastError: '断线' }));
    await expect(runRelabelJob(job, 'continue', {})).resolves.toMatchObject({ next: 1, state: 'unknown' });
    expect(mockValues.get('relabel_records_v1:' + job.id)).toBe(JSON.stringify(parts));
  }

  const reopened = await loadRelabelJobs();
  for (const [id, parts] of [...pending].reverse()) {
    const stored = reopened.find(job => job.id === id)!;
    await expect(runRelabelJob(stored, 'retry', {})).resolves.toMatchObject({ state: 'done' });
    expect(preflightRelabel).toHaveBeenLastCalledWith(parts.slice(1), {}, 1);
    const sent = submit.mock.calls.map(([task]) => task).filter(task => task.id.startsWith(id + '-'));
    expect(sent).toMatchObject([0, 1, 1, 2].map(i => ({
      id: `${id}-${i + 1}`, model: parts[i].model, supplier: parts[i].supplier,
      sourceQr: parts[i].source_qr, record: parts[i],
    })));
  }
});

it('stages the immutable payload and its cursor in one storage change', async () => {
  const job = await stageRelabelJob(records);
  expect(changePortableEntries).toHaveBeenCalledTimes(1);
  expect(changePortableEntries).toHaveBeenCalledWith([
    ['relabel_records_v1:' + job.id, JSON.stringify(records)],
    ['relabel_job_v1:' + job.id, JSON.stringify(job)],
  ]);
});

it('keeps the last copy pending verification when final receipt and payload cleanup fail together', async () => {
  const job = await stageRelabelJob(records.slice(0, 1));
  jest.mocked(changePortableEntries).mockRejectedValueOnce(new Error('存储失败'));
  await expect(runRelabelJob(job, 'continue', {})).rejects.toThrow('存储失败');
  const [stored] = await loadRelabelJobs();
  expect(stored).toMatchObject({ next: 0, state: 'sending' });
  expect(mockValues.has('relabel_records_v1:' + job.id)).toBe(true);
  await expect(runRelabelJob(stored, 'continue', {})).rejects.toThrow('核对');
  expect(submitLabelReprint).toHaveBeenCalledTimes(1);
});
it('sends nothing when the last layout fails preflight', async () => {
  jest.mocked(preflightRelabel).mockRejectedValueOnce(Error('第 3 份超宽'));
  await expect(runRelabelJob(await stageRelabelJob(records), 'continue', {})).rejects.toThrow('第 3 份');
  expect(submitLabelReprint).not.toHaveBeenCalled();
  expect((await loadRelabelJobs())[0]).toMatchObject({ next: 0, state: 'ready' });
});

it('holds the restore barrier until the active print reply and cursor write complete', async () => {
  const job = await stageRelabelJob(records.slice(0, 1));
  let signalStarted!: () => void;
  let releaseReply!: () => void;
  const submitted = new Promise<void>(resolve => { signalStarted = resolve; });
  const reply = new Promise<void>(resolve => { releaseReply = resolve; });
  jest.mocked(submitLabelReprint).mockImplementationOnce(async task => {
    signalStarted();
    await reply;
    return { ...task, status: 'submitted' };
  });

  const printing = runRelabelJob(job, 'continue', {});
  try {
    await submitted;
    expect(beginRelabelRestoreBarrier).toThrow('改标任务仍在处理');
  } finally {
    releaseReply();
    await printing;
  }
  expect((await loadRelabelJobs())[0]).toMatchObject({ next: 1, state: 'done' });

  const finishRestore = beginRelabelRestoreBarrier();
  try {
    await expect(stageRelabelJob(records)).rejects.toThrow('数据库正在恢复');
    await expect(runRelabelJob(job, 'continue', {})).rejects.toThrow('数据库正在恢复');
    expect(submitLabelReprint).toHaveBeenCalledTimes(1);
  } finally { finishRestore(); }
  await expect(stageRelabelJob(records)).resolves.toMatchObject({ state: 'ready' });
});

it('blocks database restore until staging has committed both records and cursor', async () => {
  let completeWrite!: () => void;
  jest.mocked(changePortableEntries).mockImplementationOnce(() => new Promise<void>(resolve => {
    completeWrite = resolve;
  }));
  const staged = stageRelabelJob(records);
  try {
    expect(beginRelabelRestoreBarrier).toThrow('改标任务仍在处理');
  } finally {
    completeWrite();
    await staged;
  }
  beginRelabelRestoreBarrier()();
});
