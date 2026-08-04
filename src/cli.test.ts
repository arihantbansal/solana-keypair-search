import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Process-level behavior of the real CLI, spawned as a child. These tests
 * exist because shutdown wiring (SIGINT vs keypress) only exists across the
 * process boundary — unit tests can't see a hung event loop.
 */
describe("cli process", () => {
  test("SIGINT stops the process promptly with a clean exit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cli-test-"));
    try {
      const proc = Bun.spawn(["bun", "run", "src/cli.tsx", dir], {
        stdio: ["ignore", "pipe", "pipe"],
      });

      // Give the TUI time to boot and the (empty-root) scan to finish. The
      // process must still be alive at this point — if it exited early, the
      // assertions below would pass for the wrong reason.
      await new Promise((r) => setTimeout(r, 1500));
      expect(proc.exitCode).toBeNull();

      proc.kill("SIGINT");
      const code = await Promise.race([
        proc.exited,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
      ]);
      if (code === null) {
        proc.kill();
      }
      expect(code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 10_000);

  test("exits non-zero when every explicit root is inaccessible", async () => {
    const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "/definitely/not/a/real/path-xyz"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();

    expect(code).toBe(1);
    expect(stderr).toContain("/definitely/not/a/real/path-xyz");
  }, 10_000);

  test("invalid --networks fails cleanly: stderr message, exit 1, no stack trace", async () => {
    const proc = Bun.spawn(["bun", "run", "src/cli.tsx", "--networks", "foo"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();

    expect(code).toBe(1);
    expect(stderr).toContain("unknown cluster: foo");
    expect(stderr).not.toContain("at parseClusters");
  }, 10_000);
});
