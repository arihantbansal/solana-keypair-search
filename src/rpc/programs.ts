import {
  getBase58Decoder,
  getU32Encoder,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from "@solana/kit";
import type { Address, Lamports } from "@solana/kit";
import type { SolanaRpc } from "./clients.ts";
import { asBase58EncodedBytes } from "./brand.ts";
import {
  BPF_LOADER_UPGRADEABLE,
  BUFFER_AUTHORITY_OFFSET,
  PROGRAM_DATA_AUTHORITY_OFFSET,
} from "./constants.ts";

export interface ProgramRecord {
  /**
   * The on-chain Program account address — this is what users want to
   * copy/use. Null when the ProgramData → Program resolution found no
   * match; we deliberately do NOT substitute the ProgramData address,
   * because that is a different account and copying it would be wrong.
   */
  readonly programAddress: Address | null;
  /** The ProgramData PDA address (owned by the loader). */
  readonly programDataAddress: Address;
  /** Lamports held by the ProgramData account — recoverable on close. */
  readonly lamports: Lamports;
}

export interface BufferRecord {
  /** The Buffer account address. */
  readonly bufferAddress: Address;
  /** Lamports held by the Buffer account — recoverable on close. */
  readonly lamports: Lamports;
}

/**
 * Program account size in BPFLoaderUpgradeable: 4-byte discriminator + 32-byte
 * programdata_address. The Program account is a thin wrapper that points to
 * the ProgramData PDA where the bytecode actually lives.
 */
const PROGRAM_ACCOUNT_SIZE = 36n;
const PROGRAM_DATA_ADDRESS_OFFSET = 4n;
const PROGRAM_DISCRIMINATOR = loaderStateDiscriminator(2);
const PROGRAM_DATA_DISCRIMINATOR = loaderStateDiscriminator(3);
const BUFFER_DISCRIMINATOR = loaderStateDiscriminator(1);
const DEFAULT_REQUEST_INTERVAL_MS = 250;
const DEFAULT_RETRY_DELAYS_MS = [500, 1_000] as const;

function loaderStateDiscriminator(value: number) {
  const bytes = getU32Encoder().encode(value);
  return asBase58EncodedBytes(getBase58Decoder().decode(bytes));
}

/** Resolve a ProgramData account to its user-facing Program ID. */
export type ProgramAddressResolver = (programDataAddress: Address) => Promise<Address | null>;

/** Schedule loader RPC requests at a rate-limited pace with bounded retries. */
export type ProgramRequestScheduler = <T>(request: () => Promise<T>) => Promise<T>;

/** Create the shared scheduler used by every loader-account query in a scan. */
export function createProgramRequestScheduler(
  signal: AbortSignal,
  options: {
    readonly intervalMs?: number;
    readonly retryDelaysMs?: readonly number[];
  } = {},
): ProgramRequestScheduler {
  const intervalMs = options.intervalMs ?? DEFAULT_REQUEST_INTERVAL_MS;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  let nextStartAt = 0;
  let queue = Promise.resolve();

  const scheduleAttempt = <T>(request: () => Promise<T>): Promise<T> => {
    const ready = queue.then(async () => {
      await abortableDelay(Math.max(0, nextStartAt - Date.now()), signal);
      nextStartAt = Date.now() + intervalMs;
    });
    queue = ready.catch(() => undefined);
    return ready.then(request);
  };

  return async <T>(request: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await scheduleAttempt(request);
      } catch (err) {
        const retryDelay = retryDelaysMs[attempt];
        if (signal.aborted || retryDelay === undefined || !isTransientRpcError(err)) {
          throw err;
        }
        await abortableDelay(retryDelay, signal);
      }
    }
  };
}

/** Build a memoized resolver for only the ProgramData accounts we discover. */
export function createProgramAddressResolver(
  rpc: SolanaRpc,
  schedule: ProgramRequestScheduler,
  signal: AbortSignal,
): ProgramAddressResolver {
  const cache = new Map<Address, Promise<Address | null>>();
  return (programDataAddress) => {
    const existing = cache.get(programDataAddress);
    if (existing !== undefined) {
      return existing;
    }
    const result = fetchProgramAddress(rpc, programDataAddress, schedule, signal);
    cache.set(programDataAddress, result);
    return result;
  };
}

async function fetchProgramAddress(
  rpc: SolanaRpc,
  programDataAddress: Address,
  schedule: ProgramRequestScheduler,
  signal: AbortSignal,
): Promise<Address | null> {
  const accounts = await schedule(() =>
    rpc
      .getProgramAccounts(BPF_LOADER_UPGRADEABLE, {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: 0, length: 0 },
        filters: [
          { dataSize: PROGRAM_ACCOUNT_SIZE },
          {
            memcmp: {
              offset: 0n,
              bytes: PROGRAM_DISCRIMINATOR,
              encoding: "base58",
            },
          },
          {
            memcmp: {
              offset: PROGRAM_DATA_ADDRESS_OFFSET,
              bytes: asBase58EncodedBytes(programDataAddress),
              encoding: "base58",
            },
          },
        ],
      })
      .send({ abortSignal: signal }),
  );
  return accounts[0]?.pubkey ?? null;
}

/**
 * Fetch all programs whose `upgrade_authority` matches the given wallet.
 *
 * This is a two-step query because BPFLoaderUpgradeable splits a deployment
 * into two accounts: the Program account (36 bytes, what users call "the
 * program ID") and the ProgramData account (PDA holding bytecode + authority).
 * We first find ProgramData accounts by authority, then resolve each one to
 * its Program account so the UI can show the address users actually care about.
 *
 * Requires an RPC that allows `getProgramAccounts` on the loader. Public
 * mainnet rejects this. Use Helius or another permissive endpoint.
 */
export async function fetchProgramsByAuthority(
  rpc: SolanaRpc,
  authority: Address,
  resolveProgramAddress: ProgramAddressResolver,
  schedule: ProgramRequestScheduler,
  signal: AbortSignal,
): Promise<ProgramRecord[]> {
  // Step 1: find ProgramData accounts authored by this wallet.
  const programDataAccounts = await schedule(() =>
    rpc
      .getProgramAccounts(BPF_LOADER_UPGRADEABLE, {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: 0, length: 0 },
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: PROGRAM_DATA_DISCRIMINATOR,
              encoding: "base58",
            },
          },
          {
            memcmp: {
              offset: PROGRAM_DATA_AUTHORITY_OFFSET,
              bytes: asBase58EncodedBytes(authority),
              encoding: "base58",
            },
          },
        ],
      })
      .send({ abortSignal: signal }),
  );

  return Promise.all(
    programDataAccounts.map(async (entry) => {
      const programAddress = await resolveProgramAddress(entry.pubkey);
      return {
        programAddress,
        programDataAddress: entry.pubkey,
        lamports: entry.account.lamports,
      };
    }),
  );
}

/**
 * Fetch all Buffer accounts whose `authority` matches the given wallet.
 * Same RPC requirement as `fetchProgramsByAuthority`.
 *
 * Buffers commonly hold 2-5 SOL each in reclaimable rent. They accumulate
 * when a deploy fails halfway or when a developer forgets to clean up
 * after a `solana program deploy`.
 */
export async function fetchBuffersByAuthority(
  rpc: SolanaRpc,
  authority: Address,
  schedule: ProgramRequestScheduler,
  signal: AbortSignal,
): Promise<BufferRecord[]> {
  const response = await schedule(() =>
    rpc
      .getProgramAccounts(BPF_LOADER_UPGRADEABLE, {
        encoding: "base64",
        commitment: "confirmed",
        dataSlice: { offset: 0, length: 0 },
        filters: [
          {
            memcmp: {
              offset: 0n,
              bytes: BUFFER_DISCRIMINATOR,
              encoding: "base58",
            },
          },
          {
            memcmp: {
              offset: BUFFER_AUTHORITY_OFFSET,
              bytes: asBase58EncodedBytes(authority),
              encoding: "base58",
            },
          },
        ],
      })
      .send({ abortSignal: signal }),
  );

  return response.map((entry) => ({
    bufferAddress: entry.pubkey,
    lamports: entry.account.lamports,
  }));
}

function isTransientRpcError(cause: unknown): boolean {
  if (cause instanceof TypeError) {
    return true;
  }
  if (!isSolanaError(cause, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)) {
    return false;
  }
  return cause.context.statusCode === 429 || cause.context.statusCode >= 500;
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
