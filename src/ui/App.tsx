import React, { useEffect, useState } from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useAppStore } from "../state/store.ts";
import { StatusBar } from "./StatusBar.tsx";
import { HelpBar } from "./HelpBar.tsx";
import { KeypairList } from "./KeypairList.tsx";
import { DetailPanel } from "./DetailPanel.tsx";
import type { SortKey } from "../state/types.ts";

/** At or above this width, list and detail render side by side. */
const SPLIT_MIN_WIDTH = 120;
/** Below this width the list drops its devnet/testnet columns. */
const COMPACT_COLUMNS_WIDTH = 78;
/** Below this width the list keeps only address, mainnet, and reclaimable rent. */
const NARROW_COLUMNS_WIDTH = 58;
const MIN_TERMINAL_WIDTH = 40;
const MIN_TERMINAL_HEIGHT = 8;
const COPY_NOTICE_MS = 1_500;
const SORT_KEYS = [
  "address",
  "mainnet",
  "tokens",
  "devnet",
  "testnet",
  "programs",
  "buffers",
] as const satisfies readonly SortKey[];

/**
 * Root component. Owns the keyboard handler and the split-pane layout.
 *
 * Deliberately subscribes to the bare minimum: only `focusRegion`, since
 * that affects which pane gets the highlight border. The keyboard handler
 * reads cursor and selection imperatively via `getState()` so navigation
 * doesn't trigger an App re-render on every cursor move.
 *
 * Quit delegates to `onQuit` — the single shutdown path owned by cli.tsx,
 * which aborts the scan/RPC pipeline and destroys the renderer (never
 * process.exit, so OpenTUI restores the terminal first). The renderer is
 * constructed with `exitOnCtrlC: false` precisely so ctrl-c arrives here
 * as a keypress and shares this path instead of bypassing cancellation.
 *
 * Layout is responsive: at ≥120 columns list and detail sit side by side;
 * below that only the focused pane renders and tab swaps between them;
 * narrow layouts progressively remove secondary columns and shorten chrome.
 */
export function App({ onQuit }: { readonly onQuit: () => void }): React.ReactNode {
  const renderer = useRenderer();
  const focusRegion = useAppStore((s) => s.focusRegion);
  const actions = useAppStore((s) => s.actions);
  const { width, height } = useTerminalDimensions();
  const split = width >= SPLIT_MIN_WIDTH;
  const [copyNotice, setCopyNotice] = useState<string | null>(null);

  useEffect(() => {
    if (copyNotice === null) {
      return;
    }
    const timer = setTimeout(() => setCopyNotice(null), COPY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [copyNotice]);

  const copy = (values: readonly string[], label: string): void => {
    if (values.length === 0) {
      setCopyNotice(`nothing to copy: ${label}`);
      return;
    }
    const copied = renderer.copyToClipboardOSC52(values.join("\n"));
    setCopyNotice(copied ? `copied ${label}` : "clipboard unavailable");
  };

  useKeyboard((key) => {
    if (key.name === "q" || (key.ctrl && key.name === "c")) {
      onQuit();
      return;
    }
    if (key.name === "tab") {
      actions.setFocusRegion(focusRegion === "list" ? "detail" : "list");
      return;
    }
    if (key.name === "return" || key.name === "enter") {
      const { selection, cursorAddress } = useAppStore.getState();
      const addresses = selection.size > 0 ? [...selection] : cursorAddress ? [cursorAddress] : [];
      copy(addresses, `${addresses.length} wallet address${addresses.length === 1 ? "" : "es"}`);
      return;
    }
    if (key.name === "f" || key.name === "p" || key.name === "b") {
      const { cursorAddress, rows } = useAppStore.getState();
      const row = cursorAddress === null ? undefined : rows.get(cursorAddress);
      if (key.name === "f") {
        copy(row?.paths ?? [], "file paths");
      } else if (key.name === "p") {
        const programs =
          row?.programs.status === "loaded"
            ? row.programs.value.flatMap((program) =>
                program.programAddress === null ? [] : [program.programAddress],
              )
            : [];
        copy(programs, "program IDs");
      } else {
        const buffers =
          row?.buffers.status === "loaded"
            ? row.buffers.value.map((buffer) => buffer.bufferAddress)
            : [];
        copy(buffers, "buffer addresses");
      }
      return;
    }
    if (key.name === "escape") {
      actions.clearSelection();
      return;
    }
    if (focusRegion !== "list") {
      return;
    }
    if (key.name === "up") {
      actions.moveCursor(-1);
      return;
    }
    if (key.name === "down") {
      actions.moveCursor(1);
      return;
    }
    if (key.name === "space") {
      const { cursorAddress } = useAppStore.getState();
      if (cursorAddress !== null) {
        actions.toggleSelection(cursorAddress);
      }
      return;
    }
    const sortKey = SORT_KEYS[Number(key.name) - 1];
    if (sortKey !== undefined) {
      actions.setSort(sortKey);
      return;
    }
  });

  if (width < MIN_TERMINAL_WIDTH || height < MIN_TERMINAL_HEIGHT) {
    return (
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        alignItems="center"
        justifyContent="center"
      >
        <text>terminal too small</text>
        <text>resize to 40x8 or larger</text>
        <text>q quit</text>
      </box>
    );
  }

  return (
    <box flexDirection="column" width="100%" height="100%">
      <StatusBar width={width} />
      <box flexDirection="row" flexGrow={1}>
        {split || focusRegion === "list" ? (
          <KeypairList
            compact={width < COMPACT_COLUMNS_WIDTH}
            narrow={width < NARROW_COLUMNS_WIDTH}
          />
        ) : null}
        {split || focusRegion === "detail" ? <DetailPanel fill={!split} /> : null}
      </box>
      <HelpBar width={width} notice={copyNotice} />
    </box>
  );
}
