import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { address } from "@solana/kit";
import type { Address } from "@solana/kit";
import { useAppStore } from "./state/store.ts";

/**
 * Shared fixtures and helpers for the test suite. Setup lives here so that
 * isolation fixes apply in exactly one place — duplicating them per file
 * already produced a snapshot-pollution bug once.
 */

/**
 * A real Ed25519 keypair (32-byte seed + 32-byte pubkey), pinned so address
 * derivation is exercised for real. Never a live RPC.
 */
export const KNOWN_GOOD: readonly number[] = [
  174, 47, 154, 16, 202, 193, 206, 113, 199, 190, 53, 133, 169, 175, 31, 56, 222, 53, 138, 189, 224,
  216, 117, 173, 10, 149, 53, 45, 73, 251, 237, 246, 15, 185, 186, 82, 177, 240, 148, 69, 241, 227,
  167, 80, 141, 89, 240, 121, 121, 35, 172, 247, 68, 251, 226, 218, 48, 63, 176, 109, 168, 89, 238,
  135,
];

// Three real, distinct base58 program IDs with valid 32-byte decodes.
// Picked and named so they sort in alphabetical order under the tests'
// "address ASC" sort: '1' (0x31) < 'A' (0x41) < 'T' (0x54).
export const A: Address = address("11111111111111111111111111111111");
export const B: Address = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const C: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

// In a 32-char base58 string of leading '1's, the trailing character decodes
// to the 32nd byte (leading '1's are leading zero bytes), so every alphabet
// index yields a valid, distinct address.
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function numberedAddress(index: number): Address {
  const ch = BASE58_ALPHABET[index];
  if (ch === undefined) {
    throw new Error("address index out of range");
  }
  return address(`1111111111111111111111111111111${ch}`);
}

/**
 * Reset the singleton store between tests. Built from `getInitialState()`
 * rather than a module-load snapshot: test files share the store, and a
 * snapshot captured after another file's pipeline test ran would propagate
 * its dirty state. Sort is pinned to address ASC so visible row order is
 * deterministic regardless of insertion order: [A, B, C].
 */
export function resetStore(): void {
  const initial = useAppStore.getInitialState();
  useAppStore.setState({
    rpc: initial.rpc,
    scan: initial.scan,
    rows: new Map(),
    selection: new Set(),
    cursorAddress: null,
    focusRegion: "list",
    sortKey: "address",
    sortDescending: false,
  });
}

/**
 * Silence React's act() warnings for OpenTUI test renders.
 *
 * testRender force-enables IS_REACT_ACT_ENVIRONMENT on every call, but this
 * reconciler's post-mount updates (zustand subscriptions, native key/resize
 * events) cannot be wrapped in act() from userland — wrapping testRender
 * itself breaks rendering entirely. The warnings are therefore pure noise
 * for this renderer. The library still act-wraps the initial render and
 * unmount internally; this only mutes the unreachable warnings.
 */
export function disableActWarnings(): void {
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    value: false,
    writable: true,
    configurable: true,
  });
}

/** Run `fn` with a fresh temp directory; always clean up afterwards. */
export function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "sks-test-"));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

/** Run `fn` with a temp keypair.json holding `contents`; always clean up. */
export function withTempFile(contents: string, fn: (path: string) => Promise<void>): Promise<void> {
  return withTempDir((dir) => {
    const path = join(dir, "keypair.json");
    writeFileSync(path, contents, "utf8");
    return fn(path);
  });
}
