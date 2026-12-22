import type { Address } from "@solana/kit";
import type { ParsedKeypair } from "./scan/parseKeypair.ts";
import { runScan } from "./scan/runScan.ts";
import { ALL_CLUSTERS, type Cluster, type RpcClients } from "./rpc/clients.ts";
import { fetchAccountSnapshots } from "./rpc/balances.ts";
import {
  createProgramAddressResolver,
  fetchBuffersByAuthority,
  fetchProgramsByAuthority,
} from "./rpc/programs.ts";
import { PROGRAM_OWNERS } from "./rpc/constants.ts";
import { createRequestScheduler, type RequestScheduler } from "./rpc/scheduler.ts";
import { fetchTokensByOwner } from "./rpc/tokens.ts";
import { useAppStore } from "./state/store.ts";
import type { LoadState } from "./state/types.ts";

/** Max addresses per balance request round. */
const FLUSH_BATCH_SIZE = 50;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "rpc error";
}

/**
 * Orchestrate the scan → balances → tokens/programs/buffers pipeline.
 *
 * Balances are batched and serialized through `flushInFlight`: keypairs found
 * during a flush are picked up by the next one. The per-wallet lookups are far
 * slower on rate-limited endpoints, so they queue separately and never hold up
 * the balances of wallets found later.
 */
export async function runPipeline(opts: {
  readonly roots: readonly string[];
  readonly clients: RpcClients;
  readonly clustersEnabled: ReadonlySet<Cluster>;
  readonly signal: AbortSignal;
}): Promise<void> {
  const { actions } = useAppStore.getState();
  const { mainnet } = opts.clients;

  const pendingAddresses: Address[] = [];
  const seenAddresses = new Set<Address>();
  const walletLookups: Promise<void>[] = [];
  let flushInFlight: Promise<void> | null = null;

  const disabledClusters = ALL_CLUSTERS.filter((c) => !opts.clustersEnabled.has(c));
  // Token, program, and buffer lookups are mainnet-only, and `--networks` must
  // be honored: a user who excludes mainnet must not have their addresses sent
  // to a mainnet RPC anyway.
  const mainnetEnabled = opts.clustersEnabled.has("mainnet");

  const balanceSchedulers: Readonly<Record<Cluster, RequestScheduler>> = {
    mainnet: createRequestScheduler(opts.signal),
    devnet: createRequestScheduler(opts.signal),
    testnet: createRequestScheduler(opts.signal),
  };
  const scheduleToken = createRequestScheduler(opts.signal);
  const scheduleLoader = createRequestScheduler(opts.signal);
  const resolveProgramAddress = createProgramAddressResolver(mainnet, scheduleLoader);

  /** Record a query's outcome. Quitting leaves the cell pending: it is not a failure. */
  const settle = async <T>(
    query: Promise<T>,
    apply: (state: LoadState<T>) => void,
  ): Promise<void> => {
    try {
      apply({ status: "loaded", value: await query });
    } catch (err) {
      if (!opts.signal.aborted) {
        apply({ status: "error", message: errorMessage(err) });
      }
    }
  };

  const lookUpWallet = async (address: Address): Promise<void> => {
    await Promise.all([
      settle(fetchTokensByOwner(mainnet, address, scheduleToken), (state) =>
        actions.setTokens(address, state),
      ),
      settle(
        fetchProgramsByAuthority(mainnet, address, resolveProgramAddress, scheduleLoader),
        (state) => actions.setPrograms(address, state),
      ),
      settle(fetchBuffersByAuthority(mainnet, address, scheduleLoader), (state) =>
        actions.setBuffers(address, state),
      ),
    ]);
  };

  const flushBalances = async (): Promise<void> => {
    while (!opts.signal.aborted && pendingAddresses.length > 0) {
      const batch = pendingAddresses.splice(0, FLUSH_BATCH_SIZE);
      await Promise.all(
        [...opts.clustersEnabled].map((cluster) =>
          fetchClusterBalances(
            opts.clients,
            cluster,
            batch,
            balanceSchedulers[cluster],
            opts.signal,
          ),
        ),
      );
      if (!mainnetEnabled || opts.signal.aborted) {
        continue;
      }
      const { rows } = useAppStore.getState();
      for (const address of batch) {
        // Program keypairs are hidden, so don't spend rate limit on them.
        if (!rows.get(address)?.isProgramKeypair) {
          walletLookups.push(lookUpWallet(address));
        }
      }
    }
    // Cleared in the same tick as the loop's last check. Clearing it later (in a
    // `finally`) would strand a keypair that arrives in between.
    flushInFlight = null;
  };

  const onKeypair = (kp: ParsedKeypair): void => {
    actions.addOrMergeKeypair(kp.address, kp.path);
    if (seenAddresses.has(kp.address)) {
      return;
    }
    seenAddresses.add(kp.address);

    // Mark cells we'll never query up front so they never show as loading.
    for (const cluster of disabledClusters) {
      actions.setBalance(kp.address, cluster, {
        status: "skipped",
        reason: `${cluster} disabled`,
      });
    }
    if (!mainnetEnabled) {
      const skipped = { status: "skipped", reason: "mainnet disabled" } as const;
      actions.setTokens(kp.address, skipped);
      actions.setPrograms(kp.address, skipped);
      actions.setBuffers(kp.address, skipped);
    }

    pendingAddresses.push(kp.address);
    flushInFlight ??= flushBalances();
  };

  await runScan(
    opts.roots,
    {
      onKeypair,
      onProgress: (p) => actions.setScanProgress(p),
    },
    opts.signal,
  );

  // The scan is over, so no new flush can start and no lookup can be added
  // once the current flush has drained.
  await flushInFlight;
  await Promise.all(walletLookups);
}

async function fetchClusterBalances(
  clients: RpcClients,
  cluster: Cluster,
  addresses: readonly Address[],
  schedule: RequestScheduler,
  signal: AbortSignal,
): Promise<void> {
  const { actions } = useAppStore.getState();
  try {
    const snapshots = await fetchAccountSnapshots(clients[cluster], addresses, schedule);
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
