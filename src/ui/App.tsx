import React from "react";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useAppStore } from "../state/store.ts";
import { StatusBar } from "./StatusBar.tsx";
import { HelpBar } from "./HelpBar.tsx";
import { KeypairList } from "./KeypairList.tsx";
import { DetailPanel } from "./DetailPanel.tsx";
import type { SortKey } from "../state/types.ts";

const SORT_KEYS_BY_DIGIT: Record<string, SortKey> = {
  "1": "address",
  "2": "mainnet",
  "3": "devnet",
  "4": "testnet",
  "5": "programs",
  "6": "buffers",
};

/** At or above this width, list and detail render side by side. */
const SPLIT_MIN_WIDTH = 108;
/** Below this width the list drops its devnet/testnet columns. */
const COMPACT_COLUMNS_WIDTH = 64;
const MIN_TERMINAL_WIDTH = 40;
const MIN_TERMINAL_HEIGHT = 8;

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
 * Enter copies the current selection to the system clipboard via OSC 52.
 * This is the tool's primary "extraction" path — without it the user can
 * see addresses but can't get them out of the TUI.
 *
 * Layout is responsive: at ≥108 columns list and detail sit side by side;
 * below that only the focused pane renders and tab swaps between them;
 * below 64 the list drops its devnet/testnet columns to stay readable. Below
 * the minimum usable dimensions, a resize prompt replaces clipped controls.
 */
export function App({ onQuit }: { readonly onQuit: () => void }): React.ReactNode {
  const renderer = useRenderer();
  const focusRegion = useAppStore((s) => s.focusRegion);
  const actions = useAppStore((s) => s.actions);
  const { width, height } = useTerminalDimensions();
  const split = width >= SPLIT_MIN_WIDTH;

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
      // Copy the selected addresses (one per line) to the system clipboard
      // via OSC 52. Works over SSH and in most modern terminal emulators.
      // No-op if nothing is selected — Enter on an empty selection is silent
      // rather than copying the cursor row, to keep the binding's contract
      // unambiguous.
      const { selection } = useAppStore.getState();
      if (selection.size > 0) {
        renderer.copyToClipboardOSC52([...selection].join("\n"));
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
    const sortKey = SORT_KEYS_BY_DIGIT[key.name];
    if (sortKey) {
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
        <text fg="#ffffff">terminal too small</text>
        <text fg="#888888">resize to 40x8 or larger</text>
        <text fg="#666666">q quit</text>
      </box>
    );
  }

  return (
    <box flexDirection="column" width="100%" height="100%">
      <StatusBar />
      <box flexDirection="row" flexGrow={1}>
        {split || focusRegion === "list" ? (
          <KeypairList compact={width < COMPACT_COLUMNS_WIDTH} />
        ) : null}
        {split || focusRegion === "detail" ? <DetailPanel fill={!split} /> : null}
      </box>
      <HelpBar />
    </box>
  );
}
