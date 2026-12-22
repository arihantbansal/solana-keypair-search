import { getAddressEncoder, getBase58Decoder, getU32Encoder } from "@solana/kit";
import type { Address, Lamports } from "@solana/kit";
import type { SolanaRpc } from "./clients.ts";
import { asBase58EncodedBytes } from "./brand.ts";
import {
  BPF_LOADER_UPGRADEABLE,
  BUFFER_AUTHORITY_OFFSET,
  PROGRAM_DATA_AUTHORITY_OFFSET,
} from "./constants.ts";
import type { RequestScheduler } from "./scheduler.ts";

export interface ProgramRecord {
  /**
   * The on-chain Program account address — this is what users want to
   * copy/use. Null when the ProgramData → Program resolution failed or
   * found no match; we deliberately do NOT substitute the ProgramData address,
   * because that is a different account and copying it would be wrong.
   */
  readonly programAddress: Address | null;
  /** The ProgramData PDA address (owned by the loader). */
  readonly programDataAddress: Address;
  /** Rent locked in the ProgramData account. Closing it permanently kills the program. */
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

function loaderStateDiscriminator(value: number) {
  const bytes = getU32Encoder().encode(value);
  return asBase58EncodedBytes(getBase58Decoder().decode(bytes));
}

/** Bytes of `Some(authority)`: the Option tag followed by the pubkey. */
function someAuthority(authority: Address) {
  const bytes = new Uint8Array([1, ...getAddressEncoder().encode(authority)]);
  return asBase58EncodedBytes(getBase58Decoder().decode(bytes));
}

/** Resolve a ProgramData account to its user-facing Program ID. */
export type ProgramAddressResolver = (programDataAddress: Address) => Promise<Address | null>;

/** Build a memoized resolver for only the ProgramData accounts we discover. */
export function createProgramAddressResolver(
  rpc: SolanaRpc,
  schedule: RequestScheduler,
): ProgramAddressResolver {
  const cache = new Map<Address, Promise<Address | null>>();
  return (programDataAddress) => {
    const existing = cache.get(programDataAddress);
    if (existing !== undefined) {
      return existing;
    }
    const result = fetchProgramAddress(rpc, programDataAddress, schedule);
    cache.set(programDataAddress, result);
    return result;
  };
}

async function fetchProgramAddress(
  rpc: SolanaRpc,
  programDataAddress: Address,
  schedule: RequestScheduler,
): Promise<Address | null> {
  const accounts = await schedule((signal) =>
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
 */
export async function fetchProgramsByAuthority(
  rpc: SolanaRpc,
  authority: Address,
  resolveProgramAddress: ProgramAddressResolver,
  schedule: RequestScheduler,
): Promise<ProgramRecord[]> {
  // Step 1: find ProgramData accounts authored by this wallet.
  const programDataAccounts = await schedule((signal) =>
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
              bytes: someAuthority(authority),
              encoding: "base58",
            },
          },
        ],
      })
      .send({ abortSignal: signal }),
  );

  return Promise.all(
    programDataAccounts.map(async (entry) => {
      // One failed ID lookup must not discard the programs already found.
      const programAddress = await resolveProgramAddress(entry.pubkey).catch(() => null);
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
 *
 * Buffers commonly hold 2-5 SOL each in reclaimable rent. They accumulate
 * when a deploy fails halfway or when a developer forgets to clean up
 * after a `solana program deploy`.
 */
export async function fetchBuffersByAuthority(
  rpc: SolanaRpc,
  authority: Address,
  schedule: RequestScheduler,
): Promise<BufferRecord[]> {
  const response = await schedule((signal) =>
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
              bytes: someAuthority(authority),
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
