import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { TestRendererSetup } from "@opentui/core/testing";
import { address } from "@solana/kit";
import type { Address } from "@solana/kit";
import { useAppStore } from "../state/store.ts";
import { App } from "./App.tsx";

const A: Address = address("11111111111111111111111111111111");
const B: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const INITIAL_STATE = useAppStore.getState();

// The renderer under test. Quit tests destroy it through App's own handler,
// so cleanup must tolerate an already-destroyed renderer.
let setup: TestRendererSetup | undefined;

beforeEach(() => {
  useAppStore.setState({
    rpc: INITIAL_STATE.rpc,
    // Reset scan literally rather than from a module-load snapshot: test
    // files share the singleton store, and a snapshot captured after the
    // pipeline tests run would propagate their dirty scan state.
    scan: { dirsScanned: 0, filesSeen: 0, candidatesFound: 0, keypairsFound: 0, done: false },
    rows: new Map(),
    selection: new Set(),
    cursorAddress: null,
    focusRegion: "list",
    sortKey: "address",
    sortDescending: false,
  });
});

afterEach(() => {
  if (setup !== undefined && !setup.renderer.isDestroyed) {
    setup.renderer.destroy();
  }
  setup = undefined;
});

async function renderApp(onQuit: () => void, width = 80, height = 24): Promise<TestRendererSetup> {
  const s = await testRender(<App onQuit={onQuit} />, { width, height });
  setup = s;
  await s.renderOnce();
  return s;
}

const noop = (): void => {};

describe("App", () => {
  test("q aborts via onQuit and destroys the renderer", async () => {
    let quitCalls = 0;
    const s = await renderApp(() => {
      quitCalls += 1;
    });

    s.mockInput.pressKey("q");
    await s.waitFor(() => quitCalls > 0);

    expect(quitCalls).toBe(1);
    expect(s.renderer.isDestroyed).toBe(true);
  });

  test("ctrl-c shares the same quit path", async () => {
    let quitCalls = 0;
    const s = await renderApp(() => {
      quitCalls += 1;
    });

    s.mockInput.pressKey("c", { ctrl: true });
    await s.waitFor(() => quitCalls > 0);

    expect(quitCalls).toBe(1);
    expect(s.renderer.isDestroyed).toBe(true);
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

  test("renders in a narrow terminal without crashing", async () => {
    const s = await renderApp(noop, 30, 10);
    expect(s.captureCharFrame()).toContain("scanning");
  });

  test("survives a resize down to a narrow terminal", async () => {
    const s = await renderApp(noop);
    s.resize(30, 10);
    await s.renderOnce();
    expect(s.captureCharFrame()).toContain("scanning");
  });
});
