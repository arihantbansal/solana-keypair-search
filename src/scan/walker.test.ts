import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../testkit.ts";
import { findInaccessibleRoots } from "./walker.ts";

describe("findInaccessibleRoots", () => {
  test("returns only the roots that do not exist", async () => {
    await withTempDir(async (dir) => {
      const missing = join(dir, "nope");
      expect(await findInaccessibleRoots([dir, missing])).toEqual([missing]);
    });
  });

  test("treats a regular file as inaccessible (not a scannable root)", async () => {
    await withTempDir(async (dir) => {
      const file = join(dir, "keypair.json");
      writeFileSync(file, "[]");
      expect(await findInaccessibleRoots([file])).toEqual([file]);
    });
  });

  test("treats an unreadable directory as inaccessible", async () => {
    await withTempDir(async (dir) => {
      const unreadable = join(dir, "unreadable");
      mkdirSync(unreadable);
      chmodSync(unreadable, 0o000);
      try {
        expect(await findInaccessibleRoots([unreadable])).toEqual([unreadable]);
      } finally {
        chmodSync(unreadable, 0o700);
      }
    });
  });
});
