import { walk, type ScanCandidate, type WalkerProgress } from "./walker.ts";
import { parseKeypairFile, type ParsedKeypair } from "./parseKeypair.ts";

/**
 * Concurrency limit for the parse stage. Each parse is a small file read
 * plus an Ed25519 derive (roughly 1ms on commodity hardware). 32 in flight
 * keeps the event loop saturated without thrashing the FS or WebCrypto.
 */
const PARSE_CONCURRENCY = 32;

export interface ScanProgress extends WalkerProgress {
  readonly done: boolean;
}

export interface ScanCallbacks {
  readonly onKeypair: (kp: ParsedKeypair) => void;
  readonly onProgress: (p: ScanProgress) => void;
}

/**
 * Run a full scan: walk the roots, parse candidates in a bounded pool,
 * stream keypairs and progress updates to the caller.
 *
 * Aborting `signal` stops the walk at the next candidate; parses already in
 * flight are allowed to finish (they're ~1ms each) but their results are
 * discarded.
 */
export async function runScan(
  roots: readonly string[],
  callbacks: ScanCallbacks,
  signal: AbortSignal,
): Promise<void> {
  let walkerProgress: WalkerProgress = { filesSeen: 0 };

  const emit = (done: boolean): void => {
    callbacks.onProgress({ ...walkerProgress, done });
  };

  const inFlight = new Set<Promise<void>>();

  const launch = (candidate: ScanCandidate): void => {
    const task = (async (): Promise<void> => {
      const result = await parseKeypairFile(candidate.path);
      if (result !== null && !signal.aborted) {
        callbacks.onKeypair(result);
      }
    })();
    const wrapped = task.finally(() => {
      inFlight.delete(wrapped);
    });
    inFlight.add(wrapped);
  };

  const walker = walk(roots, {
    onProgress: (p) => {
      walkerProgress = p;
      emit(false);
    },
    signal,
  });

  for await (const candidate of walker) {
    if (signal.aborted) {
      break;
    }
    if (inFlight.size >= PARSE_CONCURRENCY) {
      await Promise.race(inFlight);
    }
    launch(candidate);
  }

  while (inFlight.size > 0) {
    await Promise.race(inFlight);
  }

  emit(true);
}
