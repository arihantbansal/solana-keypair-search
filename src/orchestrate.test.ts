import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { lamports } from "@solana/kit";
import type { Address } from "@solana/kit";
import { runPipeline } from "./orchestrate.ts";
import { createClients, type Cluster, type RpcClients } from "./rpc/clients.ts";
import { BPF_LOADER_UPGRADEABLE, TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./rpc/constants.ts";
import { selectVisibleRows, useAppStore } from "./state/store.ts";
import type { RowState } from "./state/types.ts";
import { B, C, KNOWN_GOOD, resetStore, withTempDir } from "./testkit.ts";

const MAINNET_URL = "http://mainnet.test";
const DEVNET_URL = "http://devnet.test";
const TESTNET_URL = "http://testnet.test";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
}

interface ParsedRpcRequest {
  readonly id: unknown;
  readonly method: string;
  readonly params: unknown;
}

interface MockAccount {
  readonly data: readonly [string, "base64"];
  readonly executable: boolean;
  readonly lamports: number;
  readonly owner: Address;
  readonly rentEpoch: number;
  readonly space: number;
}

interface MockAccountResponse {
  readonly context: { readonly slot: number; readonly apiVersion: string };
  readonly value: readonly (MockAccount | null)[];
}

interface MockTokenResponse {
  readonly context: { readonly slot: number; readonly apiVersion: string };
  readonly value: readonly object[];
}

type MockRpcResult = MockAccountResponse | MockTokenResponse | readonly never[] | null;

function parseRpcRequest(raw: string): ParsedRpcRequest | null {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  if (!("method" in parsed) || typeof parsed.method !== "string") {
    return null;
  }
  return {
    id: "id" in parsed ? parsed.id : null,
    method: parsed.method,
    params: "params" in parsed ? parsed.params : undefined,
  };
}

function tokenAmountsFor(params: unknown): readonly string[] {
  const filter: unknown = Array.isArray(params) ? params[1] : undefined;
  if (typeof filter !== "object" || filter === null || !("programId" in filter)) {
    throw new Error("token query without a programId");
  }
  return tokenAmounts[String(filter.programId)] ?? [];
}

/** Build the JSON-RPC result payload for the methods the pipeline uses. */
function resultFor(request: ParsedRpcRequest): MockRpcResult {
  if (request.method === "getMultipleAccounts") {
    // Mirror the account count so every queried address decodes as a
    // non-existent (zero-balance) account.
    let count = 0;
    if (Array.isArray(request.params) && Array.isArray(request.params[0])) {
      count = request.params[0].length;
    }
    const account: MockAccount | null = accountOwner
      ? {
          data: ["", "base64"],
          executable: true,
          lamports: 1,
          owner: accountOwner,
          rentEpoch: 0,
          space: 36,
        }
      : null;
    return {
      context: { slot: 1, apiVersion: "1.18.0" },
      value: Array.from({ length: count }, () => account),
    };
  }
  if (request.method === "getTokenAccountsByOwner") {
    return {
      context: { slot: 1, apiVersion: "1.18.0" },
      value: tokenAmountsFor(request.params).map((amount) => ({
        pubkey: B,
        account: {
          data: {
            parsed: {
              info: { mint: C, tokenAmount: { amount, decimals: 0, uiAmountString: amount } },
            },
          },
        },
      })),
    };
  }
  if (request.method === "getProgramAccounts") {
    return [];
  }
  return null;
}

/**
 * Fetch interception at the global boundary. `Object.defineProperty` is used
 * instead of an assignment so the mock installs without a type assertion —
 * the repo forbids `as` casts. Clients are created in beforeEach, after the
 * mock is in place, so the transport picks it up regardless of when the
 * underlying fetch reference is read.
 */
const requests: RecordedRequest[] = [];
/** Requests matching this never get an answer; they end only when aborted. */
let stalled: (request: RecordedRequest) => boolean = () => false;
let accountOwner: Address | null = null;
let tokenAmounts: Readonly<Record<string, readonly string[]>> = {};
let clients: RpcClients;
const originalFetch = globalThis.fetch;
beforeEach(() => {
  requests.length = 0;
  accountOwner = null;
  tokenAmounts = {};
  stalled = () => false;
  resetStore();
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const request = parseRpcRequest(String(init?.body ?? ""));
      if (request === null) {
        return new Response("bad request", { status: 400 });
      }
      requests.push({ url, method: request.method });
      if (stalled({ url, method: request.method })) {
        // Emulate a stalled RPC that only unblocks when the caller's abort
        // signal fires — this is what real fetch does with init.signal.
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal) {
            signal.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted.", "AbortError"));
            });
          }
        });
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: request.id, result: resultFor(request) }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  clients = createClients({ mainnet: MAINNET_URL, devnet: DEVNET_URL, testnet: TESTNET_URL });
});

afterEach(() => {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: originalFetch,
  });
});

function onlyRow(): RowState {
  const rows = [...useAppStore.getState().rows.values()];
  if (rows.length !== 1 || rows[0] === undefined) {
    throw new Error(`expected exactly one row, got ${rows.length}`);
  }
  return rows[0];
}

/** Run the pipeline on mainnet + devnet until `done`, then quit it. */
async function runUntil(done: () => boolean, wallets = 1): Promise<void> {
  const quit = new AbortController();
  await withTempDir(async (dir) => {
    writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
    for (let i = 1; i < wallets; i += 1) {
      const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
      const secret = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
      const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey));
      const bytes = [...secret.subarray(-32), ...publicKey];
      writeFileSync(join(dir, `extra-${i}.json`), JSON.stringify(bytes));
    }
    const pipeline = runPipeline({
      roots: [dir],
      clients,
      clustersEnabled: new Set<Cluster>(["mainnet", "devnet"]),
      signal: quit.signal,
    });
    try {
      const deadline = Date.now() + 3_000;
      while (useAppStore.getState().rows.size === 0 || !done()) {
        if (Date.now() > deadline) {
          throw new Error("pipeline did not reach the expected state in 3s");
        }
        await Bun.sleep(5);
      }
    } finally {
      quit.abort();
      await pipeline;
    }
  });
}

describe("runPipeline", () => {
  test("mainnet disabled: no mainnet requests, programs skipped with reason", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["devnet"]),
        signal: new AbortController().signal,
      });
    });

    const urls = requests.map((r) => r.url);
    expect(urls).not.toContain(MAINNET_URL);
    expect(urls).toContain(DEVNET_URL);

    const row = onlyRow();
    expect(row.tokens).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.programs).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.buffers).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.balances.mainnet).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.balances.devnet).toEqual({ status: "loaded", value: lamports(0n) });
  });

  test("loader-owned accounts are hidden when discovered on devnet", async () => {
    accountOwner = BPF_LOADER_UPGRADEABLE;
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["devnet"]),
        signal: new AbortController().signal,
      });
    });

    const row = onlyRow();
    expect(row.programOn).toEqual(["devnet"]);
    expect(selectVisibleRows(useAppStore.getState())).toEqual([]);
  });

  test("mainnet enabled: program and buffer queries go to the mainnet endpoint", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet", "devnet", "testnet"]),
        signal: new AbortController().signal,
      });
    });

    const programQueries = requests.filter((r) => r.method === "getProgramAccounts");
    expect(programQueries.length).toBeGreaterThan(0);
    expect(programQueries.every((r) => r.url === MAINNET_URL)).toBe(true);

    const row = onlyRow();
    expect(row.programs).toEqual({ status: "loaded", value: [] });
    expect(row.buffers).toEqual({ status: "loaded", value: [] });
    expect(row.balances.mainnet).toEqual({ status: "loaded", value: lamports(0n) });
  });

  test("token holdings from both token programs are reported, empty accounts are not", async () => {
    tokenAmounts = { [TOKEN_PROGRAM]: ["25", "0"], [TOKEN_2022_PROGRAM]: ["7"] };
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet"]),
        signal: new AbortController().signal,
      });
    });

    expect(onlyRow().tokens).toEqual({
      status: "loaded",
      value: [
        { tokenAccount: B, mint: C, amount: "25" },
        { tokenAccount: B, mint: C, amount: "7" },
      ],
    });
  });

  test("a stalled devnet does not hold up mainnet results", async () => {
    stalled = ({ url }) => url.startsWith(DEVNET_URL);
    await runUntil(
      () => onlyRow().balances.mainnet.status === "loaded" && onlyRow().tokens.status === "loaded",
    );
    expect(onlyRow().balances.devnet.status).toBe("pending");
  });

  test("stalled token lookups do not hold up balances of wallets found later", async () => {
    stalled = ({ method }) => method === "getTokenAccountsByOwner";
    await runUntil(() => {
      const rows = [...useAppStore.getState().rows.values()];
      return rows.length === 2 && rows.every((row) => row.balances.mainnet.status === "loaded");
    }, 2);
    // More than one balance request proves the wallets were in separate batches.
    expect(requests.filter((r) => r.method === "getMultipleAccounts").length).toBeGreaterThan(1);
  });

  test("abort stops the pipeline promptly and leaves cells pending, not errored", async () => {
    stalled = () => true;
    const controller = new AbortController();

    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      const pipeline = runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet"]),
        signal: controller.signal,
      });

      // Wait for the first RPC to be in flight (or for the pipeline to
      // finish/fail early, which makes the assertions below fail loudly).
      await Promise.race([
        (async () => {
          while (requests.length === 0) {
            await new Promise((r) => setTimeout(r, 5));
          }
        })(),
        pipeline,
      ]);

      controller.abort();

      let timer: ReturnType<typeof setTimeout> | undefined;
      const watchdog = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("pipeline did not stop after abort")), 2000);
      });
      try {
        await Promise.race([pipeline, watchdog]);
      } finally {
        clearTimeout(timer);
      }
    });

    const row = onlyRow();
    expect(row.balances.mainnet.status).toBe("pending");
    expect(row.programs.status).toBe("pending");
    expect(row.buffers.status).toBe("pending");
  });
});
