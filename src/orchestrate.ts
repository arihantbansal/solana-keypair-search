import type { Address } from "@solana/kit";
import type { ParsedKeypair } from "./scan/parseKeypair.ts";
import { runScan } from "./scan/runScan.ts";
import { ALL_CLUSTERS, type Cluster, type RpcClients } from "./rpc/clients.ts";
import { fetchAccountSnapshots } from "./rpc/balances.ts";
import {
  createProgramAddressResolver,
  createProgramRequestScheduler,
  fetchBuffersByAuthority,
  fetchProgramsByAuthority,
} from "./rpc/programs.ts";
import type { ProgramAddressResolver, ProgramRequestScheduler } from "./rpc/programs.ts";
import { PROGRAM_OWNERS } from "./rpc/constants.ts";
import { useAppStore } from "./state/store.ts";
import type { LoadState } from "./state/types.ts";

/** Max addresses processed per RPC fan-out batch. */
const FLUSH_BATCH_SIZE = 50;
/** Concurrent rows feeding the shared, rate-limited program request scheduler. */
const PROGRAM_QUERY_CONCURRENCY = 4;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "rpc error";
}

/**
 * Orchestrate the scan → balances → programs/buffers pipeline.
 *
 * Concurrency model: a single `flushInFlight` promise serializes all flush
 * operations. New keypairs accumulate in `pendingAddresses` while a flush is
 * running, and the next flush picks them up after the current one finishes.
 * This eliminates the timer + eager-flush race in the original implementation
 * and provides natural backpressure: scan throughput auto-limits to RPC speed.
 */
export async function runPipeline(opts: {
  readonly roots: readonly string[];
  readonly clients: RpcClients;
  readonly clustersEnabled: ReadonlySet<Cluster>;
  readonly canQueryPrograms: boolean;
  readonly signal: AbortSignal;
}): Promise<void> {
  const { actions } = useAppStore.getState();

  const pendingAddresses: Address[] = [];
  const seenAddresses = new Set<Address>();
  let flushInFlight: Promise<void> | null = null;

  // Pre-compute the clusters we'll never query so onKeypair can mark their
  // cells `skipped` immediately — a cell no RPC will ever fill must not sit
  // in `pending` (rendered as `···`) for the whole scan.
  const disabledClusters: readonly Cluster[] = ALL_CLUSTERS.filter(
    (c) => !opts.clustersEnabled.has(c),
  );

  // Program/buffer queries are a mainnet-only feature: `canQueryPrograms`
  // describes the mainnet endpoint, and `--networks` must be honored — a
  // user who disables mainnet must not have their address inventory sent to
  // a mainnet RPC anyway.
  const programsEnabled = opts.canQueryPrograms && opts.clustersEnabled.has("mainnet");
  const scheduleProgramRequest = createProgramRequestScheduler(opts.signal);
  const resolveProgramAddress = createProgramAddressResolver(
    opts.clients.mainnet,
    scheduleProgramRequest,
    opts.signal,
  );
  // Name the actual blocker first: with mainnet disabled, no API key would
  // change anything — the Helius hint would send the user on a wrong errand.
  const programsSkipReason = opts.clustersEnabled.has("mainnet")
    ? "set HELIUS_API_KEY to enable"
    : "mainnet disabled";

  const flushOnce = async (): Promise<void> => {
    if (opts.signal.aborted || pendingAddresses.length === 0) {
      return;
    }
    const batch = pendingAddresses.splice(0, FLUSH_BATCH_SIZE);
    await Promise.all(
      [...opts.clustersEnabled].map((cluster) =>
        fetchClusterBalances(opts.clients, cluster, batch, opts.signal),
      ),
    );
    if (programsEnabled && !opts.signal.aborted) {
      await fetchProgramsForBatch(
        opts.clients,
        batch,
        resolveProgramAddress,
        scheduleProgramRequest,
        opts.signal,
      );
    }
  };

  const triggerFlush = (): void => {
    if (flushInFlight !== null || opts.signal.aborted) {
      return;
    }
    flushInFlight = (async (): Promise<void> => {
      // Drain in a loop so a flush that completes while new addresses
      // arrived during it picks them up immediately.
      while (!opts.signal.aborted && pendingAddresses.length > 0) {
        await flushOnce();
      }
    })().finally(() => {
      flushInFlight = null;
    });
  };

  const onKeypair = (kp: ParsedKeypair): void => {
    actions.addOrMergeKeypair(kp.address, kp.path);
    if (seenAddresses.has(kp.address)) {
      return;
    }
    seenAddresses.add(kp.address);

    // Mark cells we'll never query so the UI never shows them as loading;
    // the user watches the table while the scan runs, and stale `···` cells
    // are misleading.
    for (const cluster of disabledClusters) {
      actions.setBalance(kp.address, cluster, {
        status: "skipped",
        reason: `${cluster} disabled`,
      });
    }
    if (!programsEnabled) {
      actions.setPrograms(kp.address, { status: "skipped", reason: programsSkipReason });
      actions.setBuffers(kp.address, { status: "skipped", reason: programsSkipReason });
    }

    pendingAddresses.push(kp.address);
    triggerFlush();
  };

  await runScan(
    opts.roots,
    {
      onKeypair,
      onProgress: (p) => actions.setScanProgress(p),
    },
    opts.signal,
  );

  // Every keypair that arrived during the scan already called `triggerFlush`.
  // If a flush is still in flight, its drain loop will pick up everything
  // that's still pending. We just need to wait for it to finish.
  if (flushInFlight !== null) {
    await flushInFlight;
  }
}

async function fetchClusterBalances(
  clients: RpcClients,
  cluster: Cluster,
  addresses: readonly Address[],
  signal: AbortSignal,
): Promise<void> {
  const { actions } = useAppStore.getState();
  const rpc = clients[cluster];
  try {
    const snapshots = await fetchAccountSnapshots(rpc, addresses, signal);
    for (const addr of addresses) {
      const snap = snapshots.get(addr);
      if (!snap) {
        continue;
      }
      actions.setBalance(addr, cluster, {
        status: "loaded",
        value: snap.lamports,
      });
      // Any selected cluster can reveal that a keypair address is itself a
      // deployed program account; those are not wallet keypairs.
      if (PROGRAM_OWNERS.has(snap.owner)) {
        actions.markProgramKeypair(addr);
      }
    }
  } catch (err) {
    // Aborted on quit: leave cells pending rather than recording a
    // user-requested stop as a failure.
    if (signal.aborted) {
      return;
    }
    const message = errorMessage(err);
    for (const addr of addresses) {
      actions.setBalance(addr, cluster, { status: "error", message });
    }
  }
}

async function fetchProgramsForBatch(
  clients: RpcClients,
  addresses: readonly Address[],
  resolveProgramAddress: ProgramAddressResolver,
  scheduleProgramRequest: ProgramRequestScheduler,
  signal: AbortSignal,
): Promise<void> {
  const { actions } = useAppStore.getState();

  // Run one cell's query and record the outcome. An abort mid-query leaves
  // the cell pending — a user-requested stop is not a failure.
  const settleQuery = async <T>(
    query: () => Promise<T>,
    apply: (state: LoadState<T>) => void,
  ): Promise<void> => {
    try {
      apply({ status: "loaded", value: await query() });
    } catch (err) {
      if (signal.aborted) {
        return;
      }
      apply({ status: "error", message: errorMessage(err) });
    }
  };

  let cursor = 0;
  const next = async (): Promise<void> => {
    while (!signal.aborted && cursor < addresses.length) {
      const i = cursor++;
      const addr = addresses[i];
      if (!addr) {
        continue;
      }
      await Promise.all([
        settleQuery(
          () =>
            fetchProgramsByAuthority(
              clients.mainnet,
              addr,
              resolveProgramAddress,
              scheduleProgramRequest,
              signal,
            ),
          (state) => actions.setPrograms(addr, state),
        ),
        settleQuery(
          () => fetchBuffersByAuthority(clients.mainnet, addr, scheduleProgramRequest, signal),
          (state) => actions.setBuffers(addr, state),
        ),
      ]);
    }
  };
  await Promise.all(Array.from({ length: PROGRAM_QUERY_CONCURRENCY }, () => next()));
}
