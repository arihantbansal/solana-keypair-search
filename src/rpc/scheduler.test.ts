import { describe, expect, test } from "bun:test";
import { SolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR } from "@solana/kit";
import { createRequestScheduler } from "./scheduler.ts";

const never = new AbortController().signal;

function httpError(statusCode: number, headers: Record<string, string> = {}): Error {
  return new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
    headers: new Headers(headers),
    message: "http error",
    statusCode,
  });
}

/** A request that fails with each error in turn, then succeeds. */
function failing(...errors: Error[]) {
  const starts: number[] = [];
  const request = async (): Promise<string> => {
    starts.push(Date.now());
    const error = errors.shift();
    if (error !== undefined) {
      throw error;
    }
    return "ok";
  };
  return { request, starts };
}

describe("createRequestScheduler", () => {
  test("retries network failures, rate limits, and server errors", async () => {
    const schedule = createRequestScheduler(never, { intervalMs: 0, retryDelaysMs: [0, 0, 0] });
    const { request, starts } = failing(
      new TypeError("fetch failed"),
      httpError(429),
      httpError(503),
    );
    expect(await schedule(request)).toBe("ok");
    expect(starts).toHaveLength(4);
  });

  test("gives up after the last retry", async () => {
    const schedule = createRequestScheduler(never, { intervalMs: 0, retryDelaysMs: [0] });
    const { request, starts } = failing(httpError(503), httpError(503), httpError(503));
    await expect(schedule(request)).rejects.toThrow();
    expect(starts).toHaveLength(2);
  });

  test("does not retry client errors", async () => {
    const schedule = createRequestScheduler(never, { intervalMs: 0, retryDelaysMs: [0] });
    const { request, starts } = failing(httpError(403));
    await expect(schedule(request)).rejects.toThrow();
    expect(starts).toHaveLength(1);
  });

  test("a 429 holds back every queued request for the Retry-After period", async () => {
    const schedule = createRequestScheduler(never, { intervalMs: 20, retryDelaysMs: [0] });
    const limited = failing(httpError(429, { "retry-after": "0.2" }));
    const queued = failing();

    const began = Date.now();
    await Promise.all([schedule(limited.request), schedule(queued.request)]);

    expect((queued.starts[0] ?? 0) - began).toBeGreaterThanOrEqual(190);
    expect((limited.starts[1] ?? 0) - began).toBeGreaterThanOrEqual(190);
  });

  test("times out a stalled request and tries again", async () => {
    const schedule = createRequestScheduler(never, {
      intervalMs: 0,
      retryDelaysMs: [0],
      timeoutMs: 20,
    });
    let attempts = 0;
    const result = await schedule((signal) => {
      attempts += 1;
      return attempts > 1
        ? Promise.resolve("ok")
        : new Promise<string>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
    });
    expect(result).toBe("ok");
  });
});
