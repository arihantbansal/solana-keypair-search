import { isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";

/**
 * Run one RPC request at a rate-limited pace with bounded retries. The signal
 * passed to the request fires on quit or when the request times out.
 */
export type RequestScheduler = <T>(request: (signal: AbortSignal) => Promise<T>) => Promise<T>;

const DEFAULT_INTERVAL_MS = 250;
const DEFAULT_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000] as const;
const REQUEST_TIMEOUT_MS = 20_000;
/** Cap on a server-supplied Retry-After so a bad header cannot stall the scan. */
const MAX_RETRY_AFTER_MS = 30_000;

/**
 * Create a queue for one rate-limit bucket. Public Solana endpoints limit each
 * RPC method separately (about 10 requests per 10 seconds on mainnet), so use
 * one scheduler per endpoint and method.
 *
 * A 429 pauses the whole queue, not just the request that hit it: everything
 * behind it would be rejected too.
 */
export function createRequestScheduler(
  quit: AbortSignal,
  options: {
    readonly intervalMs?: number;
    readonly retryDelaysMs?: readonly number[];
    readonly timeoutMs?: number;
  } = {},
): RequestScheduler {
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  let nextStartAt = 0;
  let queue = Promise.resolve();

  const waitForTurn = (): Promise<void> => {
    const ready = queue.then(async () => {
      // Re-check after each wait: a 429 can push the start time back meanwhile.
      do {
        await abortableDelay(Math.max(0, nextStartAt - Date.now()), quit);
      } while (nextStartAt > Date.now());
      nextStartAt = Date.now() + intervalMs;
    });
    queue = ready.catch(() => undefined);
    return ready;
  };

  return async <T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      await waitForTurn();
      try {
        return await request(AbortSignal.any([quit, AbortSignal.timeout(timeoutMs)]));
      } catch (err) {
        const retryDelay = retryDelaysMs[attempt];
        if (quit.aborted || retryDelay === undefined || !isTransientRpcError(err)) {
          throw err;
        }
        const pauseMs = rateLimitPauseMs(err);
        if (pauseMs === null) {
          await abortableDelay(retryDelay, quit);
        } else {
          nextStartAt = Math.max(nextStartAt, Date.now() + Math.max(pauseMs, retryDelay));
        }
      }
    }
  };
}

function isTransientRpcError(cause: unknown): boolean {
  // fetch reports connection failures as TypeError and AbortSignal.timeout as TimeoutError.
  if (
    cause instanceof TypeError ||
    (cause instanceof DOMException && cause.name === "TimeoutError")
  ) {
    return true;
  }
  if (!isSolanaError(cause, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    return false;
  }
  return cause.context.statusCode === 429 || cause.context.statusCode >= 500;
}

/** How long a 429 asks us to wait (0 when it does not say), or null for other errors. */
function rateLimitPauseMs(cause: unknown): number | null {
  if (
    !isSolanaError(cause, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) ||
    cause.context.statusCode !== 429
  ) {
    return null;
  }
  const seconds = Number(cause.context.headers.get("retry-after"));
  return Number.isFinite(seconds) ? Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS) : 0;
}

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  if (ms === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
