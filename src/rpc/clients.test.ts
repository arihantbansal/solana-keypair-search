import { describe, expect, test } from "bun:test";
import { resolveEndpoints } from "./clients.ts";

describe("resolveEndpoints", () => {
  test("uses public defaults", () => {
    expect(resolveEndpoints({})).toEqual({
      mainnet: "https://api.mainnet-beta.solana.com",
      devnet: "https://api.devnet.solana.com",
      testnet: "https://api.testnet.solana.com",
    });
  });

  test("uses a trimmed Helius key for mainnet", () => {
    expect(resolveEndpoints({ heliusApiKey: "  fake-key  " })).toEqual({
      mainnet: "https://mainnet.helius-rpc.com/?api-key=fake-key",
      devnet: "https://api.devnet.solana.com",
      testnet: "https://api.testnet.solana.com",
    });
  });

  test("URL-encodes a Helius key", () => {
    expect(resolveEndpoints({ heliusApiKey: "key/with?symbols" }).mainnet).toBe(
      "https://mainnet.helius-rpc.com/?api-key=key%2Fwith%3Fsymbols",
    );
  });

  test("custom endpoints take precedence", () => {
    expect(
      resolveEndpoints({
        heliusApiKey: "fake-key",
        mainnetUrl: " https://mainnet.test ",
        devnetUrl: "https://devnet.test",
        testnetUrl: "https://testnet.test",
      }),
    ).toEqual({
      mainnet: "https://mainnet.test",
      devnet: "https://devnet.test",
      testnet: "https://testnet.test",
    });
  });

  test("ignores blank configuration values", () => {
    expect(
      resolveEndpoints({
        heliusApiKey: " ",
        mainnetUrl: " ",
        devnetUrl: " ",
        testnetUrl: " ",
      }),
    ).toEqual(resolveEndpoints({}));
  });

  test("rejects malformed and non-HTTP endpoints", () => {
    expect(() => resolveEndpoints({ mainnetUrl: "not-a-url" })).toThrow(
      "SOLANA_MAINNET_RPC_URL must be a valid HTTP(S) URL",
    );
    expect(() => resolveEndpoints({ devnetUrl: "file:///tmp/rpc" })).toThrow(
      "SOLANA_DEVNET_RPC_URL must be a valid HTTP(S) URL",
    );
  });
});
