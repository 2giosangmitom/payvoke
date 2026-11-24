import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "hono/bun";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { Redis } from "#core/queue";
import { PayloadTooLargeError } from "../errors";
import type { AppEnv } from "./context";

export const maxBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new PayloadTooLargeError("PAYLOAD_TOO_LARGE");
    },
  });

// The limit for routes that set none. Hono's body limit buffers a chunked body
// whole, so NDJSON streams skip it: their route reads incrementally and stops
// at its own bound.
export const defaultBodyLimit = (maxSize: number) => {
  const limit = maxBody(maxSize);
  return createMiddleware(async (c, next) => {
    if (c.req.header("content-type")?.split(";")[0].trim() === "application/x-ndjson")
      return next();
    return limit(c, next);
  });
};

// Fixed-window counters per client address and route. The store is Redis when
// the server has one, so limits hold across replicas; tests and tools count in
// process memory. No proxy headers are trusted.
export type RateStore = { hit(key: string, windowMs: number): Promise<number> };

// Expired windows are swept once the map grows past this, so a flood of
// distinct clients cannot grow process memory without bound.
const MEMORY_SWEEP_AT = 10_000;

export function memoryRateStore(): RateStore {
  const windows = new Map<string, { count: number; resetAt: number }>();
  return {
    async hit(key, windowMs) {
      const now = Date.now();
      if (windows.size >= MEMORY_SWEEP_AT)
        for (const [name, window] of windows) if (window.resetAt <= now) windows.delete(name);
      const current = windows.get(key);
      if (!current || current.resetAt <= now) {
        windows.set(key, { count: 1, resetAt: now + windowMs });
        return 1;
      }
      return ++current.count;
    },
  };
}

export function redisRateStore(redis: Redis): RateStore {
  return {
    async hit(key, windowMs) {
      const name = `payvoke-rl:${key}`;
      // One command per request, atomic with the expiry of the window's first hit.
      return (await redis.send("EVAL", [
        "local c = redis.call('INCR', KEYS[1]) if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end return c",
        "1",
        name,
        String(windowMs),
      ])) as number;
    },
  };
}

// The client address. Behind N trusted reverse proxies (TRUSTED_PROXY_HOPS),
// the Nth address from the right of X-Forwarded-For is the client: proxies
// append, so entries left of it are client-controlled and never trusted.
// Without this every request behind a proxy shares one address and one limit.
export const clientAddress = (c: Context<AppEnv>) => {
  const hops = c.var.cradle?.config?.TRUSTED_PROXY_HOPS ?? 0;
  if (hops > 0) {
    const chain = (c.req.header("x-forwarded-for") ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const client = chain[chain.length - hops];
    if (client) return client;
  }
  try {
    return getConnInfo(c).remote.address ?? "local";
  } catch {
    // app.request() in tests has no socket.
    return "local";
  }
};
const address = clientAddress;

// `max` requests per `windowMs` for one signed-in account. Place it after
// requireAccount. Unlike the per-address limit, a new IP does not reset it.
export const accountLimit = (
  name: string,
  limit: number | ((config: AppEnv["Variables"]["cradle"]["config"]) => number),
  windowMs: number,
) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const account = c.var.account;
    const max = typeof limit === "number" ? limit : limit(c.var.cradle.config);
    if (account) {
      let count = 0;
      try {
        count = await c.var.cradle.rateStore.hit(`${name}:acct:${account.id}`, windowMs);
      } catch {
        count = 0;
      }
      if (count > max) {
        c.header("Retry-After", String(Math.ceil(windowMs / 1000)));
        return c.json({ error: "RATE_LIMITED" }, 429);
      }
    }
    await next();
  });

// `max` requests per `windowMs` per client address, for slow-moving abuse
// such as mass sign-ups that a per-minute window cannot see.
export const addressLimit = (name: string, max: number, windowMs: number) =>
  createMiddleware<AppEnv>(async (c, next) => {
    let count = 0;
    try {
      count = await c.var.cradle.rateStore.hit(`${name}:${address(c)}`, windowMs);
    } catch {
      count = 0;
    }
    if (count > max) {
      c.header("Retry-After", String(Math.ceil(windowMs / 1000)));
      return c.json({ error: "RATE_LIMITED" }, 429);
    }
    await next();
  });

// The key a client is counted under. A request from the network is counted
// by its address only: the token prefix in its Authorization header is not
// verified yet, so keying on it would let a client mint a fresh bucket per
// request with made-up tokens. MCP tools call the API in process, without a
// socket ("local"); those are counted per buyer token, since the outer /mcp
// request was already counted by address.
export const clientKey = (c: Context<AppEnv>) => {
  const from = address(c);
  if (from !== "local") return from;
  const token = /^Bearer (pv[bk]_[a-f0-9]{16})\./.exec(c.req.header("authorization") ?? "")?.[1];
  return token ?? from;
};

// `max` requests per minute for one route and client. A store error lets the request
// through rather than failing it; the limit is abuse control, not accounting.
export const rateLimit = (name: string, max: number) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const { rateStore } = c.var.cradle;
    let count = 0;
    try {
      count = await rateStore.hit(`${name}:${clientKey(c)}`, 60000);
    } catch {
      count = 0;
    }
    if (count > max) {
      c.header("Retry-After", "60");
      return c.json({ error: "RATE_LIMITED" }, 429);
    }
    await next();
  });

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Never limited: liveness and readiness probes, and CORS preflights.
const UNLIMITED = new Set(["/healthz", "/readyz"]);

// The baseline every route gets on top of its own limit: requests per minute
// per client, and a tighter budget for writes. A route without a specific
// limit (a search, an SSE reconnect loop, a provider report) is still bounded.
// Configured by RATE_LIMIT_PER_MINUTE and RATE_LIMIT_WRITES_PER_MINUTE; 0
// turns a budget off.
let proxyWarned = false;
export const globalLimits = createMiddleware<AppEnv>(async (c, next) => {
  if (c.req.method === "OPTIONS" || UNLIMITED.has(c.req.path)) return next();
  const { rateStore, config, log } = c.var.cradle;
  // Behind a proxy without TRUSTED_PROXY_HOPS every client shares the proxy's
  // address and one budget; say so once instead of failing silently.
  if (!proxyWarned && !config.TRUSTED_PROXY_HOPS && c.req.header("x-forwarded-for")) {
    proxyWarned = true;
    log.warn(
      "Requests carry X-Forwarded-For but TRUSTED_PROXY_HOPS is 0: all clients share one rate-limit budget",
    );
  }
  const key = clientKey(c);
  const budgets: [string, number][] = [["all", config.RATE_LIMIT_PER_MINUTE]];
  if (WRITE_METHODS.has(c.req.method))
    budgets.push(["writes", config.RATE_LIMIT_WRITES_PER_MINUTE]);
  for (const [name, max] of budgets) {
    if (!max) continue;
    let count = 0;
    try {
      count = await rateStore.hit(`global-${name}:${key}`, 60000);
    } catch {
      count = 0;
    }
    if (count > max) {
      c.header("Retry-After", "60");
      return c.json({ error: "RATE_LIMITED" }, 429);
    }
  }
  await next();
});

// Concurrent live streams (SSE) per client in this process. Each open stream
// holds a socket and polls the database, so an unbounded number of them is a
// cheap way to exhaust both. The API runs as one replica (see compose.yml).
const openStreams = new Map<string, number>();
export function acquireStream(c: Context<AppEnv>): (() => void) | null {
  const max = c.var.cradle?.config?.STREAMS_PER_CLIENT ?? 0;
  if (!max) return () => {};
  // Streams open only after authentication, so they are counted per account
  // (buyer streams) or per agent (the app-key feed): users behind one shared
  // address do not compete for the same slots.
  const appId = c.req.param("appId");
  const key = c.var.account?.id
    ? `account:${c.var.account.id}`
    : appId
      ? `app:${appId}`
      : clientKey(c);
  const open = openStreams.get(key) ?? 0;
  if (open >= max) return null;
  openStreams.set(key, open + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (openStreams.get(key) ?? 1) - 1;
    if (left <= 0) openStreams.delete(key);
    else openStreams.set(key, left);
  };
}
