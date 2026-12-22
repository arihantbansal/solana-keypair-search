import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { TestRendererSetup } from "@opentui/core/testing";
import { useAppStore } from "../state/store.ts";
import type { LoadState } from "../state/types.ts";
import { A, B, disableActWarnings, resetStore } from "../testkit.ts";
import { StatusBar } from "./StatusBar.tsx";

let setup: TestRendererSetup | undefined;

beforeEach(resetStore);

afterEach(() => {
  if (setup !== undefined && !setup.renderer.isDestroyed) {
    setup.renderer.destroy();
  }
  setup = undefined;
});

async function renderStatusBar(width = 120): Promise<string> {
  const s = await testRender(<StatusBar width={width} />, { width, height: 3 });
  disableActWarnings();
  setup = s;
  await s.renderOnce();
  return s.captureCharFrame();
}

function settleAll(state: LoadState<never>): void {
  const { actions } = useAppStore.getState();
  actions.setBalance(A, "mainnet", state);
  actions.setBalance(A, "devnet", state);
  actions.setBalance(A, "testnet", state);
  actions.setTokens(A, state);
  actions.setPrograms(A, state);
  actions.setBuffers(A, state);
}

describe("StatusBar", () => {
  test("counts wallets, not files, and says how many program keys are hidden", async () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/a.json");
    actions.addOrMergeKeypair(A, "/copy-of-a.json");
    actions.addOrMergeKeypair(B, "/program.json");
    actions.markProgram(B, "mainnet");

    const frame = await renderStatusBar();
    expect(frame).toContain("1 wallet ·");
    expect(frame).toContain("1 program key hidden");
  });

  test("shows that lookups are still running after the scan is done", async () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/a.json");
    actions.setScanProgress({ filesSeen: 1, done: true });
    expect(await renderStatusBar()).toContain("checking 1 wallet…");
  });

  test("reports failed lookups once everything has settled", async () => {
    useAppStore.getState().actions.addOrMergeKeypair(A, "/a.json");
    settleAll({ status: "error", message: "boom" });
    expect(await renderStatusBar()).toContain("lookups failed for 1 wallet");
  });

  test("uses a concise scan status at the minimum width", async () => {
    expect(await renderStatusBar(40)).toContain("scan 0 files · 0 wallets");
  });
});
