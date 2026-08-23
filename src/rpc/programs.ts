import { getAddressDecoder, getBase58Decoder, getBase64Encoder, getU32Encoder } from "@solana/kit";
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
const PROGRAM_DISCRIMINATOR = loaderStateDiscriminator(2);
const PROGRAM_DATA_DISCRIMINATOR = loaderStateDiscriminator(3);
const BUFFER_DISCRIMINATOR = loaderStateDiscriminator(1);

function loaderStateDiscriminator(value: number) {
  const bytes = getU32Encoder().encode(value);
  return asBase58EncodedBytes(getBase58Decoder().decode(bytes));
}

/** Resolve a ProgramData account to its user-facing Program ID. */
export type ProgramAddressResolver = (programDataAddress: Address) => Promise<Address | null>;

/** Build a lazy, once-per-scan index from ProgramData addresses to Program IDs. */
export function createProgramAddressResolver(
  rpc: SolanaRpc,
  signal: AbortSignal,
): ProgramAddressResolver {
  let indexPromise: Promise<ReadonlyMap<Address, Address>> | null = null;
  return async (programDataAddress) => {
    indexPromise ??= fetchProgramIndex(rpc, signal);
    return (await indexPromise).get(programDataAddress) ?? null;
  };
}

async function fetchProgramIndex(
  rpc: SolanaRpc,
  signal: AbortSignal,
): Promise<ReadonlyMap<Address, Address>> {
  const accounts = await rpc
    .getProgramAccounts(BPF_LOADER_UPGRADEABLE, {
      encoding: "base64",
      commitment: "confirmed",
      dataSlice: { offset: 4, length: 32 },
      filters: [
        { dataSize: PROGRAM_ACCOUNT_SIZE },
        {
          memcmp: {
            offset: 0n,
            bytes: PROGRAM_DISCRIMINATOR,
            encoding: "base58",
          },
        },
      ],
    })
    .send({ abortSignal: signal });

  const index = new Map<Address, Address>();
  for (const entry of accounts) {
    const bytes = getBase64Encoder().encode(entry.account.data[0]);
    const programDataAddress = getAddressDecoder().decode(bytes);
    index.set(programDataAddress, entry.pubkey);
  }
  return index;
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
  signal: AbortSignal,
): Promise<ProgramRecord[]> {
  // Step 1: find ProgramData accounts authored by this wallet.
  const programDataAccounts = await rpc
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
    .send({ abortSignal: signal });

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
  signal: AbortSignal,
): Promise<BufferRecord[]> {
  const response = await rpc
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
    .send({ abortSignal: signal });

  return response.map((entry) => ({
    bufferAddress: entry.pubkey,
    lamports: entry.account.lamports,
  }));
}
