import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { TestRendererSetup } from "@opentui/core/testing";
import type { Cluster } from "../rpc/clients.ts";
import { useAppStore } from "../state/store.ts";
import { disableActWarnings, resetStore } from "../testkit.ts";
import { StatusBar } from "./StatusBar.tsx";

let setup: TestRendererSetup | undefined;

beforeEach(resetStore);

afterEach(() => {
  if (setup !== undefined && !setup.renderer.isDestroyed) {
    setup.renderer.destroy();
  }
  setup = undefined;
});

async function renderStatusBar(
  rpc: {
    readonly canQueryPrograms: boolean;
    readonly clustersEnabled: ReadonlySet<Cluster>;
  },
  width = 120,
): Promise<string> {
  useAppStore.setState({ rpc });
  const s = await testRender(<StatusBar width={width} />, { width, height: 3 });
  disableActWarnings();
  setup = s;
  await s.renderOnce();
  return s.captureCharFrame();
}

describe("StatusBar rpc status", () => {
  test("programs enabled shows a checkmark", async () => {
    const frame = await renderStatusBar({
      canQueryPrograms: true,
      clustersEnabled: new Set<Cluster>(["mainnet", "devnet", "testnet"]),
    });
    expect(frame).toContain("programs ✓");
  });

  test("mainnet enabled without a permissive endpoint recommends Helius", async () => {
    const frame = await renderStatusBar({
      canQueryPrograms: false,
      clustersEnabled: new Set<Cluster>(["mainnet", "devnet", "testnet"]),
    });
    expect(frame).toContain("HELIUS_API_KEY");
  });

  test("mainnet excluded explains the real reason instead", async () => {
    const frame = await renderStatusBar({
      canQueryPrograms: false,
      clustersEnabled: new Set<Cluster>(["devnet"]),
    });
    expect(frame).toContain("mainnet not selected");
    expect(frame).not.toContain("HELIUS_API_KEY");
  });

  test("uses a concise scan status at the minimum width", async () => {
    const frame = await renderStatusBar(
      {
        canQueryPrograms: false,
        clustersEnabled: new Set<Cluster>(["mainnet"]),
      },
      40,
    );
    expect(frame).toContain("scan 0 files · 0 keys");
    expect(frame).not.toContain("HELIUS_API_KEY");
  });
});
