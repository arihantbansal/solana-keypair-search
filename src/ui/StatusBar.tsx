import React from "react";
import {
  hasFailedLookup,
  hasPendingLookup,
  selectVisibleRows,
  useAppStore,
} from "../state/store.ts";

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Top status strip: scan progress and selection on the left, RPC lookup
 * progress on the right. Lookups outlast the scan by minutes on a rate-limited
 * endpoint, so the user needs to see that work is still going on.
 */
export function StatusBar({ width }: { readonly width: number }): React.ReactNode {
  const scan = useAppStore((s) => s.scan);
  const visible = useAppStore(selectVisibleRows);
  const hidden = useAppStore((s) => s.rows.size) - visible.length;
  const selected = useAppStore((s) => s.selection.size);

  const narrow = width < 64;
  const left = [
    narrow
      ? `${scan.done ? "done" : "scan"} ${scan.filesSeen} files`
      : `${scan.done ? "scanned" : "scanning…"} ${plural(scan.filesSeen, "file")}`,
    plural(visible.length, "wallet"),
    ...(hidden > 0 && !narrow ? [`${plural(hidden, "program key")} hidden`] : []),
    ...(selected > 0 ? [`${selected} selected`] : []),
  ].join(" · ");

  const loading = visible.filter(hasPendingLookup).length;
  const failed = visible.filter(hasFailedLookup).length;
  const [right, color] =
    loading > 0
      ? [`checking ${plural(loading, "wallet")}…`, "#ddaa55"]
      : failed > 0
        ? [`lookups failed for ${plural(failed, "wallet")}`, "#dd5555"]
        : ["", "#88dd88"];

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      paddingLeft={1}
      paddingRight={1}
      height={1}
    >
      <text>{left}</text>
      {narrow ? null : <text fg={color}>{right}</text>}
    </box>
  );
}
