// Signed late-delivery terms, shared by the API, which settles by them, and
// by clients, which check a quote's resolveBy against them before signing.
//
// A delivery after its deadline is settled by the first tier it falls within:
// `refundBps` of the price goes back to the buyer and the rest is released
// after review. Past the last tier it is refunded in full, and a delivery
// window with nothing delivered closes there, so the deadline plus the last
// tier is the latest the agent may deliver. While late, an agent that signed
// `idleSeconds` must report progress at least that often or be refunded.
//
// Two shapes are accepted. `{ graceSeconds, refundBps }` predates tiers and
// reads as a single tier without a progress requirement.
export type LateTier = { withinSeconds: number; refundBps: number };
export type LatePolicy = { tiers: LateTier[]; idleSeconds: number | null };

export const MAX_LATE_TIERS = 8;
export const MIN_IDLE_SECONDS = 60;
const FULL = 10_000;

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const exactly = (value: Record<string, unknown>, required: string[], optional: string[] = []) =>
  required.every((key) => key in value) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;

// The policy, or null when it is absent or malformed.
export function readLatePolicy(value: unknown): LatePolicy | null {
  if (!record(value)) return null;
  if (exactly(value, ["graceSeconds", "refundBps"]))
    return integer(value.graceSeconds, 1) && integer(value.refundBps, 0, FULL)
      ? {
          tiers: [{ withinSeconds: value.graceSeconds, refundBps: value.refundBps }],
          idleSeconds: null,
        }
      : null;
  if (!exactly(value, ["tiers"], ["idleSeconds"])) return null;
  const { tiers, idleSeconds } = value;
  if (!Array.isArray(tiers) || tiers.length < 1 || tiers.length > MAX_LATE_TIERS) return null;
  if (idleSeconds !== undefined && !integer(idleSeconds, MIN_IDLE_SECONDS)) return null;
  const parsed: LateTier[] = [];
  for (const tier of tiers) {
    if (!record(tier) || !exactly(tier, ["withinSeconds", "refundBps"])) return null;
    const { withinSeconds, refundBps } = tier;
    if (!integer(withinSeconds, 1) || !integer(refundBps, 0, FULL)) return null;
    // Later tiers cover more lateness and never refund less.
    const previous = parsed[parsed.length - 1];
    if (previous && (withinSeconds <= previous.withinSeconds || refundBps < previous.refundBps))
      return null;
    parsed.push({ withinSeconds, refundBps });
  }
  return { tiers: parsed, idleSeconds: idleSeconds ?? null };
}

// Absent is valid: any late delivery is then refunded in full.
export const validLatePolicy = (value: unknown) =>
  value === undefined || readLatePolicy(value) !== null;

// How long after a deadline a delivery is still accepted.
export const lateWindowSeconds = (policy: LatePolicy | null) =>
  policy ? policy.tiers[policy.tiers.length - 1]!.withinSeconds : 0;

// Basis points of the price refunded for a delivery late by `lateBy` seconds.
export function lateRefundBps(policy: LatePolicy | null, lateBy: bigint) {
  const tier = policy?.tiers.find((item) => lateBy < BigInt(item.withinSeconds));
  return tier ? tier.refundBps : FULL;
}
