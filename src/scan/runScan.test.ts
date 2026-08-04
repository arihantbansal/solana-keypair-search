import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKeyPairSignerFromBytes } from "@solana/kit";
import { runScan, type ScanProgress } from "./runScan.ts";
import type { ParsedKeypair } from "./parseKeypair.ts";

// Same pinned fixture as parseKeypair.test.ts: a real Ed25519 keypair
// (32-byte seed + 32-byte pubkey). Duplicated so each test file stands alone.
const KNOWN_GOOD: readonly number[] = [
  174, 47, 154, 16, 202, 193, 206, 113, 199, 190, 53, 133, 169, 175, 31, 56, 222, 53, 138, 189, 224,
  216, 117, 173, 10, 149, 53, 45, 73, 251, 237, 246, 15, 185, 186, 82, 177, 240, 148, 69, 241, 227,
  167, 80, 141, 89, 240, 121, 121, 35, 172, 247, 68, 251, 226, 218, 48, 63, 176, 109, 168, 89, 238,
  135,
];

function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "scan-test-"));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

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
