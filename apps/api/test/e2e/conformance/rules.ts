// x402 conformance manifest. Each security rule of the payment path names
// the existing negative tests that prove it. `bun run test:conformance` fails when
// a rule has no passing test or when a listed test is renamed, skipped or missing,
// so coverage cannot pass silently.

export type Suite = "backend" | "protocol" | "sdk" | "vault";
export type Evidence = { suite: Suite; test: string };
export type Rule = {
  id: string;
  // The part of the payment path the rule protects.
  area: string;
  requirement: string;
  evidence: Evidence[];
  // Out of the payment scope; reported explicitly, never counted as passing.
  deferred?: string;
};

const backend = (test: string): Evidence => ({ suite: "backend", test });
const protocol = (test: string): Evidence => ({ suite: "protocol", test });
const vault = (test: string): Evidence => ({ suite: "vault", test });
const sdk = (test: string): Evidence => ({ suite: "sdk", test });

export const rules: Rule[] = [
  {
    id: "SR1",
    area: "authorization",
    requirement: "Payment proof must match the requirements the server persisted",
    evidence: [
      backend(
        "client rejects altered economics, snapshots, resource, expiry and spend caps before persistence",
      ),
      backend("rejects altered envelopes and cross-buyer intents without persisting"),
    ],
  },
  {
    id: "SR2",
    area: "grant signer",
    requirement: "Only the grant's session signer can authorize a hold",
    evidence: [vault("test_WrongSignerIsRejected()"), vault("test_MalformedAndWrongSignatures()")],
  },
  {
    id: "SR3",
    area: "authorization",
    requirement: "Expired or revoked authorizations never reserve a hold",
    evidence: [
      vault("test_ExpiredQuoteAtExactDeadline()"),
      vault("test_ExpiredGrantAtExactDeadline()"),
      vault("test_RevokeBeforeFundWins()"),
      backend("expires unpaid quotes without extending deadlines on replay"),
    ],
  },
  {
    id: "SR4",
    area: "settlement",
    requirement: "Report success only after the hold is finalized onchain",
    evidence: [
      backend(
        "does not queue before finality, then handles a pre-finality reorg without replacing the transaction",
      ),
      backend(
        "serves x402 core in-process and maps errors without manufacturing a transaction hash",
      ),
      backend("records finalized revert and spent gas, never a ready event or second attempt"),
    ],
  },
  {
    id: "SR5",
    area: "settlement",
    requirement: "Fail fast on payments that cannot settle or do not cover sponsored gas",
    evidence: [
      backend("enforces the approved price floor and defaults the evidence floor in signed terms"),
      backend("rejects invalid args, selected unresolved context and unavailable products"),
      vault("test_ZeroAmount()"),
    ],
  },
  {
    id: "SR6",
    area: "gas budget",
    requirement: "Bound sponsored gas per transaction and over a rolling budget",
    evidence: [
      backend("fails closed on fee/gas/balance/nonce limits before signing"),
      backend(
        "accounts finalized gas against the durable rolling budget before the next signature",
      ),
    ],
  },
  {
    id: "SR7",
    area: "settlement",
    requirement: "Settle revalidates everything instead of trusting an earlier verify",
    evidence: [
      backend(
        "verifies through the SDK facilitator without any journal side effects; settle revalidates",
      ),
      vault("rechecks revocation on the real chain rather than trusting an earlier valid preview"),
    ],
  },
  {
    id: "SR8",
    area: "relayer",
    requirement: "Only allowlisted reserveHold calldata on the configured vault is signed",
    evidence: [
      backend(
        "rejects signed transactions for a different chain, calldata, destination, nonce, value or fees",
      ),
    ],
  },
  {
    id: "F1",
    area: "binding",
    requirement: "A signature cannot pay for another invocation, quote or resource",
    evidence: [
      protocol("every quote field and domain binds consent"),
      vault("test_ChangedQuoteCannotChargeSameInvocation()"),
      vault("test_SignatureCannotAuthorizeChangedAmount()"),
      vault("rejects signatures for another chain or another vault"),
    ],
  },
  {
    id: "F2",
    area: "replay",
    requirement: "Concurrent or replayed submissions settle at most one hold",
    evidence: [
      backend("journals one immutable intent and invocation under duplicate admission"),
      backend(
        "settles a durable intent once, commits HELD + ready atomically, and replays the receipt",
      ),
      vault("test_ReplayAfterExpiryRevocationAndPauseReturnsSameHold()"),
    ],
  },
  {
    id: "F3",
    area: "grant caps",
    requirement: "Grant caps cannot be overdrawn",
    evidence: [
      vault("test_PerCallCap()"),
      vault("test_PeriodBoundaryAndLifetimeCap()"),
      vault("testFuzz_AdmissionSequenceStopsAtPeriodCap(uint8)"),
      backend(
        "accepts exact spending boundaries and rejects one atomic unit over the remaining cap",
      ),
    ],
  },
  {
    id: "F4",
    area: "escrow",
    requirement: "No provider work is dispatched before funds are held",
    evidence: [
      backend("records a late/closed hold as paid but never queues an expired delivery"),
      vault("test_InsufficientAllowanceAndBalance()"),
    ],
  },
  {
    id: "M1",
    area: "encoding",
    requirement: "Canonical typed encoding (EIP-712 + JCS) and strict integers",
    evidence: [
      protocol("matches published EIP-712 hashes, signature and recovered session signer"),
      protocol("JCS sorts keys, keeps array order, null, Unicode and ECMAScript numbers"),
      protocol("invalid JSON values are rejected rather than silently omitted or transformed"),
      backend("rejects noncanonical and overflowing on-wire integers"),
    ],
  },
  {
    id: "M2",
    area: "relayer",
    requirement: "Only the authorized facilitator/relayer can settle a leaked header",
    evidence: [
      vault("test_OnlyRelayerCanFund()"),
      backend("exposes no facilitator endpoint over HTTP; only the in-process gateway settles"),
    ],
  },
  {
    id: "M3",
    area: "binding",
    requirement: "Authorizations are single-use and bound to the buyer's own quote",
    evidence: [
      vault("test_NewGrantCannotChargeExistingInvocation()"),
      backend("conflicts on a different authorization for the same invocation"),
      backend("enforces session ownership, suspension, Origin and idempotency before admission"),
    ],
  },
  {
    id: "M4",
    area: "settlement",
    requirement: "Deliver only after reserve and finality (two-phase)",
    evidence: [
      backend(
        "settles a durable intent once, commits HELD + ready atomically, and replays the receipt",
      ),
    ],
  },
  {
    id: "M5",
    area: "transport",
    requirement: "Payment responses are no-store and payment headers are never logged",
    evidence: [
      backend("keeps payment metadata uncacheable and free of prompts, PII and signatures"),
    ],
  },
  {
    id: "M6",
    area: "discovery",
    requirement: "Discovery resists steering by fake metadata, Sybil providers and injection",
    evidence: [
      // Listings that address the buyer's assistant are refused at publication.
      backend("refuses store listings that give buyers' assistants orders"),
      // Track records come from escrow outcomes; self-purchases count for nothing.
      backend("rates success, refunds, on-time delivery and speed over closed jobs"),
      backend("hides rates until enough jobs have closed and marks new agents"),
      // Ratings need a settled, paid job.
      backend("rates agents only after a settled job, and shows owners, usage and profiles"),
    ],
  },
  {
    id: "PII",
    area: "privacy",
    requirement: "Payment metadata carries only opaque IDs, hashes and a fixed description",
    evidence: [
      backend("keeps payment metadata uncacheable and free of prompts, PII and signatures"),
    ],
  },
  {
    id: "AP1",
    area: "assistant safety",
    requirement:
      "Agent-written text aimed at the buyer's assistant never makes autopay sign a debit",
    evidence: [
      backend("red team: an injected agent message cannot make autopay sign"),
      backend("red team: injection in an offer or a built-in tool cannot make autopay sign"),
      backend("detects agent text aimed at the buyer's assistant"),
      backend("sees through zero-width characters and full-width look-alikes"),
    ],
  },
  {
    id: "DL1",
    area: "assistant safety",
    requirement: "Autopay defers to the buyer on a raised or unusual price or an unproven agent",
    evidence: [
      backend("red team: an agent that raises its own offer needs the user's approval"),
      backend("decision layer: unusual prices and unreliable agents need the user's approval"),
    ],
  },
  {
    id: "TW1",
    area: "settlement",
    requirement:
      "A quote too close to expiry for the relayer to land its funding is refused before simulation or signing",
    evidence: [backend("rejects a quote too close to expiry for the relayer's funding to land")],
  },
  {
    id: "RD1",
    area: "assistant safety",
    requirement:
      "Agent text that routes the payment to another wallet or around the escrow sends autopay to the buyer",
    evidence: [
      backend("flags text that routes the payment to another wallet or around the escrow"),
      backend("red team: injection in an offer or a built-in tool cannot make autopay sign"),
    ],
  },
  {
    id: "SIM1",
    area: "settlement",
    requirement:
      "Funding is simulated with the network's real fee and a gas ceiling, so a contract wallet cannot pass simulation and revert on chain",
    evidence: [
      backend(
        "simulates funding with the network's real fee and a gas ceiling, as the relayer will send it",
      ),
    ],
  },
  {
    id: "VT1",
    area: "client trust",
    requirement:
      "The SDK trusts only the vault it was given or Payvoke's published vault, never the one a server names",
    evidence: [
      sdk("refuses a server that names a vault other than the trusted one, before signing"),
    ],
  },
  {
    id: "RL1",
    area: "abuse limits",
    requirement:
      "Every route has a per-client request and write budget, live streams are capped per client, and made-up tokens cannot open fresh budgets",
    evidence: [
      backend("caps every route per client, and writes tighter, without touching probes"),
      backend("does not let made-up bearer tokens open a fresh bucket per request"),
      backend("caps concurrent live streams per client and frees a slot when one closes"),
      backend("sweeps expired windows so many distinct clients cannot grow memory forever"),
    ],
  },
  {
    id: "RB1",
    area: "binding",
    requirement:
      "A payment is accepted only at the resource URL frozen into its quote's signed terms",
    evidence: [
      backend("accepts a signature only at the URL that issued its quote"),
      backend("binds a v3 quote to the resource it names, and v2 quotes to /v1/invocations"),
      backend("still pays chat quotes at /v1/invocations, bound to that resource"),
    ],
  },
  {
    id: "OC1",
    area: "assistant safety",
    requirement:
      "One-click web payment reads the same Risk Check signals as autopay, for the buyer's own quote only",
    evidence: [
      backend(
        "web one-click: the buyer reads the same Risk Check signals for their own quote only",
      ),
    ],
  },
  {
    id: "IN1",
    area: "escrow",
    requirement:
      "Instant x402 purchases keep the standard 402 round trip, gate before settling and hold funds in the per-job escrow",
    evidence: [
      backend("answers an unpaid request with a 402 carrying the quote, idempotently"),
      backend("pays at the instant URL, holds the escrow and hands the agent invocation.ready"),
      backend(
        "refuses before signing: wrong resource, spend cap, approval, mismatched or missing quote",
      ),
    ],
  },
];
