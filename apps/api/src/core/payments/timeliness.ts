import {
  lateRefundBps as refundForLateness,
  lateWindowSeconds,
  readLatePolicy,
  type LatePolicy,
} from "@payvoke/shared/x402";
import type { PrismaClient } from "#core/db";

export type Evidence = {
  id: string;
  artifactVersion: number;
  evidenceLevel: string;
  observedAt: Date;
  accessInterruptionSeconds: number;
};
// A buyer's in-scope revision. `dueAt` is null on revisions made before
// revisions had their own deadline; those answer to the quote's deadline.
export type RevisionWindow = { targetArtifactVersion: number | null; dueAt: Date | null };
// Signs of life from the agent: its latest report on any run of the job, and
// whether it is waiting on the buyer, which never counts as idle.
export type Activity = { lastReportAt: Date | null; waitingOnBuyer: boolean };

// The signed late-delivery terms, or null when any late delivery is refunded in full.
export function latePolicy(terms: unknown): LatePolicy | null {
  if (!terms || typeof terms !== "object") return null;
  return readLatePolicy((terms as { latePolicy?: unknown }).latePolicy);
}

// Basis points of the price refunded for a delivery late by `lateBy` seconds.
export const lateRefundBps = (terms: unknown, lateBy: bigint) =>
  refundForLateness(latePolicy(terms), lateBy);

const seconds = (date: Date) => BigInt(Math.ceil(date.getTime() / 1000));

export type Timeliness =
  // Still inside a delivery window: nothing to decide yet.
  | { state: "pending" }
  // A window closed with nothing delivered for it: its last late tier passed,
  // or, while late, the agent stopped reporting progress.
  | {
      state: "missing";
      reason: "auto_not_delivered" | "auto_revision_not_delivered" | "auto_stalled";
    }
  // At least one delivery arrived after its deadline; `lateBy` is the worst miss.
  | { state: "late"; lateBy: bigint; latest: Evidence }
  | { state: "on_time"; latest: Evidence };

// Judges each delivery against its own window. The first delivery answers to
// the quote's deadline. A revision is answered by the first delivery of a
// newer artifact, which answers to the revision's own deadline, so fixing
// work after the original deadline is not "late". `evidence` must already be
// limited to deliveries that meet the signed evidence floor.
//
// A window stays open past its deadline for the signed late window. While
// late, an agent that signed `idleSeconds` must keep reporting: silence that
// long (counted from the deadline at the earliest) closes the window early.
export function deliveryTimeliness(input: {
  deliveryDeadline: number;
  evidence: Evidence[];
  revisions: RevisionWindow[];
  now: bigint;
  late?: LatePolicy | null;
  activity?: Activity;
}): Timeliness {
  const deadline = BigInt(input.deliveryDeadline);
  const late = input.late ?? null;
  const window = BigInt(lateWindowSeconds(late));
  const lastReport = input.activity?.lastReportAt ? seconds(input.activity.lastReportAt) : null;
  // Whether a window due at `due` with nothing delivered is still open.
  const open = (due: bigint): "open" | "closed" | "stalled" => {
    if (input.now < due) return "open";
    if (input.now >= due + window) return "closed";
    if (late?.idleSeconds && !input.activity?.waitingOnBuyer) {
      const since = lastReport !== null && lastReport > due ? lastReport : due;
      if (input.now >= since + BigInt(late.idleSeconds)) return "stalled";
    }
    return "open";
  };
  const evidence = [...input.evidence].sort(
    (a, b) => a.observedAt.getTime() - b.observedAt.getTime(),
  );
  const first = evidence[0];
  if (!first) {
    const state = open(deadline);
    if (state === "open") return { state: "pending" };
    return {
      state: "missing",
      reason: state === "stalled" ? "auto_stalled" : "auto_not_delivered",
    };
  }
  let lateBy: bigint | null = null;
  const miss = (observed: bigint, due: bigint) => {
    if (observed < due) return;
    const by = observed - due;
    lateBy = lateBy === null || by > lateBy ? by : lateBy;
  };
  miss(seconds(first.observedAt), deadline);
  for (const revision of input.revisions) {
    const target = revision.targetArtifactVersion ?? 0;
    const due = revision.dueAt ? seconds(revision.dueAt) : deadline;
    const answer = evidence.find((item) => item.artifactVersion > target);
    if (answer) {
      miss(seconds(answer.observedAt), due);
      continue;
    }
    const state = open(due);
    if (state === "open") return { state: "pending" };
    return {
      state: "missing",
      reason: state === "stalled" ? "auto_stalled" : "auto_revision_not_delivered",
    };
  }
  const latest = evidence[evidence.length - 1];
  return lateBy === null ? { state: "on_time", latest } : { state: "late", lateBy, latest };
}

// Every delivery and revision of one invocation, oldest first, and the
// agent's latest sign of life, as the timeliness rule needs them.
export async function deliveryRecord(
  db: Pick<
    PrismaClient,
    "paymentDeliveryEvidence" | "invocationRevision" | "providerRun" | "invocation"
  >,
  invocationId: string,
) {
  const [evidence, revisions, runs, invocation] = await Promise.all([
    db.paymentDeliveryEvidence.findMany({
      where: { invocationId },
      orderBy: [{ observedAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        artifactVersion: true,
        evidenceLevel: true,
        observedAt: true,
        accessInterruptionSeconds: true,
      },
    }),
    db.invocationRevision.findMany({
      where: { invocationId },
      orderBy: { createdAt: "asc" },
      select: { targetArtifactVersion: true, dueAt: true },
    }),
    db.providerRun.aggregate({
      where: { invocationId },
      _max: { lastReportAt: true, acknowledgedAt: true },
    }),
    db.invocation.findUnique({ where: { id: invocationId }, select: { executionStatus: true } }),
  ]);
  const { lastReportAt, acknowledgedAt } = runs._max;
  const activity: Activity = {
    lastReportAt:
      lastReportAt && acknowledgedAt
        ? lastReportAt > acknowledgedAt
          ? lastReportAt
          : acknowledgedAt
        : (lastReportAt ?? acknowledgedAt),
    waitingOnBuyer: invocation?.executionStatus === "WAITING_BUYER",
  };
  return { evidence, revisions, activity };
}
