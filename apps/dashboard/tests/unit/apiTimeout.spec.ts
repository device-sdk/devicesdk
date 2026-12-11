import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';

function hangingResponse(signalRef: { signal: AbortSignal | undefined }) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () =>
      new Promise((_resolve, reject) => {
        const signal = signalRef.signal;
        const abort = () => reject(new DOMException('Aborted', 'AbortError'));
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener('abort', abort, { once: true });
      }),
  } as unknown as Response;
}

describe('api.call request timeout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the timeout armed while the body is read, not just for headers', async () => {
    vi.useFakeTimers();
    const signalRef: { signal: AbortSignal | undefined } = { signal: undefined };
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        signalRef.signal = init?.signal ?? undefined;
        // Headers arrive immediately; the body then stalls forever.
        return Promise.resolve(hangingResponse(signalRef));
      }),
    );
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const promise = api.call('/v1/user/me', { timeoutMs: 1000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1100);
    const error = (await promise) as ApiError;

    expect(error).toBeInstanceOf(ApiError);
    expect(error.isNetworkError).toBe(true);
    expect(error.message).toMatch(/timed out/);
    errorSpy.mockRestore();
  });

  it('rejects a caller abort mid-body instead of resolving with the payload', async () => {
    const signalRef: { signal: AbortSignal | undefined } = { signal: undefined };
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        signalRef.signal = init?.signal ?? undefined;
        return Promise.resolve(hangingResponse(signalRef));
      }),
    );
    const caller = new AbortController();

    const promise = api
      .call('/v1/projects/p/devices/d/metrics', { signal: caller.signal, timeoutMs: 60_000 })
      .then(
        () => 'resolved',
        (error: unknown) => error,
      );

    // Let the fetch resolve and the body read start, then cancel.
    await Promise.resolve();
    await Promise.resolve();
    caller.abort();

    const result = await promise;
    expect(result).not.toBe('resolved');
    expect((result as DOMException).name).toBe('AbortError');
  });
});
