import React, { useEffect, useRef } from "react";
import type { ScrollBoxRenderable } from "@opentui/core";
import { useAppStore, selectVisibleRows, bufferRent } from "../state/store.ts";
import type { RowState } from "../state/types.ts";
import { formatBalanceCell, formatCountCell, shortAddress } from "./format.ts";

/**
 * Multi-selectable list of discovered keypairs.
 *
 * OpenTUI's <select> is single-select only, so rows are rendered manually
 * inside a <scrollbox>. Cursor and selection are anchored to addresses (not
 * indices) so the visual cursor stays glued to the row it's on across
 * sort/visibility changes.
 *
 * The scrollbox is intentionally NOT focused — focusing it would steal arrow
 * keys for its own scrolling and conflict with the global cursor handler in
 * App.tsx. Instead, we drive scrolling via `scrollChildIntoView` whenever
 * the cursor moves to a new row, mirroring `Element.scrollIntoView({ block:
 * "nearest" })` from CSSOM.
 */
export function KeypairList({
  compact = false,
  narrow = false,
}: {
  /** Drop the devnet/testnet columns — narrow terminals keep the money columns. */
  readonly compact?: boolean;
  /** Keep only essential columns at the 40-column minimum. */
  readonly narrow?: boolean;
}): React.ReactNode {
  const rows = useAppStore(selectVisibleRows);
  const cursorAddress = useAppStore((s) => s.cursorAddress);
  const selection = useAppStore((s) => s.selection);
  const focusRegion = useAppStore((s) => s.focusRegion);
  const sortKey = useAppStore((s) => s.sortKey);
  const sortDescending = useAppStore((s) => s.sortDescending);
  const scanDone = useAppStore((s) => s.scan.done);

  const scrollRef = useRef<ScrollBoxRenderable>(null);
  useEffect(() => {
    if (cursorAddress !== null) {
      scrollRef.current?.scrollChildIntoView(cursorAddress);
    }
  }, [cursorAddress]);

  const sortIndicator = sortDescending ? "↓" : "↑";
  const headerLabel = (key: string, label: string): string =>
    sortKey === key ? `${label}${sortIndicator}` : label;

  return (
    <box
      flexDirection="column"
      flexGrow={1}
      border
      focusable
      focused={focusRegion === "list"}
      borderColor="#444444"
      focusedBorderColor="#5599ff"
      title=" keypairs "
      paddingLeft={1}
      paddingRight={1}
    >
      <box flexDirection="row" height={1}>
        <text>{padCell(headerLabel("address", "  addr"), 17)}</text>
        <text>{padCell(headerLabel("mainnet", "mainnet"), 11)}</text>
        {narrow ? null : <text>{padCell(headerLabel("tokens", "tokens"), 8)}</text>}
        {compact ? null : <text>{padCell(headerLabel("devnet", "devnet"), 10)}</text>}
        {compact ? null : <text>{padCell(headerLabel("testnet", "testnet"), 10)}</text>}
        {narrow ? null : <text>{padCell(headerLabel("programs", "prog"), 6)}</text>}
        <text>{padCell(headerLabel("buffers", "rent"), 8)}</text>
      </box>
      <box height={1}>
        <text>{"─".repeat(narrow ? 36 : compact ? 50 : 70)}</text>
      </box>
      {rows.length === 0 ? (
        <box paddingTop={1}>
          <text>{scanDone ? "no keypairs found" : "searching for keypairs…"}</text>
        </box>
      ) : (
        <scrollbox ref={scrollRef} flexGrow={1}>
          {rows.map((row) => (
            <Row
              key={row.address}
              row={row}
              isCursor={row.address === cursorAddress && focusRegion === "list"}
              isSelected={selection.has(row.address)}
              compact={compact}
              narrow={narrow}
            />
          ))}
        </scrollbox>
      )}
    </box>
  );
}

interface RowProps {
  readonly row: RowState;
  readonly isCursor: boolean;
  readonly isSelected: boolean;
  readonly compact: boolean;
  readonly narrow: boolean;
}

/**
 * Memoized so the per-cell store mutations from the RPC pipeline only re-render
 * the *one* row whose data actually changed. The store builds a fresh row
 * object only for the address being mutated and threads existing references
 * through the rest of the map, so React.memo's shallow comparison correctly
 * skips every untouched row.
 */
const Row = React.memo(function Row({
  row,
  isCursor,
  isSelected,
  compact,
  narrow,
}: RowProps): React.ReactNode {
  const checkbox = isSelected ? "[x]" : "[ ]";
  const cursorMarker = isCursor ? "▸" : " ";
  const cursorBoxProps = isCursor ? { backgroundColor: "#22334d" } : undefined;
  const cursorTextProps = isCursor ? { fg: "#ffffff" } : undefined;

  // The id is what `scrollChildIntoView(cursorAddress)` looks up.
  return (
    <box id={row.address} flexDirection="row" height={1} {...cursorBoxProps}>
      <text {...cursorTextProps}>{cursorMarker} </text>
      <text {...cursorTextProps}>{checkbox} </text>
      <text {...cursorTextProps}>{padCell(shortAddress(row.address), 11)}</text>
      <text {...cursorTextProps}>{padCell(formatBalanceCell(row.balances.mainnet), 11)}</text>
      {narrow ? null : <text {...cursorTextProps}>{padCell(formatCountCell(row.tokens), 8)}</text>}
      {compact ? null : (
        <text {...cursorTextProps}>{padCell(formatBalanceCell(row.balances.devnet), 10)}</text>
      )}
      {compact ? null : (
        <text {...cursorTextProps}>{padCell(formatBalanceCell(row.balances.testnet), 10)}</text>
      )}
      {narrow ? null : (
        <text {...cursorTextProps}>{padCell(formatCountCell(row.programs), 6)}</text>
      )}
      <text {...cursorTextProps}>{padCell(formatBalanceCell(bufferRent(row.buffers)), 8)}</text>
    </box>
  );
});

function padCell(text: string, width: number): string {
  if (text.length >= width) {
    return text.slice(0, width);
  }
  return text + " ".repeat(width - text.length);
}
