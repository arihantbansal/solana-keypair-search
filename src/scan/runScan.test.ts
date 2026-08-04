import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { KNOWN_GOOD, withTempDir } from "../testkit.ts";
import { runScan, type ScanProgress } from "./runScan.ts";
import type { ParsedKeypair } from "./parseKeypair.ts";

describe("runScan", () => {
  test("discovers a real keypair and skips extension-gated files and pruned dirs", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      // Same bytes under a skipped extension — must not be found.
      writeFileSync(join(dir, "notes.txt"), JSON.stringify(KNOWN_GOOD));
      // Inside a pruned directory — must not be found.
      mkdirSync(join(dir, "node_modules"));
      writeFileSync(join(dir, "node_modules", "keypair.json"), JSON.stringify(KNOWN_GOOD));

      const found: ParsedKeypair[] = [];
      const progress: ScanProgress[] = [];
      await runScan(
        [dir],
        {
          onKeypair: (kp) => found.push(kp),
          onProgress: (p) => progress.push(p),
        },
        new AbortController().signal,
      );

      const expected = await createKeyPairSignerFromBytes(new Uint8Array(KNOWN_GOOD));
      expect(found.map((k) => k.address)).toEqual([expected.address]);
      expect(progress.at(-1)?.done).toBe(true);
      expect(progress.at(-1)?.keypairsFound).toBe(1);
    });
  });

  test("a pre-aborted signal finds nothing but still completes", async () => {
    await withTempDir(async (dir) => {
      writeFileSync(join(dir, "keypair.json"), JSON.stringify(KNOWN_GOOD));
      const controller = new AbortController();
      controller.abort();

      const found: ParsedKeypair[] = [];
      const progress: ScanProgress[] = [];
      await runScan(
        [dir],
        {
          onKeypair: (kp) => found.push(kp),
          onProgress: (p) => progress.push(p),
        },
        controller.signal,
      );

      expect(found).toHaveLength(0);
      expect(progress.at(-1)?.done).toBe(true);
    });
  });
});
