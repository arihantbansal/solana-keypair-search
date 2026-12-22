# solana-keypair-search

Finds forgotten Solana keypairs on your disk and shows what each one still holds: SOL,
tokens, deployed programs, and rent stuck in abandoned deploy buffers.

No API key needed. Runs as a terminal UI, or prints JSON for scripts.

## Features

- Recursive filesystem scan for Solana CLI keypair files (`[u8; 64]` JSON arrays).
- SOL balances on mainnet, devnet, and testnet.
- SPL Token and Token-2022 holdings, upgradeable programs, and deploy buffers on mainnet.
- Program keypairs are counted but hidden, so they do not clutter the wallet list.
- Never writes to disk and never sends a secret key anywhere.

Not covered: stake accounts, tokens on devnet or testnet, seed phrases, and base58
private keys. A wallet that shows zero here can still have SOL staked.

## Requirements

- [Bun](https://bun.sh) 1.3 or later.

## Installation

```bash
git clone https://github.com/arihantbansal/solana-keypair-search.git
cd solana-keypair-search
bun install
```

## Usage

```bash
bun run dev [ROOT...] [OPTIONS]
```

Scans `~/.config/solana` and the current directory by default.

```bash
# Default scan: ~/.config/solana + cwd, balances only
bun run dev

# Scan specific directories
bun run dev ~/projects ~/backup

# Scan only mainnet
bun run dev --networks mainnet

# Addresses of wallets holding mainnet SOL, as plain text
bun run --silent dev ~/projects --json | jq -r '.wallets[] | select((.lamports.mainnet | numbers) > 0) | .address'
```

The public mainnet RPC allows about 10 requests per method every 10 seconds, so expect
roughly 3 seconds per wallet for tokens, programs, and buffers. SOL balances are batched
and arrive first. Set `HELIUS_API_KEY` or `SOLANA_MAINNET_RPC_URL` to go faster.

### Reclaiming buffer rent

The `rent` column is SOL locked in deploy buffers, usually left behind by failed or
abandoned deploys. To close every buffer a wallet owns and get the SOL back:

```bash
solana program close --buffers --keypair <KEYPAIR_FILE> --url mainnet-beta
```

Rent held by deployed programs is listed as `locked` and left out of that total, because
closing a program takes it down permanently.

## Options

| Flag | Description |
| --- | --- |
| `ROOT...` | Directories to scan. Defaults to `~/.config/solana` plus the current directory; supplying any ROOT replaces the default entirely. |
| `--networks <LIST>` | Comma-separated subset of `mainnet,devnet,testnet`. Defaults to all three. Token, program, and buffer lookups run on mainnet only and are skipped when mainnet is excluded. |
| `--json` | Print results as JSON and exit. Implied when stdout is not a terminal. Exits 1 if any lookup failed. |
| `-h`, `--help` | Print usage and exit. |

Copy `.env.example` to `.env` and set `HELIUS_API_KEY` for Helius authentication,
or configure custom endpoints with `SOLANA_MAINNET_RPC_URL`,
`SOLANA_DEVNET_RPC_URL`, and `SOLANA_TESTNET_RPC_URL`. Bun loads `.env`
automatically, and `.env` is ignored by Git.

## Keybindings

| Key | Action |
| --- | --- |
| `Up` / `Down` | Move cursor |
| `Space` | Toggle row selection |
| `Enter` | Copy selected addresses, or the cursor address when none are selected |
| `f` | Copy every file path for the current row |
| `p` | Copy resolved program IDs for the current row |
| `b` | Copy buffer addresses for the current row |
| `Esc` | Clear selection |
| `Tab` | Switch focus between list and detail panes |
| `1`-`7` | Sort by address, mainnet, tokens, devnet, testnet, programs, buffer rent |
| `q` | Quit |
| `Ctrl-C` | Quit |

Pressing the same sort key again toggles ascending and descending order. The
clipboard copy uses OSC 52, which works over SSH and in most modern terminal
emulators (iTerm2, Alacritty, Kitty, WezTerm, recent xterm).

## How it works

1. A bounded async walker traverses the roots, pruning ignored directories
   (`node_modules`, `.git`, build outputs, etc.) and skipping files whose
   extension or size cannot fit a 64-byte keypair JSON.
2. Surviving candidates are parsed in a 32-wide pool. Each parse validates the
   shape, derives the public key, and zeroes the secret buffer.
3. Discovered addresses stream into a backpressured pipeline: balances are
   fetched in batches of 50 via `getMultipleAccounts`, then each wallet's
   tokens, programs, and buffers are looked up. Each RPC method has its own
   paced queue that waits out rate limits (`Retry-After`) and retries.
4. The Zustand store models every cell as a pending, loaded, skipped, or error
   union. The UI subscribes to a memoized selector that recomputes only when
   the underlying row map, sort key, or sort direction changes.

## Security notes

- Secret bytes are read once, validated, and used to derive the public key via
  `@solana/kit`; the byte buffer and the parsed JSON array are then explicitly
  zeroed.
- Complete erasure is not achievable in JavaScript: the file's UTF-8 string
  and SDK-internal key copies remain in memory until garbage collection.
  Treat zeroization as best-effort hygiene, not a hard guarantee.
- The tool never writes to disk and never sends keys over the network — only
  derived public addresses are sent to RPC providers.
- File paths to discovered keypairs are kept in memory only for display.

## Development

```bash
bun run dev          # Run the TUI
bun run check        # Typecheck, lint, format check, tests, and build
bun run test         # Tests only
bun run lint         # oxlint
bun run format       # oxfmt
bun run build        # Bundle to dist/
```

The codebase uses strict TypeScript (`exactOptionalPropertyTypes`,
`noPropertyAccessFromIndexSignature`, no `any`, no non-null assertions, no
type assertions). All checks must pass before a commit.
