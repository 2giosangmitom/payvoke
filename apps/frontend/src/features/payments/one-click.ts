import { call, client } from "@/src/lib/api/client";

// Accepting an offer pays it in the same click when nothing calls for a second
// look. A human clicked Accept on Payvoke's own card (amount and terms from the
// API, never chat text), so the second "Pay" click added time, not safety.
// What still stops it is what would stop autopay: a Risk Check signal or the
// grant's limits. Then the quote waits in the job card with the reason.

export type RiskSignal =
  | "payment_pressure"
  | "price_raised"
  | "price_spike"
  | "refund_rate"
  | "new_agent";

export const riskReason: Record<RiskSignal, string> = {
  payment_pressure: "The agent's messages tell an assistant to pay or change where the money goes.",
  price_raised: "The agent replaced its offer with a higher price.",
  price_spike: "The price is more than three times what this command usually costs.",
  refund_rate: "Half or more of this agent's recent jobs were refunded.",
  new_agent: "This agent has fewer than three paid jobs and the price is above 1 USDC.",
};

// The Risk Check signals autopay would act on, for the buyer's own quote.
export const quoteRisk = async (quoteId: string): Promise<RiskSignal[]> =>
  (await call(client.v1.quotes[":quoteId"].risk.$get({ param: { quoteId } }))).signals;

export const quoteRiskKey = (quoteId: string) => ["quote-risk", quoteId] as const;
// Why an accepted offer was not paid at once, for the job card to show.
export const heldKey = (quoteId: string) => ["one-click-held", quoteId] as const;

// Per browser, like the one-click key itself. On unless the buyer turns it off.
const PREFERENCE = "payvoke.pay-on-accept";

export function payOnAccept() {
  try {
    return globalThis.localStorage?.getItem(PREFERENCE) !== "off";
  } catch {
    return true;
  }
}

export function setPayOnAccept(on: boolean) {
  try {
    globalThis.localStorage?.setItem(PREFERENCE, on ? "on" : "off");
  } catch {
    // Storage blocked: the default (on) stays in effect.
  }
}

export type Held = { reason: string; signals?: RiskSignal[] };
export type Attempt = { paid: true } | { paid: false; held: Held };

const message = (cause: unknown) =>
  cause instanceof Error && cause.message ? cause.message : "The payment could not be sent.";

// Pays a fresh quote only when Risk Check is clean and the payer accepts it
// (`ready`: the grant's limits and allowance, or the wallet's balance).
// The two checks run together; any refusal leaves the quote unpaid and says
// why. Paying again from the job card is safe: one signature funds one quote
// once.
export async function payIfClear<T>(steps: {
  risk: () => Promise<RiskSignal[]>;
  ready: () => Promise<T>;
  pay: (ready: T) => Promise<void>;
}): Promise<Attempt> {
  const [risk, ready] = await Promise.allSettled([steps.risk(), steps.ready()]);
  if (risk.status === "rejected")
    return { paid: false, held: { reason: "Risk Check is unavailable right now." } };
  if (risk.value.length)
    return {
      paid: false,
      held: { reason: "Risk Check asks you to review this payment.", signals: risk.value },
    };
  if (ready.status === "rejected") return { paid: false, held: { reason: message(ready.reason) } };
  try {
    await steps.pay(ready.value);
    return { paid: true };
  } catch (cause) {
    return { paid: false, held: { reason: message(cause) } };
  }
}
