import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KNOWN_GOOD, withTempFile } from "./testkit.ts";

/** Upper bound on CLI startup, generous because a loaded machine can take seconds. */
const STARTUP_MS = 20_000;
const TEST_TIMEOUT_MS = 30_000;

interface RpcRequest {
  readonly id: unknown;
  readonly method: string;
  readonly params: readonly unknown[];
}

/** Every address exists with 5 lamports and holds nothing else. */
function answer({ id, method, params }: RpcRequest): Response {
  const context = { slot: 1 };
  const account = {
    data: ["", "base64"],
    executable: false,
    lamports: 5,
    owner: "11111111111111111111111111111111",
    rentEpoch: 0,
    space: 0,
  };
  const addresses = Array.isArray(params[0]) ? params[0] : [];
  const results: Readonly<Record<string, unknown>> = {
    getMultipleAccounts: { context, value: addresses.map(() => account) },
    getTokenAccountsByOwner: { context, value: [] },
    getProgramAccounts: [],
  };
  return Response.json({ jsonrpc: "2.0", id, result: results[method] });
}

/** Serve a local RPC and pass the environment that points every cluster at it. */
async function withRpc(
  respond: (request: RpcRequest) => Response | Promise<Response>,
  run: (env: Record<string, string | undefined>) => Promise<void>,
): Promise<void> {
  const server = Bun.serve({ port: 0, fetch: async (req) => respond(await req.json()) });
  const url = server.url.href;
  try {
    await run({
      ...process.env,
      SOLANA_MAINNET_RPC_URL: url,
      SOLANA_DEVNET_RPC_URL: url,
      SOLANA_TESTNET_RPC_URL: url,
    });
  } finally {
    await server.stop(true);
  }
}

/**
 * Process-level behavior of the real CLI, spawned as a child. These tests
 * exist because shutdown wiring (SIGINT vs keypress) only exists across the
 * process boundary — unit tests can't see a hung event loop.
 */
describe("cli process", () => {
  test(
    "SIGINT stops the process promptly with a clean exit",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "cli-test-"));
      try {
        const scanned = Promise.withResolvers<string>();
        const decoder = new TextDecoder();
        let screen = "";
        // A real pseudo-terminal: with piped stdout the CLI prints JSON instead.
        const proc = Bun.spawn(["bun", "run", "src/cli.tsx", dir], {
          terminal: {
            cols: 120,
            rows: 30,
            data: (_terminal, chunk) => {
              screen += decoder.decode(chunk, { stream: true });
              if (screen.includes("no keypairs found")) {
                scanned.resolve("scanned");
              }
            },
          },
        });

        // Signal only once the TUI is up and the (empty-root) scan has finished.
        // The process must still be alive at this point — if it exited early,
        // the assertions below would pass for the wrong reason.
        expect(await Promise.race([scanned.promise, Bun.sleep(STARTUP_MS)])).toBe("scanned");
        expect(proc.exitCode).toBeNull();

        proc.kill("SIGINT");
        const code = await Promise.race([
          proc.exited,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
        ]);
        if (code === null) {
          proc.kill();
        }
        expect(code).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "piped output is plain JSON and the process exits on its own",
    async () => {
      await withRpc(answer, async (env) => {
        await withTempFile(JSON.stringify(KNOWN_GOOD), async (path) => {
          const proc = Bun.spawn(["bun", "run", "src/cli.tsx", dirname(path)], {
            env,
            stdio: ["ignore", "pipe", "pipe"],
          });
          const stdout = await new Response(proc.stdout).text();

          expect(await proc.exited).toBe(0);
          expect(JSON.parse(stdout)).toMatchObject({
            wallets: [
              {
                paths: [expect.stringContaining("keypair.json")],
                lamports: { mainnet: 5, devnet: 5, testnet: 5 },
                tokens: [],
                programs: [],
                buffers: [],
              },
            ],
            programKeypairs: [],
          });
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "a failed lookup is reported in the JSON and the exit code",
    async () => {
      const refuseTokens = (request: RpcRequest): Response =>
        request.method === "getTokenAccountsByOwner"
          ? new Response("forbidden", { status: 403 })
          : answer(request);
      await withRpc(refuseTokens, async (env) => {
        await withTempFile(JSON.stringify(KNOWN_GOOD), async (path) => {
          const proc = Bun.spawn(["bun", "run", "src/cli.tsx", dirname(path)], {
            env,
            stdio: ["ignore", "pipe", "pipe"],
          });
          const stdout = await new Response(proc.stdout).text();

          expect(await proc.exited).toBe(1);
          expect(JSON.parse(stdout)).toMatchObject({
            wallets: [{ lamports: { mainnet: 5 }, tokens: { error: expect.any(String) } }],
          });
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "q quits promptly while requests are stalled",
    async () => {
      const firstRequest = Promise.withResolvers<string>();
      const stall = (): Promise<Response> => {
        firstRequest.resolve("received");
        return new Promise(() => {});
      };
      await withRpc(stall, async (env) => {
        await withTempFile(JSON.stringify(KNOWN_GOOD), async (path) => {
          const proc = Bun.spawn(["bun", "run", "src/cli.tsx", dirname(path)], {
            env,
            terminal: { cols: 120, rows: 30 },
          });
          try {
            expect(await Promise.race([firstRequest.promise, Bun.sleep(STARTUP_MS)])).toBe(
              "received",
            );
            proc.terminal?.write("q");
            expect(await Promise.race([proc.exited, Bun.sleep(3_000)])).toBe(0);
          } finally {
            proc.kill();
          }
        });
      });
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "exits non-zero when every explicit root is inaccessible",
    async () => {
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "/definitely/not/a/real/path-xyz"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const code = await proc.exited;
      const stderr = await new Response(proc.stderr).text();

      expect(code).toBe(1);
      expect(stderr).toContain("/definitely/not/a/real/path-xyz");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "invalid --networks fails cleanly: stderr message, exit 1, no stack trace",
    async () => {
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "--networks", "foo"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const code = await proc.exited;
      const stderr = await new Response(proc.stderr).text();

      expect(code).toBe(1);
      expect(stderr).toContain("unknown cluster: foo");
      expect(stderr).not.toContain("at parseClusters");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "rejects API keys on the command line without echoing the value",
    async () => {
      const secret = "fake-secret-do-not-use";
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "--helius-key", secret], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const code = await proc.exited;
      const stderr = await new Response(proc.stderr).text();

      expect(code).toBe(1);
      expect(stderr).toContain("helius-key");
      expect(stderr).not.toContain(secret);
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "help directs authenticated endpoints to environment variables",
    async () => {
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "--help"], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      const code = await proc.exited;
      const stdout = await new Response(proc.stdout).text();

      expect(code).toBe(0);
      expect(stdout).toContain("HELIUS_API_KEY");
      expect(stdout).toContain("SOLANA_MAINNET_RPC_URL");
      expect(stdout).not.toContain("--helius-key");
    },
    TEST_TIMEOUT_MS,
  );

  test(
    "invalid RPC environment fails before starting the TUI",
    async () => {
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx"], {
        env: { ...process.env, SOLANA_MAINNET_RPC_URL: "not-a-url" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const code = await proc.exited;
      const stderr = await new Response(proc.stderr).text();

      expect(code).toBe(1);
      expect(stderr).toContain("SOLANA_MAINNET_RPC_URL must be a valid HTTP(S) URL");
      expect(stderr).not.toContain("at validateRpcUrl");
    },
    TEST_TIMEOUT_MS,
  );
});
