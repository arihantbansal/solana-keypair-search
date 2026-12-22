import React from "react";
import type { Lamports } from "@solana/kit";
import { useAppStore, selectCursorRow, bufferRent } from "../state/store.ts";
import type { LoadState, RowState } from "../state/types.ts";
import { formatBalanceCell, formatSol } from "./format.ts";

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

  return (
    <box
      flexDirection="column"
      width={fill ? "100%" : 42}
      border
      borderColor={focusRegion === "detail" ? "#5599ff" : "#444444"}
      title=" detail "
      paddingLeft={1}
      paddingRight={1}
    >
      <scrollbox flexGrow={1} focused={focusRegion === "detail"}>
        {row ? <RowDetail row={row} /> : <text>no selection</text>}
      </scrollbox>
    </box>
  );
}

function RowDetail({ row }: { readonly row: RowState }): React.ReactNode {
  return (
    <box flexDirection="column">
      <text>{row.address}</text>
      <Spacer />

      <text>files</text>
      {row.paths.map((path) => (
        <text key={path} wrapMode="char">
          • {path}
        </text>
      ))}

      <Spacer />
      <text>balances</text>
      <BalanceLine label="mainnet" state={row.balances.mainnet} />
      <BalanceLine label=" devnet" state={row.balances.devnet} />
      <BalanceLine label="testnet" state={row.balances.testnet} />

      <Spacer />
      <text>tokens</text>
      <RecordListView
        state={row.tokens}
        itemKey={(t) => t.tokenAccount}
        renderItem={(t) => [t.mint, t.amount]}
      />

      <Spacer />
      <text>programs</text>
      <RecordListView
        state={row.programs}
        itemKey={(p) => p.programDataAddress}
        renderItem={(p) =>
          p.programAddress === null
            ? ["unresolved", `data ${p.programDataAddress}`, `${formatSol(p.lamports)} ◎ locked`]
            : [p.programAddress, `${formatSol(p.lamports)} ◎ locked`]
        }
      />

      <Spacer />
      <text>buffers</text>
      <RecordListView
        state={row.buffers}
        itemKey={(b) => b.bufferAddress}
        renderItem={(b) => [b.bufferAddress, `${formatSol(b.lamports)} ◎`]}
      />

      <Spacer />
      <text fg="#dddd55">reclaimable: {formatBalanceCell(bufferRent(row.buffers))} ◎</text>
    </box>
  );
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
      <text>{label} </text>
      <text>{formatBalanceCell(state)} ◎</text>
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
  readonly renderItem: (item: T) => readonly string[];
}): React.ReactNode {
  switch (state.status) {
    case "pending":
      return <text>loading…</text>;
    case "skipped":
      return <text>{state.reason}</text>;
    case "error":
      return <text fg="#dd5555">error: {state.message}</text>;
    case "loaded":
      if (state.value.length === 0) {
        return <text fg="#666666">none</text>;
      }
      return (
        <box flexDirection="column">
          {state.value.map((item) => {
            const key = itemKey(item);
            return (
              <box key={key} flexDirection="column">
                {renderItem(item).map((line, index) => (
                  <text key={`${key}:${index}`} wrapMode="char">
                    {index === 0 ? "• " : "  "}
                    {line}
                  </text>
                ))}
              </box>
            );
          })}
        </box>
      );
  }
}
