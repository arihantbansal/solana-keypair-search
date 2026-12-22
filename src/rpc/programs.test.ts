import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createSolanaRpc, lamports } from "@solana/kit";
import type { Address } from "@solana/kit";
import { A, B, C } from "../testkit.ts";
import { BPF_LOADER_UPGRADEABLE } from "./constants.ts";
import {
  createProgramAddressResolver,
  fetchBuffersByAuthority,
  fetchProgramsByAuthority,
} from "./programs.ts";
import type { RequestScheduler } from "./scheduler.ts";

/** Base58 of the Option tag 1 followed by A's 32 zero bytes. */
const SOME_A = "JEKNVnkbo3jma5nREBBJCDoXFVeKkD56V3xKrvRmWxFH";
const RPC_URL = "http://programs.test";
const immediate: RequestScheduler = (request) => request(new AbortController().signal);

interface RpcRequest {
  readonly id: unknown;
  readonly method: string;
  readonly params: unknown;
}

interface MockProgramAccount {
  readonly pubkey: Address;
  readonly account: {
    readonly data: readonly [string, "base64"];
    readonly executable: boolean;
    readonly lamports: number;
    readonly owner: Address;
    readonly rentEpoch: number;
    readonly space: number;
  };
}

function parseRequest(body: BodyInit | null | undefined): RpcRequest {
  const parsed: unknown = JSON.parse(String(body ?? ""));
  if (typeof parsed !== "object" || parsed === null || !("method" in parsed)) {
    throw new Error("invalid RPC request");
  }
  if (typeof parsed.method !== "string") {
    throw new Error("invalid RPC method");
  }
  return {
    id: "id" in parsed ? parsed.id : null,
    method: parsed.method,
    params: "params" in parsed ? parsed.params : undefined,
  };
}

function account(pubkey: Address, data: string, value: number, space: number): MockProgramAccount {
  return {
    pubkey,
    account: {
      data: [data, "base64"],
      executable: false,
      lamports: value,
      owner: BPF_LOADER_UPGRADEABLE,
      rentEpoch: 0,
      space,
    },
  };
}

const requests: RpcRequest[] = [];
const results: MockProgramAccount[][] = [];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  requests.length = 0;
  results.length = 0;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = parseRequest(init?.body);
      const result = results.shift();
      if (result === undefined) {
        throw new Error(`missing mock result for ${request.method}`);
      }
      requests.push(request);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), {
        headers: { "content-type": "application/json" },
      });
    },
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: originalFetch,
  });
});

describe("loader account queries", () => {
  test("ProgramData query filters by variant and authority", async () => {
    results.push([account(C, "", 123, 45)]);
    const rpc = createSolanaRpc(RPC_URL);
    const records = await fetchProgramsByAuthority(
      rpc,
      A,
      async (programDataAddress) => (programDataAddress === C ? B : null),
      immediate,
    );

    expect(records).toEqual([
      {
        programAddress: B,
        programDataAddress: C,
        lamports: lamports(123n),
      },
    ]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.params).toEqual([
      BPF_LOADER_UPGRADEABLE,
      {
        commitment: "confirmed",
        dataSlice: { length: 0, offset: 0 },
        encoding: "base64",
        filters: [
          { memcmp: { bytes: "5Sxr3", encoding: "base58", offset: 0 } },
          { memcmp: { bytes: SOME_A, encoding: "base58", offset: 12 } },
        ],
      },
    ]);
  });

  test("a failed program ID lookup keeps the program, marked unresolved", async () => {
    results.push([account(C, "", 123, 45)]);
    const records = await fetchProgramsByAuthority(
      createSolanaRpc(RPC_URL),
      A,
      () => Promise.reject(new Error("timed out")),
      immediate,
    );
    expect(records).toEqual([
      { programAddress: null, programDataAddress: C, lamports: lamports(123n) },
    ]);
  });

  test("Buffer query filters by variant and authority", async () => {
    results.push([account(B, "", 456, 37)]);
    const records = await fetchBuffersByAuthority(createSolanaRpc(RPC_URL), A, immediate);

    expect(records).toEqual([{ bufferAddress: B, lamports: lamports(456n) }]);
    expect(requests[0]?.params).toEqual([
      BPF_LOADER_UPGRADEABLE,
      {
        commitment: "confirmed",
        dataSlice: { length: 0, offset: 0 },
        encoding: "base64",
        filters: [
          { memcmp: { bytes: "2UzHM", encoding: "base58", offset: 0 } },
          { memcmp: { bytes: SOME_A, encoding: "base58", offset: 4 } },
        ],
      },
    ]);
  });

  test("program resolver performs one cached, targeted lookup", async () => {
    results.push([account(B, "", 1, 36)]);
    const resolver = createProgramAddressResolver(createSolanaRpc(RPC_URL), immediate);

    expect(await Promise.all([resolver(C), resolver(C), resolver(C)])).toEqual([B, B, B]);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.params).toEqual([
      BPF_LOADER_UPGRADEABLE,
      {
        commitment: "confirmed",
        dataSlice: { length: 0, offset: 0 },
        encoding: "base64",
        filters: [
          { dataSize: 36 },
          { memcmp: { bytes: "3xyZh", encoding: "base58", offset: 0 } },
          { memcmp: { bytes: C, encoding: "base58", offset: 4 } },
        ],
      },
    ]);
  });
});
