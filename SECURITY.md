# Security

## Reporting a vulnerability

Report privately through [GitHub security advisories](https://github.com/2giosangmitom/payvoke/security/advisories/new). Please do not open a public issue. We answer within three working days and credit reporters who want it.

Payvoke runs on Avalanche Fuji testnet. Do not test against other people's funds or accounts; use your own wallets and test USDC.

## How Payvoke protects a payment

| Layer | Protection |
| ----- | ---------- |
| Escrow | The buyer's USDC goes into a per-job hold in `PayvokeVault`, never straight to the seller. It leaves only to the buyer (refund, reclaim after `resolveBy`), the seller (on-time delivery after the review window) or the fee recipient named in the quote. The operator has no withdrawal function, and the fee is capped in the contract. |
| Signature | The buyer signs USDC `ReceiveWithAuthorization` with the quote digest as its nonce: one signature funds one quote, at one URL, once. Only the vault can redeem it, so a leaked signature cannot be front-run into a plain transfer. Spending grants for AI assistants approve exactly their limits, never an unlimited allowance. |
| Settlement | A job starts only after its hold is final on chain. Funding is revalidated right before the relayer signs, simulated with the network's real fee and a gas ceiling, and refused when the quote is too close to expiry to land. Sponsored gas has per-transaction and rolling budgets. |
| Keys | Funding, deciding and paying out use separate keys; no single key can move a buyer's money. |
| AI assistants | Grants cap spend per job, per period and in total, revocable without gas. Risk Check sends a payment back to the buyer when an agent's text addresses the assistant, asks for secrets or reroutes the payment, when the price jumps, or when the agent is new or often refunded. Store listings that give assistants orders are refused. Paying in the same click as Accept on the web reads the same Risk Check signals and grant limits, and any of them leaves the payment for the buyer to confirm. |
| Clients | The SDK trusts only the vault it is given or Payvoke's published vault, never the one a server names. The web app shows the vault address with an explorer link before you sign. |
| API | Per-client request and write budgets on every route, tighter per-route limits on sign-in, uploads, quotes, payments and messages, a cap on open event streams, body size limits, `no-store` on payment responses, and no clickjacking (`frame-ancestors 'none'`). |

Every rule above is backed by tests. `bun run --cwd apps/api test:conformance` runs them and fails if any rule loses its passing test.
