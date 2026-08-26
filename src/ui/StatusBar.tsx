import React from "react";
import { useAppStore } from "../state/store.ts";

/**
 * Top status strip: scan progress + selection count on the left, RPC
 * capability on the right. Recomputes only when scan, rpc, or selection
 * slices change.
 */
export function StatusBar({ width }: { readonly width: number }): React.ReactNode {
  const scan = useAppStore((s) => s.scan);
  const rpc = useAppStore((s) => s.rpc);
  const selectionSize = useAppStore((s) => s.selection.size);

  const compact = width < 108;
  const narrow = width < 64;
  const scanText = narrow
    ? `${scan.done ? "done" : "scan"} ${scan.filesSeen} files · ${scan.keypairsFound} keys`
    : scan.done
      ? `scanned ${scan.filesSeen} files · ${scan.keypairsFound} keypairs`
      : `scanning… ${scan.filesSeen} files · ${scan.keypairsFound} keypairs`;
  const selectionText = selectionSize > 0 ? ` · ${selectionSize} selected` : "";

  // Distinguish "mainnet deliberately excluded" from "no permissive
  // endpoint" — telling a `--networks devnet` user to set HELIUS_API_KEY
  // would be wrong on both counts.
  const rpcText = compact
    ? rpc.canQueryPrograms
      ? "RPC programs"
      : "RPC balances"
    : rpc.canQueryPrograms
      ? "RPC: programs ✓"
      : rpc.clustersEnabled.has("mainnet")
        ? "RPC: balances only (set HELIUS_API_KEY for programs/buffers)"
        : "RPC: balances only (mainnet not selected)";

  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      paddingLeft={1}
      paddingRight={1}
      height={1}
    >
      <text>
        {scanText}
        {selectionText}
      </text>
      {narrow ? null : <text fg={rpc.canQueryPrograms ? "#88dd88" : "#ddaa55"}>{rpcText}</text>}
    </box>
  );
}
