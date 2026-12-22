import { beforeEach, describe, expect, test } from "bun:test";
import { lamports } from "@solana/kit";
import { A, B, C, resetStore } from "../testkit.ts";
import { bufferRent, selectVisibleRows, useAppStore } from "./store.ts";

beforeEach(resetStore);

describe("addOrMergeKeypair", () => {
  test("inserts a new row with all-pending state", () => {
    useAppStore.getState().actions.addOrMergeKeypair(A, "/path/a.json");
    const row = useAppStore.getState().rows.get(A);
    expect(row).toBeDefined();
    expect(row?.address).toBe(A);
    expect(row?.paths).toEqual(["/path/a.json"]);
    expect(row?.programOn).toEqual([]);
    expect(row?.balances.mainnet.status).toBe("pending");
    expect(row?.programs.status).toBe("pending");
    expect(row?.buffers.status).toBe("pending");
  });

  test("merging a duplicate path is a no-op (same state reference)", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/path/a.json");
    const before = useAppStore.getState().rows;
    actions.addOrMergeKeypair(A, "/path/a.json");
    const after = useAppStore.getState().rows;
    expect(after).toBe(before);
  });

  test("merging a new path appends to the existing row's paths array", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/path/a.json");
    actions.addOrMergeKeypair(A, "/path/a-also.json");
    expect(useAppStore.getState().rows.get(A)?.paths).toEqual([
      "/path/a.json",
      "/path/a-also.json",
    ]);
  });

  test("first add anchors the cursor to the first visible row", () => {
    useAppStore.getState().actions.addOrMergeKeypair(A, "/p");
    expect(useAppStore.getState().cursorAddress).toBe(A);
  });

  test("subsequent adds preserve the existing cursor (no reconcile)", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    actions.addOrMergeKeypair(C, "/r");
    // Cursor was set to A on the first add and never moved by later adds.
    expect(useAppStore.getState().cursorAddress).toBe(A);
  });
});

describe("markProgram", () => {
  test("hides the row from selectVisibleRows and snaps cursor", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    expect(selectVisibleRows(useAppStore.getState())).toHaveLength(2);

    // Move cursor onto A, then mark A as a program keypair → cursor must move.
    useAppStore.setState({ cursorAddress: A });
    actions.markProgram(A, "mainnet");

    const state = useAppStore.getState();
    expect(selectVisibleRows(state)).toHaveLength(1);
    expect(selectVisibleRows(state)[0]?.address).toBe(B);
    expect(state.cursorAddress).toBe(B);
  });

  test("hiding a row also removes it from the selection", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    actions.toggleSelection(A);
    actions.toggleSelection(B);

    actions.markProgram(A, "mainnet");

    const { selection } = useAppStore.getState();
    expect(selection.has(A)).toBe(false);
    expect(selection.has(B)).toBe(true);
  });

  test("is a no-op if the row is already marked", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.markProgram(A, "mainnet");
    const before = useAppStore.getState().rows;
    actions.markProgram(A, "mainnet");
    expect(useAppStore.getState().rows).toBe(before);
  });
});

describe("program keypairs that hold something else", () => {
  const funded = { status: "loaded", value: lamports(7n) } as const;

  test("stays visible when funded on another cluster, whichever answer comes first", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.setBalance(A, "mainnet", funded);
    actions.markProgram(A, "devnet");

    actions.addOrMergeKeypair(B, "/q");
    actions.markProgram(B, "devnet");
    actions.setBalance(B, "mainnet", funded);

    const visible = selectVisibleRows(useAppStore.getState()).map((r) => r.address);
    expect(visible.toSorted()).toEqual([A, B]);
  });

  test("the program account's own rent does not count as funds", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.setBalance(A, "devnet", funded);
    actions.markProgram(A, "devnet");
    expect(selectVisibleRows(useAppStore.getState())).toEqual([]);
  });

  test("reappears with a cursor when tokens are found or a lookup fails", () => {
    const { actions } = useAppStore.getState();
    for (const state of [
      { status: "loaded", value: [{ tokenAccount: B, mint: C, amount: "1" }] },
      { status: "error", message: "boom" },
    ] as const) {
      resetStore();
      actions.addOrMergeKeypair(A, "/p");
      actions.markProgram(A, "mainnet");
      expect(useAppStore.getState().cursorAddress).toBeNull();
      actions.setTokens(A, state);
      expect(selectVisibleRows(useAppStore.getState())).toHaveLength(1);
      expect(useAppStore.getState().cursorAddress).toBe(A);
    }
  });
});

describe("selectVisibleRows memoization", () => {
  test("returns the same reference for back-to-back calls on identical state", () => {
    useAppStore.getState().actions.addOrMergeKeypair(A, "/p");
    const state = useAppStore.getState();
    const a = selectVisibleRows(state);
    const b = selectVisibleRows(state);
    expect(a).toBe(b);
  });

  test("returns a new reference after a row is added", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    const before = selectVisibleRows(useAppStore.getState());
    actions.addOrMergeKeypair(B, "/q");
    const after = selectVisibleRows(useAppStore.getState());
    expect(after).not.toBe(before);
  });

  test("returns a new reference after sort flips", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    const before = selectVisibleRows(useAppStore.getState());
    actions.setSort("address");
    const after = selectVisibleRows(useAppStore.getState());
    expect(after).not.toBe(before);
  });

  test("excludes rows marked as program keypairs", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    actions.markProgram(A, "mainnet");
    const visible = selectVisibleRows(useAppStore.getState());
    expect(visible.map((r) => r.address)).toEqual([B]);
  });
});

describe("setBalance", () => {
  test("updates the targeted cluster cell only", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.setBalance(A, "mainnet", { status: "loaded", value: lamports(1_000_000_000n) });
    const row = useAppStore.getState().rows.get(A);
    expect(row?.balances.mainnet.status).toBe("loaded");
    expect(row?.balances.devnet.status).toBe("pending");
    expect(row?.balances.testnet.status).toBe("pending");
  });

  test("is a no-op for an unknown address", () => {
    const before = useAppStore.getState();
    useAppStore
      .getState()
      .actions.setBalance(A, "mainnet", { status: "loaded", value: lamports(1n) });
    expect(useAppStore.getState()).toBe(before);
  });
});

describe("moveCursor", () => {
  test("moves to the next visible row", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    expect(useAppStore.getState().cursorAddress).toBe(A);
    actions.moveCursor(1);
    expect(useAppStore.getState().cursorAddress).toBe(B);
  });

  test("clamps at the bottom edge", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    actions.moveCursor(1);
    actions.moveCursor(1);
    actions.moveCursor(1);
    expect(useAppStore.getState().cursorAddress).toBe(B);
  });

  test("clamps at the top edge", () => {
    const { actions } = useAppStore.getState();
    actions.addOrMergeKeypair(A, "/p");
    actions.addOrMergeKeypair(B, "/q");
    actions.moveCursor(1);
    actions.moveCursor(-5);
    expect(useAppStore.getState().cursorAddress).toBe(A);
  });

  test("is a no-op when no rows are visible", () => {
    const before = useAppStore.getState();
    useAppStore.getState().actions.moveCursor(1);
    expect(useAppStore.getState()).toBe(before);
  });
});

describe("setSort", () => {
  test("first call with a new key uses descending", () => {
    useAppStore.getState().actions.setSort("address");
    expect(useAppStore.getState().sortKey).toBe("address");
    expect(useAppStore.getState().sortDescending).toBe(true);
  });

  test("repeating the same key flips ascending/descending", () => {
    const { actions } = useAppStore.getState();
    actions.setSort("address");
    actions.setSort("address");
    expect(useAppStore.getState().sortDescending).toBe(false);
    actions.setSort("address");
    expect(useAppStore.getState().sortDescending).toBe(true);
  });

  test("switching to a different key resets to descending", () => {
    const { actions } = useAppStore.getState();
    actions.setSort("address");
    actions.setSort("address"); // toggle to asc
    actions.setSort("mainnet"); // new key
    expect(useAppStore.getState().sortDescending).toBe(true);
  });
});

describe("toggleSelection", () => {
  test("toggles an address in and out of the selection set", () => {
    const { actions } = useAppStore.getState();
    actions.toggleSelection(A);
    expect(useAppStore.getState().selection.has(A)).toBe(true);
    actions.toggleSelection(A);
    expect(useAppStore.getState().selection.has(A)).toBe(false);
  });
});

describe("clearSelection", () => {
  test("empties a populated selection", () => {
    const { actions } = useAppStore.getState();
    actions.toggleSelection(A);
    actions.toggleSelection(B);
    expect(useAppStore.getState().selection.size).toBe(2);
    actions.clearSelection();
    expect(useAppStore.getState().selection.size).toBe(0);
  });

  test("is a no-op (same state reference) on an already-empty selection", () => {
    const before = useAppStore.getState();
    useAppStore.getState().actions.clearSelection();
    expect(useAppStore.getState()).toBe(before);
  });
});

describe("bufferRent", () => {
  test("sums loaded buffers", () => {
    const buffers = [
      { bufferAddress: B, lamports: lamports(2n) },
      { bufferAddress: C, lamports: lamports(3n) },
    ];
    expect(bufferRent({ status: "loaded", value: buffers })).toEqual({
      status: "loaded",
      value: lamports(5n),
    });
  });

  test("a failed lookup stays a failure, never zero", () => {
    expect(bufferRent({ status: "error", message: "x" })).toEqual({
      status: "error",
      message: "x",
    });
  });
});
