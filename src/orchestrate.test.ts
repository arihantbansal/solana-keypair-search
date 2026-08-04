import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lamports } from "@solana/kit";
import { runPipeline } from "./orchestrate.ts";
import { createClients, type Cluster, type RpcClients } from "./rpc/clients.ts";
import { useAppStore } from "./state/store.ts";
import type { RowState } from "./state/types.ts";

// Same pinned fixture as parseKeypair.test.ts: a real Ed25519 keypair
// (32-byte seed + 32-byte pubkey). Duplicated so each test file stands alone.
const KNOWN_GOOD: readonly number[] = [
  174, 47, 154, 16, 202, 193, 206, 113, 199, 190, 53, 133, 169, 175, 31, 56, 222, 53, 138, 189, 224,
  216, 117, 173, 10, 149, 53, 45, 73, 251, 237, 246, 15, 185, 186, 82, 177, 240, 148, 69, 241, 227,
  167, 80, 141, 89, 240, 121, 121, 35, 172, 247, 68, 251, 226, 218, 48, 63, 176, 109, 168, 89, 238,
  135,
];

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

/** Build the JSON-RPC result payload for the methods the pipeline uses. */
function resultFor(request: ParsedRpcRequest): unknown {
  if (request.method === "getMultipleAccounts") {
    // Mirror the account count so every queried address decodes as a
    // non-existent (zero-balance) account.
    let count = 0;
    if (Array.isArray(request.params) && Array.isArray(request.params[0])) {
      count = request.params[0].length;
    }
    return {
      context: { slot: 1, apiVersion: "1.18.0" },
      value: Array.from({ length: count }, () => null),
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
let hangRequests = false;
let clients: RpcClients;
const originalFetch = globalThis.fetch;
const INITIAL_STATE = useAppStore.getState();

beforeEach(() => {
  requests.length = 0;
  hangRequests = false;
  useAppStore.setState({
    rpc: INITIAL_STATE.rpc,
    scan: INITIAL_STATE.scan,
    rows: new Map(),
    selection: new Set(),
    cursorAddress: null,
    focusRegion: "list",
    sortKey: "address",
    sortDescending: false,
  });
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
      if (hangRequests) {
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

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "pipeline-test-"));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function onlyRow(): RowState {
  const rows = [...useAppStore.getState().rows.values()];
  if (rows.length !== 1 || rows[0] === undefined) {
    throw new Error(`expected exactly one row, got ${rows.length}`);
  }
  return rows[0];
}

describe("runPipeline", () => {
  test("mainnet disabled: no mainnet requests, programs skipped with reason", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["devnet"]),
        canQueryPrograms: true,
        signal: new AbortController().signal,
      });
    });

    const urls = requests.map((r) => r.url);
    expect(urls).not.toContain(MAINNET_URL);
    expect(urls).toContain(DEVNET_URL);

    const row = onlyRow();
    expect(row.programs).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.buffers).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.balances.mainnet.state).toEqual({ status: "skipped", reason: "mainnet disabled" });
    expect(row.balances.devnet.state).toEqual({ status: "loaded", value: lamports(0n) });
  });

  test("mainnet enabled: program and buffer queries go to the mainnet endpoint", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet", "devnet", "testnet"]),
        canQueryPrograms: true,
        signal: new AbortController().signal,
      });
    });

    const programQueries = requests.filter((r) => r.method === "getProgramAccounts");
    expect(programQueries.length).toBeGreaterThan(0);
    expect(programQueries.every((r) => r.url === MAINNET_URL)).toBe(true);

    const row = onlyRow();
    expect(row.programs).toEqual({ status: "loaded", value: [] });
    expect(row.buffers).toEqual({ status: "loaded", value: [] });
    expect(row.balances.mainnet.state).toEqual({ status: "loaded", value: lamports(0n) });
  });

  test("programs not permitted: skipped with the Helius reason, no getProgramAccounts", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      await runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet", "devnet", "testnet"]),
        canQueryPrograms: false,
        signal: new AbortController().signal,
      });
    });

    expect(requests.some((r) => r.method === "getProgramAccounts")).toBe(false);

    const row = onlyRow();
    expect(row.programs).toEqual({
      status: "skipped",
      reason: "set HELIUS_API_KEY to enable",
    });
    expect(row.buffers).toEqual({
      status: "skipped",
      reason: "set HELIUS_API_KEY to enable",
    });
  });

  test("abort stops the pipeline promptly and leaves cells pending, not errored", async () => {
    hangRequests = true;
    const controller = new AbortController();

    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      const pipeline = runPipeline({
        roots: [dir],
        clients,
        clustersEnabled: new Set<Cluster>(["mainnet"]),
        canQueryPrograms: true,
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
    expect(row.balances.mainnet.state.status).toBe("pending");
    expect(row.programs.status).toBe("pending");
    expect(row.buffers.status).toBe("pending");
  });
});
