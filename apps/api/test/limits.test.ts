import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, it } from "bun:test";
import { Hono } from "hono";
import { PrismaPg } from "@prisma/adapter-pg";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { PrismaClient } from "#core/db";
import { startTestPostgres, type TestPostgres } from "#test/kit/database";
import type { AppEnv } from "../src/http/context";
import { memoryRateStore, rateLimit } from "../src/http/limits";
import { eventStream } from "../src/http/sse";

let postgres: TestPostgres;
let db: PrismaClient;

const config = (overrides: Record<string, string>) =>
  loadConfig({
    DATABASE_URL: postgres.connectionString,
    REDIS_URL: "redis://127.0.0.1:1",
    WEB_ORIGIN: "https://app.payvoke.test",
    API_ORIGIN: "https://api.payvoke.test",
    BETTER_AUTH_SECRET: randomBytes(48).toString("base64"),
    LOG_LEVEL: "silent",
    ...overrides,
  });

beforeAll(async () => {
  postgres = await startTestPostgres();
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: postgres.connectionString, max: 1 }),
  });
});
afterAll(async () => {
  await db?.$disconnect();
  await postgres?.stop();
});

it("caps every route per client, and writes tighter, without touching probes", async () => {
  const app = createApp(
    config({ RATE_LIMIT_PER_MINUTE: "5", RATE_LIMIT_WRITES_PER_MINUTE: "2" }),
    db,
  );
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await app.request("/v1/openui/catalog")).status);
    assert.deepEqual(statuses.slice(0, 5), [200, 200, 200, 200, 200]);
    assert.equal(statuses[5], 429);
    const limited = await app.request("/v1/openui/catalog");
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.deepEqual(await limited.json(), { error: "RATE_LIMITED" });
    // Probes stay reachable while the client is limited.
    assert.equal((await app.request("/healthz")).status, 200);

    const writes = createApp(
      config({ RATE_LIMIT_PER_MINUTE: "100", RATE_LIMIT_WRITES_PER_MINUTE: "2" }),
      db,
    );
    try {
      const post = () =>
        writes.request("/v1/threads", {
          method: "POST",
          headers: { origin: "https://app.payvoke.test", "content-type": "application/json" },
          body: "{}",
        });
      assert.notEqual((await post()).status, 429);
      assert.notEqual((await post()).status, 429);
      assert.equal((await post()).status, 429);
      // Reads still have budget left.
      assert.equal((await writes.request("/v1/openui/catalog")).status, 200);
    } finally {
      await writes.close();
    }
  } finally {
    await app.close();
  }
});

it("does not let made-up bearer tokens open a fresh bucket per request", async () => {
  // A network client (with a socket address) is counted by address, whatever
  // token prefix it claims; only in-process calls are counted per token.
  const store = memoryRateStore();
  const app = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("cradle", { rateStore: store, config: { TRUSTED_PROXY_HOPS: 1 } } as never);
      await next();
    })
    .get("/x", rateLimit("probe", 2), (c) => c.text("ok"));
  const call = (token: string) =>
    app.request("/x", {
      headers: { authorization: `Bearer pvb_${token}.secret`, "x-forwarded-for": "203.0.113.7" },
    });
  const statuses = [];
  for (const token of ["0123456789abcdef", "1123456789abcdef", "2123456789abcdef"])
    statuses.push((await call(token)).status);
  assert.deepEqual(statuses, [200, 200, 429]);
});

it("caps concurrent live streams per client and frees a slot when one closes", async () => {
  const app = new Hono<AppEnv>()
    .use(async (c, next) => {
      c.set("cradle", { config: { STREAMS_PER_CLIENT: 2, TRUSTED_PROXY_HOPS: 0 } } as never);
      await next();
    })
    .get("/events", (c) =>
      eventStream(c, "no-store", async (stream) => {
        while (stream.open) await Bun.sleep(5);
      }),
    );
  const first = await app.request("/events");
  const second = await app.request("/events");
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  const third = await app.request("/events");
  assert.equal(third.status, 429);
  assert.deepEqual(await third.json(), { error: "TOO_MANY_STREAMS" });
  await first.body!.cancel();
  await Bun.sleep(20);
  const again = await app.request("/events");
  assert.equal(again.status, 200);
  await second.body!.cancel();
  await again.body!.cancel();
});

it("sweeps expired windows so many distinct clients cannot grow memory forever", async () => {
  const store = memoryRateStore();
  for (let i = 0; i < 10_000; i++) await store.hit(`k${i}`, 1);
  await Bun.sleep(5);
  // The next hit sweeps every expired window; a fresh key starts at 1.
  assert.equal(await store.hit("fresh", 60000), 1);
  assert.equal(await store.hit("k0", 60000), 1);
});
