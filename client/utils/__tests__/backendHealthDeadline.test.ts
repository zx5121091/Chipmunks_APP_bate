import { backendJsonRequest } from '../backendApi';
import { lockForOtaApply } from '../otaSafety';

const originalFetch = global.fetch;
const never = <T>(): Promise<T> => new Promise(() => undefined);

afterEach(() => {
  global.fetch = originalFetch;
  jest.useRealTimers();
});

it.each(['headers', 'body'])('ends a business request if Android never delivers the response %s', async stage => {
  jest.useFakeTimers();
  const read = jest.fn(() => never<string>());
  const fetchMock = jest.fn(() => stage === 'headers' ? never<Response>() : Promise.resolve({ text: read } as unknown as Response));
  global.fetch = fetchMock;

  const check = backendJsonRequest('/api/erp/stock', {
    baseUrl: 'https://erp.invalid', timeoutMs: 8_000,
  });
  const result = expect(check).rejects.toThrow('请求超时（8秒）');
  expect(() => lockForOtaApply()).toThrow();
  await Promise.resolve();
  if (stage === 'body') expect(read).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(8_000);
  await result;
  lockForOtaApply()();
});

it('releases the interrupted foreground check immediately on caller cancellation', async () => {
  jest.useFakeTimers();
  const controller = new AbortController();
  global.fetch = jest.fn(() => never<Response>());
  const old = backendJsonRequest('/api/erp/health', {
    baseUrl: 'https://erp.invalid', timeoutMs: 8_000, signal: controller.signal,
  });
  const result = expect(old).rejects.toThrow('请求已取消');
  controller.abort();
  await result;
  lockForOtaApply()();
  expect(jest.getTimerCount()).toBe(0);
});

it('preserves Retry-After seconds from temporary backend responses', async () => {
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 503,
    headers: { get: (name: string) => name.toLowerCase() === 'retry-after' ? '4' : null },
    text: async () => JSON.stringify({ message: '稍后重试' }),
  } as unknown as Response));

  await expect(backendJsonRequest('/api/erp/health', {
    baseUrl: 'https://erp.invalid', timeoutMs: 8_000,
  })).rejects.toMatchObject({ status: 503, retryAfterMs: 4_000 });
});

it('converts an HTTP-date Retry-After header into a bounded wait duration', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-12-09T00:00:00.000Z'));
  global.fetch = jest.fn(async () => ({
    ok: false,
    status: 503,
    headers: { get: (name: string) => name.toLowerCase() === 'retry-after' ? 'Wed, 09 Dec 2026 00:00:05 GMT' : null },
    text: async () => JSON.stringify({ message: '稍后重试' }),
  } as unknown as Response));

  await expect(backendJsonRequest('/api/erp/health', {
    baseUrl: 'https://erp.invalid', timeoutMs: 8_000,
  })).rejects.toMatchObject({ status: 503, retryAfterMs: 5_000 });
});
