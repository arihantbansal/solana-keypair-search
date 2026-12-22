import { isProgramKeypair, type AppState } from "./state/store.ts";
import type { LoadState } from "./state/types.ts";

/** Loaded values as-is, failures as `{ error }`, and lookups we never ran as null. */
function cell<T>(state: LoadState<T>): T | { readonly error: string } | null {
  switch (state.status) {
    case "loaded":
      return state.value;
    case "error":
      return { error: state.message };
    case "pending":
    case "skipped":
      return null;
  }
}

/** Render the finished scan as JSON for scripts. All lamport amounts are integers. */
export function renderJsonReport(state: AppState): string {
  const rows = [...state.rows.values()];
  const report = {
    wallets: rows
      .filter((row) => !isProgramKeypair(row))
      .map((row) => ({
        address: row.address,
        paths: row.paths,
        lamports: {
          mainnet: cell(row.balances.mainnet),
          devnet: cell(row.balances.devnet),
          testnet: cell(row.balances.testnet),
        },
        tokens: cell(row.tokens),
        programs: cell(row.programs),
        buffers: cell(row.buffers),
      })),
    programKeypairs: rows
      .filter(isProgramKeypair)
      .map((row) => ({ address: row.address, paths: row.paths })),
  };
  return JSON.stringify(
    report,
    (_key, value: unknown) => (typeof value === "bigint" ? Number(value) : value),
    2,
  );
}
