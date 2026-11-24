# Payvoke frontend

TanStack Start app with Vite and Nitro for server-side rendering. Talks to the API through a typed Hono RPC client.

```sh
bun run --cwd apps/frontend dev        # http://localhost:3000
bun run --cwd apps/frontend build
bun run --cwd apps/frontend typecheck
bun run --cwd apps/frontend test
```

## Deploy to Vercel

Import the repository with these settings:

- **Root Directory:** `apps/frontend`
- **Framework Preset:** `TanStack Start`
- **Build Command / Output Directory:** leave as framework defaults
- **Install Command:** leave at the detected Bun workspace default

Set these Vercel build variables and redeploy:

| Variable           | Payvoke production value         |
| ------------------ | -------------------------------- |
| `API_PROXY_TARGET` | `https://payvoke.up.railway.app` |
| `VITE_API_ORIGIN`  | `https://payvoke.xyz`            |

Set the backend's `WEB_ORIGIN` to the same canonical web origin (`https://payvoke.xyz`).
Nitro rewrites `/v1/**` and `/mcp` to the backend; browser requests must use the
web origin so the SIWE and session cookies stay first-party. Redirect other
frontend hostnames to the canonical domain before users sign in.
