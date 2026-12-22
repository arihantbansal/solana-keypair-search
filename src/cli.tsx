import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { createCliRenderer, type CliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./ui/App.tsx";
import { hasFailedLookup, selectVisibleRows, useAppStore } from "./state/store.ts";
import { createClients, resolveEndpoints } from "./rpc/clients.ts";
import type { Cluster, RpcEndpoints } from "./rpc/clients.ts";
import { parseClusters } from "./rpc/clusters.ts";
import { findInaccessibleRoots } from "./scan/walker.ts";
import { runPipeline } from "./orchestrate.ts";
import { renderJsonReport } from "./report.ts";

interface CliOptions {
  readonly roots: readonly string[];
  /** True when the user named roots positionally (vs the default set). */
  readonly explicitRoots: boolean;
  readonly heliusKey: string | undefined;
  readonly clusters: ReadonlySet<Cluster>;
  /** Print JSON and exit instead of opening the TUI. */
  readonly json: boolean;
  readonly mainnetUrl: string | undefined;
  readonly devnetUrl: string | undefined;
  readonly testnetUrl: string | undefined;
}

function parseCliOptions(): CliOptions {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      networks: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  if (values.help) {
    printHelp();
    process.exit(0);
  }

  // Explicit roots are truly explicit: passing any ROOT replaces the default
  // set instead of adding to it, so a targeted scan never touches
  // ~/.config/solana unless the user asks for it.
  const roots =
    positionals.length > 0
      ? Array.from(new Set(positionals))
      : [join(homedir(), ".config", "solana"), process.cwd()];

  const clusters = parseClusters(values.networks);

  return {
    roots,
    explicitRoots: positionals.length > 0,
    heliusKey: process.env["HELIUS_API_KEY"],
    clusters,
    // Without a terminal the TUI would emit escape codes and never exit.
    json: values.json === true || !process.stdout.isTTY,
    mainnetUrl: process.env["SOLANA_MAINNET_RPC_URL"],
    devnetUrl: process.env["SOLANA_DEVNET_RPC_URL"],
    testnetUrl: process.env["SOLANA_TESTNET_RPC_URL"],
  };
}

function printHelp(): void {
  process.stdout.write(`solana-keypair-search

USAGE:
  solana-keypair-search [ROOT...] [OPTIONS]

ARGS:
  ROOT                   Directories to scan. Defaults to ~/.config/solana + cwd.

OPTIONS:
  --networks <LIST>      Comma-separated list of networks to query.
                         Choices: mainnet, devnet, testnet. Default: all.
                         Token, program, and buffer lookups run on mainnet
                         only and are skipped when mainnet is not listed.
  --json                 Print results as JSON and exit. Implied when stdout is
                         not a terminal. Exits 1 if any lookup failed.
  -h, --help             Print this help.

ENVIRONMENT:
  HELIUS_API_KEY         Use Helius for mainnet. Faster than the public RPC.
  SOLANA_MAINNET_RPC_URL Authenticated or default mainnet RPC endpoint.
  SOLANA_DEVNET_RPC_URL  Authenticated or default devnet RPC endpoint.
  SOLANA_TESTNET_RPC_URL Authenticated or default testnet RPC endpoint.

KEYS:
  ↑ ↓                   move cursor
  space                 toggle selection
  enter                 copy selected addresses, or the cursor address
  f / p / b             copy current row's files / programs / buffers
  esc                   clear selection
  tab                   switch focus between list and detail
  1-7                   sort by address/mainnet/tokens/devnet/testnet/programs/buffer rent
  q / ctrl-c            quit
`);
}

async function main(): Promise<void> {
  // parseArgs/parseClusters throw on bad input. Caught here, before anything
  // async starts: an uncaught throw inside an async main becomes an
  // unhandled rejection, which prints a stack trace and exits with code 0.
  let options: CliOptions;
  let endpoints: RpcEndpoints;
  try {
    options = parseCliOptions();
    endpoints = resolveEndpoints({
      heliusApiKey: options.heliusKey,
      mainnetUrl: options.mainnetUrl,
      devnetUrl: options.devnetUrl,
      testnetUrl: options.testnetUrl,
    });
  } catch (err) {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
    return;
  }

  // Explicit roots are a promise: the user named them, so a typo must not
  // silently produce "0 keypairs". Warn per bad root; if none are usable,
  // fail before the TUI starts. Default roots skip this — a missing
  // ~/.config/solana on a fresh machine is normal.
  if (options.explicitRoots) {
    const bad = await findInaccessibleRoots(options.roots);
    for (const root of bad) {
      process.stderr.write(`warning: cannot access scan root: ${root}\n`);
    }
    if (bad.length === options.roots.length) {
      process.stderr.write("fatal: no accessible scan roots\n");
      process.exitCode = 1;
      return;
    }
  }

  const clients = createClients(endpoints);

  // One shutdown path for every quit signal (q, ctrl-c keypress, SIGINT):
  // abort in-flight scan/RPC work, then destroy the renderer so the process
  // can actually exit. Aborting alone leaves a live renderer with no work —
  // an invisible, hung process. Both halves are idempotent.
  const quit = new AbortController();
  let renderer: CliRenderer | null = null;
  const shutdown = (): void => {
    quit.abort();
    renderer?.destroy();
  };
  process.once("SIGINT", shutdown);

  try {
    const pipeline = {
      roots: options.roots,
      clients,
      clustersEnabled: options.clusters,
      signal: quit.signal,
    };
    if (options.json) {
      await runPipeline(pipeline);
      if (quit.signal.aborted) {
        process.exitCode = 130;
        return;
      }
      printReport();
      return;
    }

    // exitOnCtrlC: false — ctrl-c is handled as a keypress in App so every
    // quit path goes through shutdown above.
    renderer = await createCliRenderer({ exitOnCtrlC: false });
    createRoot(renderer).render(<App onQuit={shutdown} />);

    // Pipeline runs alongside the UI; we await it so any rejection becomes
    // a real error path with proper terminal cleanup, instead of an
    // unhandled promise rejection that crashes on top of a live TUI.
    await runPipeline(pipeline);
  } catch (err) {
    // Restore the terminal before printing — without destroy(), the user is
    // left in alternate-screen + raw mode and the error is invisible.
    renderer?.destroy();
    // A failure after the user asked to quit is expected fallout (aborted
    // RPCs), not something to report.
    if (!quit.signal.aborted) {
      process.stderr.write(`fatal: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    }
  }
}

function printReport(): void {
  const state = useAppStore.getState();
  process.stdout.write(`${renderJsonReport(state)}\n`);
  const failed = selectVisibleRows(state).filter(hasFailedLookup).length;
  if (failed > 0) {
    process.stderr.write(`warning: some lookups failed for ${failed} wallet(s); see "error"\n`);
    process.exitCode = 1;
  }
}

void main();
