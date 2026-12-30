import { FetchHandledError, FetchTimeoutError } from './fetch.errors';

// Generous cap: well above any legitimate request (including AI generation and
// media saves) so it never aborts real work — it only unsticks a genuinely
// dead connection that would otherwise hang the spinner forever.
const DEFAULT_TIMEOUT_MS = 120000;

export interface Params {
  baseUrl: string;
  beforeRequest?: (url: string, options: RequestInit) => Promise<RequestInit>;
  afterRequest?: (
    url: string,
    options: RequestInit,
    response: Response
  ) => Promise<boolean>;
  /**
   * The request got no answer from the API: the network failed, it timed
   * out, or something in front of the API answered instead. Told once per
   * request, never awaited; the request still rejects or resolves as before.
   */
  onUnanswered?: (request: UnansweredRequest) => void;
  /** The API answered with an error status. Told before the caller sees it. */
  onRefused?: (request: { status: number; method: string }) => void;
}

export interface UnansweredRequest {
  url: string;
  method: string;
  /** 'timeout', 'offline', 'network', or 'http_<status>' from in front of the API. */
  reason: string;
}

// Statuses the load balancer, the proxy or the firewall give on their own.
// The API answers in JSON; an answer with one of these and no JSON is theirs.
const EDGE_STATUSES = [403, 502, 503, 504];
const answeredByEdge = (response: Response) =>
  EDGE_STATUSES.includes(response?.status) &&
  !(response.headers?.get?.('content-type') || '').includes('json');
export const customFetch = (
  params: Params,
  auth?: string,
  showorg?: string,
  secured: boolean = true
) => {
  return async function newFetch(url: string, options: RequestInit = {}) {
    const newRequestObject = await params?.beforeRequest?.(url, options);
    const authNonSecuredCookie =
      typeof document === 'undefined'
        ? null
        : document.cookie
            .split(';')
            .find((p) => p.includes('auth='))
            ?.split('=')[1];

    const authNonSecuredOrg =
      typeof document === 'undefined'
        ? null
        : document.cookie
            .split(';')
            .find((p) => p.includes('showorg='))
            ?.split('=')[1];

    const authNonSecuredImpersonate =
      typeof document === 'undefined'
        ? null
        : document.cookie
            .split(';')
            .find((p) => p.includes('impersonate='))
            ?.split('=')[1];

    // Only impose our timeout when the caller isn't already managing its own
    // AbortSignal (e.g. the design refine panel cancels in-flight requests) —
    // overriding it would break their cancellation.
    const callerSignal =
      (newRequestObject as RequestInit | undefined)?.signal ?? options.signal;
    const controller = callerSignal ? undefined : new AbortController();
    const timeout = controller
      ? setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS)
      : undefined;

    let fetchRequest: Response;
    try {
      fetchRequest = await fetch(params.baseUrl + url, {
        ...(secured ? { credentials: 'include' } : {}),
        ...(newRequestObject || options),
        headers: {
          ...(showorg
            ? { showorg }
            : authNonSecuredOrg
            ? { showorg: authNonSecuredOrg }
            : {}),
          ...(options.body instanceof FormData
            ? {}
            : { 'Content-Type': 'application/json' }),
          Accept: 'application/json',
          ...options?.headers,
          ...(auth
            ? { auth }
            : authNonSecuredCookie
            ? { auth: authNonSecuredCookie }
            : {}),
          ...(authNonSecuredImpersonate
            ? { impersonate: authNonSecuredImpersonate }
            : {}),
        },
        // @ts-ignore
        ...(!options.next && options.cache !== 'force-cache'
          ? { cache: options.cache || 'no-store' }
          : {}),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (e) {
      const method = String(
        (newRequestObject || options).method || 'GET'
      ).toUpperCase();
      if (controller?.signal.aborted) {
        tell(params, { url, method, reason: 'timeout' });
        throw new FetchTimeoutError(url);
      }
      // The caller cancelled its own request: not a failure.
      if (!callerSignal?.aborted) {
        const offline =
          typeof navigator !== 'undefined' && navigator.onLine === false;
        tell(params, { url, method, reason: offline ? 'offline' : 'network' });
      }
      throw e;
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }

    if (fetchRequest?.status >= 400) {
      try {
        params?.onRefused?.({
          status: fetchRequest.status,
          method: String(
            (newRequestObject || options).method || 'GET'
          ).toUpperCase(),
        });
      } catch {
        /* reporting never changes what the request does */
      }
    }

    if (answeredByEdge(fetchRequest)) {
      tell(params, {
        url,
        method: String(
          (newRequestObject || options).method || 'GET'
        ).toUpperCase(),
        reason: `http_${fetchRequest.status}`,
      });
    }

    if (
      !params?.afterRequest ||
      (await params?.afterRequest?.(url, options, fetchRequest))
    ) {
      return fetchRequest;
    }

    // 402/406 was handled globally by the trial/payment dialog. Reject with a
    // marker (instead of a promise that never resolves) so the caller's
    // finally/catch can clear its loading state; GlobalErrorLogger swallows it.
    return Promise.reject(new FetchHandledError(fetchRequest.status));
  };
};

const tell = (params: Params, request: UnansweredRequest) => {
  try {
    params?.onUnanswered?.(request);
  } catch {
    /* reporting never changes what the request does */
  }
};

export const fetchBackend = customFetch({
  get baseUrl() {
    return process.env.BACKEND_URL!;
  },
});
