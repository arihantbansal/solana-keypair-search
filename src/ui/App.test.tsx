import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { TestRendererSetup } from "@opentui/core/testing";
import { lamports } from "@solana/kit";
import { useAppStore } from "../state/store.ts";
import { A, B, disableActWarnings, numberedAddress, resetStore } from "../testkit.ts";
import { App } from "./App.tsx";

// The renderer under test. Quit tests destroy it through App's own handler,
// so cleanup must tolerate an already-destroyed renderer.
let setup: TestRendererSetup | undefined;

beforeEach(resetStore);

afterEach(() => {
  if (setup !== undefined && !setup.renderer.isDestroyed) {
    setup.renderer.destroy();
  }
  setup = undefined;
});

async function renderApp(onQuit: () => void, width = 120, height = 24): Promise<TestRendererSetup> {
  const s = await testRender(<App onQuit={onQuit} />, { width, height });
  disableActWarnings();
  setup = s;
  await s.renderOnce();
  return s;
}

const noop = (): void => {};

describe("App", () => {
  test("q triggers the quit path exactly once", async () => {
    let quitCalls = 0;
    const s = await renderApp(() => {
      quitCalls += 1;
    });

    s.mockInput.pressKey("q");
    await s.waitFor(() => quitCalls > 0);

    expect(quitCalls).toBe(1);
  });

  test("ctrl-c shares the same quit path", async () => {
    let quitCalls = 0;
    const s = await renderApp(() => {
      quitCalls += 1;
    });

    s.mockInput.pressKey("c", { ctrl: true });
    await s.waitFor(() => quitCalls > 0);

    expect(quitCalls).toBe(1);
  });

  test("enter copies the selection, excluding rows hidden as program keypairs", async () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/a.json");
    actions.addOrMergeKeypair(B, "/b.json");
    actions.toggleSelection(A);
    actions.toggleSelection(B);
    actions.markProgramKeypair(A);

    const copied: string[] = [];
    const s = await renderApp(noop);
    s.renderer.copyToClipboardOSC52 = (text: string): boolean => {
      copied.push(text);
      return true;
    };

    s.mockInput.pressEnter();
    await s.waitFor(() => copied.length > 0);

    expect(copied).toEqual([B]);
  });

  test("enter copies the cursor address when no rows are selected", async () => {
    useAppStore.getState().actions.addOrMergeKeypair(A, "/a.json");
    const copied: string[] = [];
    const s = await renderApp(noop);
    s.renderer.copyToClipboardOSC52 = (text: string): boolean => {
      copied.push(text);
      return true;
    };

    s.mockInput.pressEnter();
    await s.waitFor(() => copied.length === 1);

    expect(copied).toEqual([A]);
    await s.waitForFrame((frame) => frame.includes("copied 1 wallet address"));
  });

  test("copies every actionable detail value with direct shortcuts", async () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/wallets/a.json");
    actions.addOrMergeKeypair(A, "/backup/a.json");
    actions.setPrograms(A, {
      status: "loaded",
      value: [
        {
          programAddress: B,
          programDataAddress: numberedAddress(2),
          lamports: lamports(1n),
        },
      ],
    });
    actions.setBuffers(A, {
      status: "loaded",
      value: [{ bufferAddress: numberedAddress(3), lamports: lamports(1n) }],
    });

    const copied: string[] = [];
    const s = await renderApp(noop);
    s.renderer.copyToClipboardOSC52 = (text: string): boolean => {
      copied.push(text);
      return true;
    };

    s.mockInput.pressKey("f");
    await s.waitFor(() => copied.length === 1);
    s.mockInput.pressKey("p");
    await s.waitFor(() => copied.length === 2);
    s.mockInput.pressKey("b");
    await s.waitFor(() => copied.length === 3);

    expect(copied).toEqual(["/wallets/a.json\n/backup/a.json", B, numberedAddress(3)]);
  });

  test("shows a clear minimum-size state in a narrow terminal", async () => {
    const s = await renderApp(noop, 30, 10);
    const frame = s.captureCharFrame();
    expect(frame).toContain("terminal too small");
    expect(frame).toContain("40x8");
    expect(frame).not.toContain("keypairs");
  });

  test("switches to the minimum-size state after resize", async () => {
    const s = await renderApp(noop);
    s.resize(30, 10);
    const frame = await s.waitForFrame((next) => next.includes("terminal too small"));
    expect(frame).not.toContain("keypairs");
  });

  test("shows the minimum-size state when terminal height is too small", async () => {
    const s = await renderApp(noop, 80, 6);
    expect(s.captureCharFrame()).toContain("terminal too small");
  });

  test("renders the application at the documented minimum size", async () => {
    const s = await renderApp(noop, 40, 8);
    const frame = s.captureCharFrame();
    expect(frame).toContain("keypairs");
    expect(frame).toContain("enter copy");
    expect(frame).not.toContain("prog");
    expect(frame).not.toContain("terminal too small");
  });

  test("uses a final empty state after scanning completes", async () => {
    useAppStore.getState().actions.setScanProgress({ filesSeen: 8, keypairsFound: 0, done: true });
    const s = await renderApp(noop, 80, 24);
    const frame = s.captureCharFrame();
    expect(frame).toContain("no keypairs found");
    expect(frame).not.toContain("searching for keypairs");
  });
});

describe("responsive layout", () => {
  test("splits list and detail at wide widths", async () => {
    const s = await renderApp(noop, 120, 24);
    const frame = s.captureCharFrame();
    expect(frame).toContain("keypairs");
    expect(frame).toContain("detail");
  });

  test("renders only the focused pane below the split width", async () => {
    const s = await renderApp(noop, 80, 24);
    const frame = s.captureCharFrame();
    expect(frame).toContain("keypairs");
    expect(frame).not.toContain("┌─ detail");
  });

  test("tab swaps the visible pane in single-pane mode", async () => {
    const s = await renderApp(noop, 80, 24);
    s.mockInput.pressTab();
    const frame = await s.waitForFrame((f) => f.includes("┌─ detail"));
    expect(frame).not.toContain("┌─ keypairs");
  });

  test("drops devnet and testnet columns below the compact width", async () => {
    const s = await renderApp(noop, 50, 24);
    const frame = s.captureCharFrame();
    expect(frame).toContain("mainnet");
    expect(frame).not.toContain("devnet");
    expect(frame).not.toContain("testnet");
  });

  test("resize switches between split and single-pane", async () => {
    const s = await renderApp(noop, 120, 24);
    expect(s.captureCharFrame()).toContain("detail");

    s.resize(80, 24);
    await s.waitForFrame((f) => !f.includes("┌─ detail") && f.includes("┌─ keypairs"));

    s.resize(120, 24);
    await s.waitForFrame((f) => f.includes("detail"));
  });
});
