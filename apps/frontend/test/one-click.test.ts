import assert from "node:assert/strict";
import { afterEach, it } from "bun:test";
import type { CommandRevision } from "@/src/features/chat/api";
import {
  payIfClear,
  payOnAccept,
  riskReason,
  setPayOnAccept,
  type RiskSignal,
} from "@/src/features/payments/one-click";
import { paysOnSubmit } from "@/src/features/store/instant-hire";

// Records which steps ran, so a refusal can be shown to sign nothing.
function steps(options: { signals?: RiskSignal[]; risk?: Error; ready?: Error; pay?: Error }) {
  const calls: string[] = [];
  return {
    calls,
    run: {
      risk: async () => {
        calls.push("risk");
        if (options.risk) throw options.risk;
        return options.signals ?? [];
      },
      ready: async () => {
        calls.push("ready");
        if (options.ready) throw options.ready;
        return 7n;
      },
      pay: async (epoch: bigint) => {
        calls.push(`pay:${epoch}`);
        if (options.pay) throw options.pay;
      },
    },
  };
}

it("pays in the same click when Risk Check is clean and the limits cover the price", async () => {
  const { calls, run } = steps({});
  assert.deepEqual(await payIfClear(run), { paid: true });
  assert.deepEqual(calls.sort(), ["pay:7", "ready", "risk"]);
});

it("holds a flagged quote for the buyer and signs nothing", async () => {
  const { calls, run } = steps({ signals: ["new_agent", "price_raised"] });
  const attempt = await payIfClear(run);
  assert.equal(attempt.paid, false);
  assert.deepEqual(!attempt.paid && attempt.held.signals, ["new_agent", "price_raised"]);
  assert.ok(!calls.some((call) => call.startsWith("pay")));
});

it("holds when Risk Check cannot answer, rather than paying blind", async () => {
  const { calls, run } = steps({ risk: new Error("offline") });
  const attempt = await payIfClear(run);
  assert.equal(attempt.paid, false);
  assert.match(!attempt.paid ? attempt.held.reason : "", /Risk Check is unavailable/);
  assert.ok(!calls.some((call) => call.startsWith("pay")));
});

it("holds with the reason when the limits or the balance do not cover the price", async () => {
  const { calls, run } = steps({ ready: new Error("Grant spending limits exceeded.") });
  const attempt = await payIfClear(run);
  assert.deepEqual(attempt, { paid: false, held: { reason: "Grant spending limits exceeded." } });
  assert.ok(!calls.some((call) => call.startsWith("pay")));
});

it("reports a failed or declined signature as held, so the job card can pay again", async () => {
  const { run } = steps({ pay: new Error("You declined the request in your wallet.") });
  assert.deepEqual(await payIfClear(run), {
    paid: false,
    held: { reason: "You declined the request in your wallet." },
  });
});

it("explains every Risk Check signal in plain words", () => {
  const signals: RiskSignal[] = [
    "payment_pressure",
    "price_raised",
    "price_spike",
    "refund_rate",
    "new_agent",
  ];
  for (const signal of signals) assert.ok(riskReason[signal].length > 20, signal);
});

const store = new Map<string, string>();
const original = globalThis.localStorage;
afterEach(() => {
  store.clear();
  Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true });
});

it("pays on accept by default and remembers when the buyer turns it off", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
  assert.equal(payOnAccept(), true);
  setPayOnAccept(false);
  assert.equal(payOnAccept(), false);
  setPayOnAccept(true);
  assert.equal(payOnAccept(), true);
});

it("keeps paying on accept when storage is blocked", () => {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get() {
      throw new Error("SecurityError");
    },
  });
  assert.equal(payOnAccept(), true);
  setPayOnAccept(false);
});

it("pays an instant command on submit only at the fixed price the buyer saw", () => {
  const fixed = { instantGrossAmount: "500000", instantTiers: null } as unknown as CommandRevision;
  assert.equal(paysOnSubmit(fixed, { grossAmount: "500000" }), true);
  assert.equal(paysOnSubmit(fixed, { grossAmount: "600000" }), false);
  const tiered = {
    instantGrossAmount: "500000",
    instantTiers: [{ minInputBytes: 20480, amount: "800000" }],
  } as unknown as CommandRevision;
  assert.equal(paysOnSubmit(tiered, { grossAmount: "500000" }), false);
});
