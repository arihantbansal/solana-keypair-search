import type { Address } from "@solana/kit";
import type { SolanaRpc } from "./clients.ts";
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from "./constants.ts";
import type { RequestScheduler } from "./scheduler.ts";

export interface TokenRecord {
  readonly tokenAccount: Address;
  readonly mint: Address;
  /** Decimal-adjusted balance as the RPC formats it, e.g. "1.0005". */
  readonly amount: string;
}

/** Fetch every non-empty SPL Token and Token-2022 account a wallet owns. */
export async function fetchTokensByOwner(
  rpc: SolanaRpc,
  owner: Address,
  schedule: RequestScheduler,
): Promise<TokenRecord[]> {
  const responses = await Promise.all(
    [TOKEN_PROGRAM, TOKEN_2022_PROGRAM].map((programId) =>
      schedule((signal) =>
        rpc
          .getTokenAccountsByOwner(
            owner,
            { programId },
            { encoding: "jsonParsed", commitment: "confirmed" },
          )
          .send({ abortSignal: signal }),
      ),
    ),
  );
  return responses.flatMap((response) =>
    response.value.flatMap(({ pubkey, account }) => {
      const { mint, tokenAmount } = account.data.parsed.info;
      return BigInt(tokenAmount.amount) === 0n
        ? []
        : [{ tokenAccount: pubkey, mint, amount: tokenAmount.uiAmountString }];
    }),
  );
}
