import { API_HOST } from '@/config/apiHost';
import { redirectToLogin } from '@/lib/redirect';

const API_BASE_URL = API_HOST;

/**
 * Rich error thrown by the API client. Lets callers distinguish *why* a request
 * failed so they can show the right UX:
 *   - `isNetworkError` → the request never reached the server (offline, DNS,
 *     CORS, server down). Show a "can't reach the server" / retry affordance,
 *     not a validation-style message.
 *   - `status` (HTTP code) → the server responded with an error. `message` is
 *     the server's own error text where available, so the UI can surface
 *     actionable detail (e.g. "project slug already taken") instead of a
 *     generic "Failed to …".
 */
export class ApiError extends Error {
  readonly status: number | null;
  readonly data: unknown;
  readonly isNetworkError: boolean;

  constructor(
    message: string,
    opts: { status?: number | null; data?: unknown; isNetworkError?: boolean } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status ?? null;
    this.data = opts.data;
    this.isNetworkError = opts.isNetworkError ?? false;
  }

  get isAuthError(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

type ApiCallOptions = RequestInit & {
  /**
   * Suppress the automatic redirect-to-login on a 401. Used by the initial
   * auth probe (`/v1/user/me` on page load), where a 401 just means "not
   * logged in" and should be handled by the caller, not trigger a redirect.
   */
  suppressAuthRedirect?: boolean;
  /** Abort the request if the server hasn't responded within this many ms. */
  timeoutMs?: number;
  /** How to read a successful response. Defaults to JSON. */
  responseType?: 'json' | 'arrayBuffer';
};

const DEFAULT_TIMEOUT_MS = 60_000;

async function call<T>(path: string, options?: ApiCallOptions): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  const {
    suppressAuthRedirect,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    responseType = 'json',
    signal: callerSignal,
    ...fetchOptions
  } = options ?? {};

  // Merge the caller's AbortSignal (cancellation on navigation/unmount) with a
  // per-request timeout into one controller, so a hung server can't leave a
  // spinner up forever and callers can still cancel their own requests.
  const controller = new AbortController();
  // Safari 14 / Chrome <98 ignore the abort reason and surface a timeout as a
  // plain AbortError, so classify by this flag rather than signal.reason.
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timed out', 'TimeoutError'));
  }, timeoutMs);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason);
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const finalOptions: RequestInit = {
    credentials: 'include',
    ...fetchOptions,
    signal: controller.signal,
    headers: {
      'Content-Type': 'application/json',
      ...fetchOptions.headers,
    },
  };

  const classifyFetchFailure = (error: unknown): never => {
    // fetch only rejects for network-level failures (offline, DNS, CORS,
    // aborted, timed out). Re-throw AbortError untouched so callers can
    // ignore caller-initiated cancellations; a timeout is a network-style
    // failure and gets the friendly retry message.
    if (timedOut) {
      console.error(`API call to ${path} timed out after ${timeoutMs}ms`);
      throw new ApiError(
        'The request timed out. Check your connection and try again.',
        { isNetworkError: true },
      );
    }
    // A caller-initiated abort can surface as a plain AbortError without a
    // recognizable name when the caller aborted with a custom reason - check
    // the caller's signal directly so cancellation is never misread as a
    // network failure.
    if (callerSignal?.aborted) {
      throw error;
    }
    if (error instanceof DOMException) {
      if (error.name === 'AbortError') {
        throw error;
      }
      if (error.name === 'TimeoutError') {
        console.error(`API call to ${path} timed out after ${timeoutMs}ms`);
        throw new ApiError(
          'The request timed out. Check your connection and try again.',
          { isNetworkError: true },
        );
      }
    }
    console.error(`API call to ${path} failed (network):`, error);
    throw new ApiError(
      'Unable to reach the server. Check your connection and try again.',
      { isNetworkError: true },
    );
  };

  try {
    let response: Response;
    try {
      response = await fetch(url, finalOptions);
    } catch (error) {
      return classifyFetchFailure(error);
    }

    // The timeout and the caller's abort listener stay armed while the body
    // is read: a response that sends headers and then stalls (or a navigation
    // that cancels mid-body) must still abort instead of letting a previous
    // device's payload land in the new view.
    try {
      if (!response.ok) {
        // Session expired - redirect to login instead of showing a generic
        // error. Skipped for the initial auth probe (suppressAuthRedirect),
        // where a 401 is expected when the user is simply not logged in.
        if (response.status === 401 && !suppressAuthRedirect) {
          redirectToLogin();
          // Return a never-resolving promise so callers don't continue.
          return new Promise<never>(() => {});
        }

        let errorData: unknown;
        try {
          errorData = await response.json();
        } catch {
          // Not a JSON response
        }

        throw new ApiError(extractErrorMessage(errorData, response.statusText), {
          status: response.status,
          data: errorData,
        });
      }

      if (response.status === 204) {
        return null as T;
      }

      const data: unknown =
        responseType === 'arrayBuffer' ? await response.arrayBuffer() : await response.json();
      return data as T;
    } catch (error) {
      // An abort/timeout while reading the body is a cancellation or a stalled
      // server, never an HTTP error from the server.
      if (timedOut) classifyFetchFailure(error);
      throw error;
    }
  } finally {
    clearTimeout(timeoutId);
    timedOut = false;
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
}

/** Pull the most specific human-readable message out of an API error body. */
function extractErrorMessage(errorData: unknown, fallback: string): string {
  const body = errorData as
    | { errors?: unknown; message?: unknown; error?: unknown }
    | undefined;
  if (body && Array.isArray(body.errors) && body.errors.length > 0) {
    return body.errors
      .map((e: { message?: string } | string) =>
        typeof e === 'string' ? e : (e.message ?? 'Unknown error'),
      )
      .join('; ');
  }
  if (body && typeof body.message === 'string') return body.message;
  if (body && typeof body.error === 'string') return body.error;
  return fallback || 'API request failed';
}

export const api = {
  call,
};
