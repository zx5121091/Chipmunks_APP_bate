import AsyncStorage from '@react-native-async-storage/async-storage';
import { preflightRelabel, submitLabelReprint, type LabelReprintRecord } from '../labelReprint';
import { loadRelabelJobs, runRelabelJob, stageRelabelJob } from '../relabelJobs';
jest.mock('@react-native-async-storage/async-storage', () => jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../labelReprint', () => ({ preflightRelabel: jest.fn(), submitLabelReprint: jest.fn() }));
const records: LabelReprintRecord[] = ['T-3', 'T-4', 'T-5'].map(trace => ({
  model: 'M', batch: 'LOT', package: '', production_date: '', supplier: 'S', version: '', quantity: 20,
  trace_no: trace, source_no: '', source_qr: 'M/20/' + trace,
}));
beforeEach(async () => {
  await AsyncStorage.clear();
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
  const [stored] = await loadRelabelJobs();
  expect(stored).toMatchObject({ next: 1, state: 'unknown', trace: 'T-4' });
  await expect(runRelabelJob(stored, 'continue', {})).rejects.toThrow('核对');
  const done = await runRelabelJob(stored, action, {});
  expect(done.state).toBe('done');
  const ids = jest.mocked(submitLabelReprint).mock.calls.map(([t]) => t.id);
  expect(ids).toEqual((action === 'retry' ? [1, 2, 2, 3] : [1, 2, 3]).map(i => job.id + '-' + i));
});
it('sends nothing when the last layout fails preflight', async () => {
  jest.mocked(preflightRelabel).mockRejectedValueOnce(Error('第 3 份超宽'));
  await expect(runRelabelJob(await stageRelabelJob(records), 'continue', {})).rejects.toThrow('第 3 份');
  expect(submitLabelReprint).not.toHaveBeenCalled();
  expect((await loadRelabelJobs())[0]).toMatchObject({ next: 0, state: 'ready' });
});
