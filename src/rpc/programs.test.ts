import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  createSolanaRpc,
  lamports,
  SolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from "@solana/kit";
import type { Address } from "@solana/kit";
import { A, B, C } from "../testkit.ts";
import { BPF_LOADER_UPGRADEABLE } from "./constants.ts";
import {
  createProgramAddressResolver,
  createProgramRequestScheduler,
  fetchBuffersByAuthority,
  fetchProgramsByAuthority,
} from "./programs.ts";
import type { ProgramRequestScheduler } from "./programs.ts";

const RPC_URL = "http://programs.test";
const immediate: ProgramRequestScheduler = (request) => request();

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
      new AbortController().signal,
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
          { memcmp: { bytes: A, encoding: "base58", offset: 13 } },
        ],
      },
    ]);
  });

  test("Buffer query filters by variant and authority", async () => {
    results.push([account(B, "", 456, 37)]);
    const records = await fetchBuffersByAuthority(
      createSolanaRpc(RPC_URL),
      A,
      immediate,
      new AbortController().signal,
    );

    expect(records).toEqual([{ bufferAddress: B, lamports: lamports(456n) }]);
    expect(requests[0]?.params).toEqual([
      BPF_LOADER_UPGRADEABLE,
      {
        commitment: "confirmed",
        dataSlice: { length: 0, offset: 0 },
        encoding: "base64",
        filters: [
          { memcmp: { bytes: "2UzHM", encoding: "base58", offset: 0 } },
          { memcmp: { bytes: A, encoding: "base58", offset: 5 } },
        ],
      },
    ]);
  });

  test("program resolver performs one cached, targeted lookup", async () => {
    results.push([account(B, "", 1, 36)]);
    const resolver = createProgramAddressResolver(
      createSolanaRpc(RPC_URL),
      immediate,
      new AbortController().signal,
    );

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

  test("request scheduler retries transient failures without an unbounded loop", async () => {
    let attempts = 0;
    const scheduler = createProgramRequestScheduler(new AbortController().signal, {
      intervalMs: 0,
      retryDelaysMs: [0, 0],
    });

    const result = await scheduler(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new TypeError("fetch failed");
      }
      return "ok";
    });

    expect(result).toBe("ok");
    expect(attempts).toBe(3);
  });

  test("request scheduler retries HTTP rate limits", async () => {
    let attempts = 0;
    const scheduler = createProgramRequestScheduler(new AbortController().signal, {
      intervalMs: 0,
      retryDelaysMs: [0],
    });

    await scheduler(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
          headers: new Headers(),
          message: "Too Many Requests",
          statusCode: 429,
        });
      }
    });

    expect(attempts).toBe(2);
  });
});
