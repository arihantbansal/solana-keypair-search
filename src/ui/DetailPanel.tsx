import React from "react";
import type { Lamports } from "@solana/kit";
import { useAppStore, selectCursorRow, reclaimableTotal } from "../state/store.ts";
import type { LoadState, ReclaimableTotal, RowState } from "../state/types.ts";
import { formatBalanceCell, formatSol, shortAddress } from "./format.ts";

/**
 * Detail panel for the row currently under the cursor. Subscribes to the
 * cursor row identity-based — re-renders only when the cursor moves to a
 * different row OR when the focused row's data changes.
 *
 * Content lives in a scrollbox so long program/buffer lists stay reachable.
 * The scrollbox holds focus (not the outer box) when the detail region is
 * active: a focused scrollbox consumes arrow keys for scrolling, and App's
 * global handler ignores arrows unless the list is focused, so the two never
 * fight. Border highlight is driven directly from `focusRegion`.
 */
export function DetailPanel({
  fill = false,
}: {
  /** Grow to the full terminal width — single-pane mode below the split width. */
  readonly fill?: boolean;
}): React.ReactNode {
  const row = useAppStore(selectCursorRow);
  const focusRegion = useAppStore((s) => s.focusRegion);
  const fillProps = fill ? { flexGrow: 1 } : {};

  return (
    <box
      flexDirection="column"
      width={42}
      {...fillProps}
      border
      borderColor={focusRegion === "detail" ? "#5599ff" : "#444444"}
      title=" detail "
      paddingLeft={1}
      paddingRight={1}
    >
      <scrollbox flexGrow={1} focused={focusRegion === "detail"}>
        {row ? <RowDetail row={row} /> : <text fg="#666666">no selection</text>}
      </scrollbox>
    </box>
  );
}

function RowDetail({ row }: { readonly row: RowState }): React.ReactNode {
  return (
    <box flexDirection="column">
      <text fg="#ffffff">{row.address}</text>
      <text fg="#666666">
        {row.paths.length === 1 ? row.paths[0] : `${row.paths.length} files`}
      </text>
      <Spacer />

      <text fg="#888888">balances</text>
      <BalanceLine label="mainnet" state={row.balances.mainnet} />
      <BalanceLine label=" devnet" state={row.balances.devnet} />
      <BalanceLine label="testnet" state={row.balances.testnet} />

      <Spacer />
      <text fg="#888888">programs</text>
      <RecordListView
        state={row.programs}
        itemKey={(p) => p.programDataAddress}
        renderItem={(p) =>
          `${p.programAddress === null ? "unresolved" : shortAddress(p.programAddress)} ${formatSol(p.lamports)} ◎`
        }
      />

      <Spacer />
      <text fg="#888888">buffers</text>
      <RecordListView
        state={row.buffers}
        itemKey={(b) => b.bufferAddress}
        renderItem={(b) => `${shortAddress(b.bufferAddress)} ${formatSol(b.lamports)} ◎`}
      />

      <Spacer />
      <ReclaimableLine total={reclaimableTotal(row)} />
    </box>
  );
}

/**
 * The reclaimable total is only stated as a fact when both sources loaded.
 * A partial sum is marked as a lower bound; anything else admits we don't
 * know yet — a wrong "final" number is how rent gets left behind.
 */
function ReclaimableLine({ total }: { readonly total: ReclaimableTotal }): React.ReactNode {
  switch (total.status) {
    case "pending":
      return <text fg="#666666">reclaimable: loading…</text>;
    case "unavailable":
      return <text fg="#666666">reclaimable: —</text>;
    case "partial":
      return <text fg="#dddd55">reclaimable: ≥{formatSol(total.value)} ◎ (partial)</text>;
    case "complete":
      return <text fg="#dddd55">reclaimable: {formatSol(total.value)} ◎</text>;
  }
}

function BalanceLine({
  label,
  state,
}: {
  readonly label: string;
  readonly state: LoadState<Lamports>;
}): React.ReactNode {
  return (
    <box flexDirection="row">
      <text fg="#aaaaaa">{label} </text>
      <text fg="#dddddd">{formatBalanceCell(state)} ◎</text>
    </box>
  );
}

/** Vertical breathing room between detail sections. */
function Spacer(): React.ReactNode {
  return (
    <box height={1}>
      <text> </text>
    </box>
  );
}

/** One LoadState list renderer for both programs and buffers. */
function RecordListView<T>({
  state,
  itemKey,
  renderItem,
}: {
  readonly state: LoadState<readonly T[]>;
  readonly itemKey: (item: T) => string;
  readonly renderItem: (item: T) => string;
}): React.ReactNode {
  switch (state.status) {
    case "pending":
      return <text fg="#666666">loading…</text>;
    case "skipped":
      return <text fg="#666666">{state.reason}</text>;
    case "error":
      return <text fg="#dd5555">error: {state.message}</text>;
    case "loaded":
      if (state.value.length === 0) {
        return <text fg="#666666">none</text>;
      }
      return (
        <box flexDirection="column">
          {state.value.map((item) => (
            <text key={itemKey(item)} fg="#cccccc">
              • {renderItem(item)}
            </text>
          ))}
        </box>
      );
  }
}
