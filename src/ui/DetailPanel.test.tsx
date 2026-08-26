import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { TestRendererSetup } from "@opentui/core/testing";
import { lamports } from "@solana/kit";
import type { ProgramRecord } from "../rpc/programs.ts";
import { useAppStore } from "../state/store.ts";
import { A, B, disableActWarnings, numberedAddress, resetStore } from "../testkit.ts";
import { DetailPanel } from "./DetailPanel.tsx";

function program(index: number, value: bigint): ProgramRecord {
  return {
    programAddress: numberedAddress(index * 2),
    programDataAddress: numberedAddress(index * 2 + 1),
    lamports: lamports(value),
  };
}

let setup: TestRendererSetup | undefined;

beforeEach(() => {
  resetStore();
  const { actions } = useAppStore.getState();
  actions.addOrMergeKeypair(A, "/wallets/a.json");
  useAppStore.setState({ cursorAddress: A });
});

afterEach(() => {
  if (setup !== undefined && !setup.renderer.isDestroyed) {
    setup.renderer.destroy();
  }
  setup = undefined;
});

// The wrapper mirrors App's layout: a full-height row so the panel's height
// is viewport-constrained and the scrollbox actually has something to clip.
async function renderDetail(height = 30, width = 42): Promise<TestRendererSetup> {
  const s = await testRender(
    <box flexDirection="row" width="100%" height="100%">
      <DetailPanel fill={width > 42} />
    </box>,
    { width, height },
  );
  disableActWarnings();
  setup = s;
  await s.renderOnce();
  return s;
}

describe("DetailPanel reclaimable line", () => {
  test("pending sources render as loading", async () => {
    const s = await renderDetail();
    expect(s.captureCharFrame()).toContain("reclaimable: loading…");
  });

  test("skipped sources render as unavailable, not zero", async () => {
    const { actions } = useAppStore.getState();
    actions.setPrograms(A, { status: "skipped", reason: "mainnet disabled" });
    actions.setBuffers(A, { status: "skipped", reason: "mainnet disabled" });

    const s = await renderDetail();
    expect(s.captureCharFrame()).toContain("reclaimable: —");
  });

  test("a partial total is marked as a lower bound", async () => {
    const { actions } = useAppStore.getState();
    actions.setPrograms(A, { status: "loaded", value: [program(0, 1_000_000_000n)] });
    actions.setBuffers(A, { status: "skipped", reason: "mainnet disabled" });

    const s = await renderDetail();
    expect(s.captureCharFrame()).toContain("reclaimable: ≥1 ◎ (partial)");
  });

  test("a complete total carries no lower-bound marker", async () => {
    const { actions } = useAppStore.getState();
    actions.setPrograms(A, { status: "loaded", value: [program(0, 1_000_000_000n)] });
    actions.setBuffers(A, {
      status: "loaded",
      value: [{ bufferAddress: numberedAddress(2), lamports: lamports(500_000_000n) }],
    });

    const s = await renderDetail();
    const frame = s.captureCharFrame();
    expect(frame).toContain("reclaimable: 1.5 ◎");
    expect(frame).not.toContain("≥");
  });

  test("unresolved program addresses are not substituted", async () => {
    const { actions } = useAppStore.getState();
    actions.setPrograms(A, {
      status: "loaded",
      value: [
        {
          programAddress: null,
          programDataAddress: numberedAddress(1),
          lamports: lamports(1_000_000_000n),
        },
      ],
    });

    const s = await renderDetail();
    expect(s.captureCharFrame()).toContain("unresolved");
  });

  test("shows every file path and full actionable address", async () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/backups/a.json");
    actions.setPrograms(A, {
      status: "loaded",
      value: [
        {
          programAddress: B,
          programDataAddress: numberedAddress(2),
          lamports: lamports(1_000_000_000n),
        },
      ],
    });
    actions.setBuffers(A, {
      status: "loaded",
      value: [{ bufferAddress: numberedAddress(4), lamports: lamports(1n) }],
    });

    const s = await renderDetail(30, 80);
    const frame = s.captureCharFrame();
    expect(frame).toContain("/wallets/a.json");
    expect(frame).toContain("/backups/a.json");
    expect(frame).toContain(B);
    expect(frame).toContain(numberedAddress(4));
  });
});

describe("DetailPanel scrolling", () => {
  test("arrow keys scroll long program lists down to the reclaimable line", async () => {
    const { actions } = useAppStore.getState();
    const programs = Array.from({ length: 25 }, (_, i) => program(i, 1_000_000_000n));
    actions.setPrograms(A, { status: "loaded", value: programs });
    actions.setBuffers(A, { status: "loaded", value: [] });
    useAppStore.setState({ focusRegion: "detail" });

    const s = await renderDetail(16);
    expect(s.captureCharFrame()).not.toContain("reclaimable");

    for (let i = 0; i < 40; i += 1) {
      s.mockInput.pressKey("ARROW_DOWN");
    }
    await s.flush();

    expect(s.captureCharFrame()).toContain("reclaimable");
  });
});
