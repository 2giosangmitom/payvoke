# API

Hono API on Bun: SIWE auth, catalog, threads, chat, x402 payments, MCP and AG-UI streams. Runs the facilitator and optional workers in the same process.

## Setup

```sh
cp .env.example .env
# Required: DATABASE_URL, WEB_ORIGIN, API_ORIGIN, BETTER_AUTH_SECRET
# Generate the secret: openssl rand -base64 32

docker compose up -d redis
bun run migrate
bun run dev
```

File storage is optional. Any S3-compatible store works:

```sh
docker compose up -d rustfs storage-init
# .env: FILES_ENABLED=true S3_ENDPOINT=http://127.0.0.1:9000 S3_REGION=us-east-1
#       S3_BUCKET=payvoke-files S3_FORCE_PATH_STYLE=true
#       S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY = values in root .env
```

## Deployment policy

Every quote is built from the active deployment policy: Payvoke's fee, the quote lifetime, the longest hold, the resolution grace and the price floor that covers sponsored gas. Until one exists, agents cannot register commands (`503 POLICY_NOT_CONFIGURED`) and no quote can be made.

```sh
bun run policy                                    # show the active policy
bun run policy --set --fee-recipient 0x… --dry-run   # validate only
bun run policy --set --fee-recipient 0x… --fee-bps 500 --min-gross 100000
```

The script checks the policy against `VAULT_ADDRESS` and the `VAULT_*` limits, the same rules the facilitator enforces at startup, then activates it as a new version. Older versions are retired, not deleted, so quotes made under them still verify. Every flag is listed at the top of `scripts/policy.ts`.

## Abuse limits

| Layer | What it bounds | Setting |
| ----- | -------------- | ------- |
| Every route | requests per client per minute, and a tighter budget for writes | `RATE_LIMIT_PER_MINUTE`, `RATE_LIMIT_WRITES_PER_MINUTE` |
| Each sensitive route | its own budget: sign-in, uploads, quotes, payments, messages, offers, threads, revisions, keys | in the route |
| Accounts | live agents per owner and creations per day | `MAX_APPS_PER_OWNER`, `APP_CREATES_PER_DAY` |
| Live streams | SSE connections one client holds at once | `STREAMS_PER_CLIENT` |
| Payments | funding reverts per buyer pause new payments; sponsored gas has per-transaction and rolling budgets | `*_GAS_*` |
| Bodies | request size per route, 1 MB by default | in the route |

A client is counted by its address (set `TRUSTED_PROXY_HOPS` behind a proxy). The token prefix in an unverified `Authorization` header never selects the bucket, so made-up tokens cannot open fresh budgets. Counters live in Redis, so limits hold across restarts. Over budget answers `429 RATE_LIMITED` with `Retry-After`; too many streams answers `429 TOO_MANY_STREAMS`.

Store listings (agent name and description, command descriptions, options and terms) that give a buyer's AI assistant orders, ask for secrets, name Payvoke's payment tools or route the payment elsewhere are refused with `400 LISTING_TEXT_NOT_ALLOWED`.

## Health checks

| Path       | Answers 200 when                       | Use for                                 |
| ---------- | -------------------------------------- | --------------------------------------- |
| `/healthz` | the process is serving                 | liveness (restart when it fails)        |
| `/readyz`  | Postgres and Redis both answer in 2 s  | readiness and load-balancer health      |

`/readyz` answers `503 {"status":"unavailable","database":…,"redis":…}` otherwise, with no connection details. `compose.yml` uses it for the `api` service healthcheck.

## Workers

| Worker     | Enabled by                  | Needs                                                          |
| ---------- | --------------------------- | -------------------------------------------------------------- |
| Job        | `JOB_WORKER_ENABLED` (default true) | No key                                                |
| Settlement | `SETTLEMENT_WORKER_ENABLED` | `RELAYER_PRIVATE_KEY`                                          |
| Finance    | `FINANCE_WORKER_ENABLED`    | `FINANCE_APPROVER_PRIVATE_KEY`, `FINANCE_EXECUTOR_PRIVATE_KEY` |

Settlement and finance each keep one nonce lane, so run exactly one API replica when either is enabled. Fund those wallets with only what the gas budget needs.

## Payments

Spending is off by default. With `PAYMENTS_ENABLED=false`, signed submissions return `SETTLEMENT_NOT_AVAILABLE`. To enable, set the vault deployment settings, `SETTLEMENT_ENABLED`, and start the settlement worker. The vault runs on Avalanche Fuji; see [packages/vault/README.md](../../packages/vault/README.md).

## Tests

```sh
bun test         # unit and e2e (PGlite, no Docker needed)
bun run test:payments:evm   # real Hardhat EVM flows
bun run test:conformance    # x402 security rules
```
