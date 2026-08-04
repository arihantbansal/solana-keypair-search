import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { createCliRenderer, type CliRenderer } from "@opentui/core";
import { createRoot } from "@opentui/react";
import { App } from "./ui/App.tsx";
import { useAppStore } from "./state/store.ts";
import { createClients, resolveEndpoints } from "./rpc/clients.ts";
import type { Cluster } from "./rpc/clients.ts";
import { parseClusters } from "./rpc/clusters.ts";
import { findInaccessibleRoots } from "./scan/walker.ts";
import { runPipeline } from "./orchestrate.ts";

interface CliOptions {
  readonly roots: readonly string[];
  /** True when the user named roots positionally (vs the default set). */
  readonly explicitRoots: boolean;
  readonly heliusKey: string | undefined;
  readonly clusters: ReadonlySet<Cluster>;
  readonly mainnetUrl: string | undefined;
  readonly devnetUrl: string | undefined;
  readonly testnetUrl: string | undefined;
}

function parseCliOptions(): CliOptions {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      "helius-key": { type: "string" },
      "mainnet-url": { type: "string" },
      "devnet-url": { type: "string" },
      "testnet-url": { type: "string" },
      networks: { type: "string" },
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

  const heliusKey = values["helius-key"] ?? process.env["HELIUS_API_KEY"];

  const clusters = parseClusters(values.networks);

  return {
    roots,
    explicitRoots: positionals.length > 0,
    heliusKey,
    clusters,
    mainnetUrl: values["mainnet-url"],
    devnetUrl: values["devnet-url"],
    testnetUrl: values["testnet-url"],
  };
}

function printHelp(): void {
  process.stdout.write(`solana-keypair-search

USAGE:
  solana-keypair-search [ROOT...] [OPTIONS]

ARGS:
  ROOT                   Directories to scan. Defaults to ~/.config/solana + cwd.

OPTIONS:
  --helius-key <KEY>     Helius API key (enables programs/buffers query).
                         Can also be set via HELIUS_API_KEY env var.
  --networks <LIST>      Comma-separated list of networks to query.
                         Choices: mainnet, devnet, testnet. Default: all.
                         Program/buffer queries run on mainnet only and are
                         skipped when mainnet is not listed.
  --mainnet-url <URL>    Override the mainnet RPC endpoint.
  --devnet-url <URL>     Override the devnet RPC endpoint.
  --testnet-url <URL>    Override the testnet RPC endpoint.
  -h, --help             Print this help.

KEYS:
  ↑ ↓                   move cursor
  space                 toggle selection
  enter                 copy selected addresses to clipboard (OSC 52)
  esc                   clear selection
  tab                   switch focus between list and detail
  1-6                   sort by column (address/mainnet/devnet/testnet/programs/buffers)
  q / ctrl-c            quit
`);
}

async function main(): Promise<void> {
  // parseArgs/parseClusters throw on bad input. Caught here, before anything
  // async starts: an uncaught throw inside an async main becomes an
  // unhandled rejection, which prints a stack trace and exits with code 0.
  let options: CliOptions;
  try {
    options = parseCliOptions();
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

  const { endpoints, canQueryPrograms } = resolveEndpoints({
    heliusApiKey: options.heliusKey,
    mainnetUrl: options.mainnetUrl,
    devnetUrl: options.devnetUrl,
    testnetUrl: options.testnetUrl,
  });
  const clients = createClients(endpoints);

  // Program queries are mainnet-only (see runPipeline); the status bar must
  // reflect the effective capability, not just endpoint permissiveness.
  const programsEnabled = canQueryPrograms && options.clusters.has("mainnet");

  // Seed the store with what we know before any data arrives.
  useAppStore.getState().actions.initRpcStatus({
    canQueryPrograms: programsEnabled,
    clustersEnabled: options.clusters,
  });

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
    // exitOnCtrlC: false — ctrl-c is handled as a keypress in App so every
    // quit path goes through shutdown above.
    renderer = await createCliRenderer({ exitOnCtrlC: false });
    createRoot(renderer).render(<App onQuit={shutdown} />);

    // Pipeline runs alongside the UI; we await it so any rejection becomes
    // a real error path with proper terminal cleanup, instead of an
    // unhandled promise rejection that crashes on top of a live TUI.
    await runPipeline({
      roots: options.roots,
      clients,
      clustersEnabled: options.clusters,
      canQueryPrograms,
      signal: quit.signal,
    });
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

void main();
