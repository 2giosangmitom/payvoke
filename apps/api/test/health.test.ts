import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, it } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { PrismaClient } from "#core/db";
import { PrismaPg } from "@prisma/adapter-pg";
import { startTestPostgres, type TestPostgres } from "#test/kit/database";

let postgres: TestPostgres;
let db: PrismaClient;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  postgres = await startTestPostgres();
  db = new PrismaClient({
    adapter: new PrismaPg({ connectionString: postgres.connectionString, max: 1 }),
  });
  const config = loadConfig({
    DATABASE_URL: postgres.connectionString,
    // Unused: the test passes in-process signals without Redis.
    REDIS_URL: "redis://127.0.0.1:1",
    WEB_ORIGIN: "https://app.payvoke.test",
    API_ORIGIN: "https://api.payvoke.test",
    BETTER_AUTH_SECRET: randomBytes(48).toString("base64"),
    LOG_LEVEL: "silent",
  });
  app = createApp(config, db);
});
afterAll(async () => {
  await app?.close();
  await postgres?.stop();
});

it("answers liveness without touching dependencies, never cached", async () => {
  const response = await app.request("/healthz");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

it("reports ready while the database answers", async () => {
  const response = await app.request("/readyz");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ready", database: true, redis: true });
});

it("reports unavailable, without connection details, when the database is down", async () => {
  const broken = new PrismaClient({
    adapter: new PrismaPg({ connectionString: "postgresql://x:y@127.0.0.1:1/none", max: 1 }),
  });
  const config = loadConfig({
    DATABASE_URL: "postgresql://x:y@127.0.0.1:1/none",
    REDIS_URL: "redis://127.0.0.1:1",
    WEB_ORIGIN: "https://app.payvoke.test",
    API_ORIGIN: "https://api.payvoke.test",
    BETTER_AUTH_SECRET: randomBytes(48).toString("base64"),
    LOG_LEVEL: "silent",
  });
  const down = createApp(config, broken);
  try {
    const response = await down.request("/readyz");
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.deepEqual(body, { status: "unavailable", database: false, redis: true });
    assert.ok(!JSON.stringify(body).includes("127.0.0.1"));
  } finally {
    await down.close();
  }
});
