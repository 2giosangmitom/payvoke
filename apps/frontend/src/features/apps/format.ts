import { lateWindowSeconds, readLatePolicy } from "@payvoke/shared/x402";
import type { CommandRevision } from "@/src/features/chat/api";

export function formatDuration(seconds: number) {
  return seconds >= 3600
    ? `${Math.round(seconds / 360) / 10} h`
    : seconds >= 60
      ? `${Math.round(seconds / 60)} min`
      : `${seconds} s`;
}

export function formatUsdc(atomic: string | null | undefined, maximumFractionDigits = 4) {
  if (!atomic) return "—";
  return `${(Number(atomic) / 1_000_000).toLocaleString(undefined, {
    maximumFractionDigits,
  })} USDC`;
}

// Bots price each request with an offer; a command may cap that price.
export function formatCommandPrice(revision: CommandRevision | null | undefined) {
  if (!revision) return "—";
  return revision.maxGrossAmount
    ? `Priced by offer · up to ${formatUsdc(revision.maxGrossAmount)}`
    : "Priced by offer";
}

// The signed late-delivery terms in a few words, or null when any late
// delivery is refunded in full.
export function formatLatePolicy(terms: { latePolicy?: unknown } | null | undefined) {
  const late = readLatePolicy(terms?.latePolicy);
  if (!late) return null;
  const tiers = late.tiers
    .map(
      (tier, index) =>
        `${index ? "" : "late "}< ${formatDuration(tier.withinSeconds)}: ${
          tier.refundBps ? `${tier.refundBps / 100}% back` : "no refund"
        }`,
    )
    .join(" · ");
  return late.idleSeconds
    ? `${tiers} · must report every ${formatDuration(late.idleSeconds)}`
    : tiers;
}

// The expected delivery time and, with late tiers, the latest it may arrive.
export function formatDelivery(deliverySeconds: number, terms?: { latePolicy?: unknown } | null) {
  const late = lateWindowSeconds(readLatePolicy(terms?.latePolicy));
  return late
    ? `${formatDuration(deliverySeconds)}, up to ${formatDuration(deliverySeconds + late)}`
    : formatDuration(deliverySeconds);
}
