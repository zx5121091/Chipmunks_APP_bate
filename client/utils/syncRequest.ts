/** Bound both the connection and receipt read, even when Android ignores abort. */
export async function fetchSyncResponse<T>(
  url: string, init: RequestInit, timeoutMs: number, read: (response: Response) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const interrupted = new Error('同步请求已取消或超时');
  interrupted.name = 'AbortError';
  if (init.signal?.aborted) throw interrupted;

  let abort!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    abort = () => {
      reject(interrupted);
      controller.abort();
    };
  });
  const timer = setTimeout(abort, timeoutMs);
  init.signal?.addEventListener('abort', abort, { once: true });
  try {
    const request = fetch(url, { ...init, signal: controller.signal }).then(response => {
      if (controller.signal.aborted) throw interrupted;
      return read(response);
    });
    return await Promise.race([deadline, request]);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', abort);
  }
}
