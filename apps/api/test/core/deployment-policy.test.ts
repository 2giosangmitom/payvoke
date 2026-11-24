import assert from "node:assert/strict";
import { it } from "bun:test";
import { deploymentPolicyProblems } from "#core/payments/deployment-policy";

const vault = "0xc8d77919e1D9A473eB8D45C729613943eaF6f034";
const limits = {
  vault,
  feeCapBps: 1000,
  maxQuoteLifetimeSeconds: 600,
  maxHoldSeconds: 604800,
  minFundingWindowSeconds: 30,
};
const good = {
  vault: vault.toLowerCase(),
  feeBps: 500,
  feeRecipient: "0x9C42011419bc46C5820f1c8Bf3E71E9919fBC427",
  quoteLifetimeSeconds: 300,
  maxHoldSeconds: 7 * 86400,
  resolutionGraceSeconds: 3600,
  minGrossAmount: 100000n,
};

it("accepts a policy inside the vault limits", () => {
  assert.deepEqual(deploymentPolicyProblems(good, limits), []);
});

const broken: [string, Partial<typeof good>, RegExp][] = [
  ["another vault", { vault: "0x1111111111111111111111111111111111111111" }, /vault/],
  ["a fee over the cap", { feeBps: 1001 }, /feeBps/],
  [
    "a zero fee recipient",
    { feeRecipient: "0x0000000000000000000000000000000000000000" },
    /feeRecipient/,
  ],
  [
    "a quote lifetime over the vault maximum",
    { quoteLifetimeSeconds: 601 },
    /quoteLifetimeSeconds/,
  ],
  [
    "a quote that cannot outlive the funding window",
    { quoteLifetimeSeconds: 30 },
    /funding window/,
  ],
  ["a hold shorter than quote + grace", { maxHoldSeconds: 3900 }, /maxHoldSeconds/],
  ["a hold over the vault maximum", { maxHoldSeconds: 604801 }, /maxHoldSeconds/],
  ["no resolution grace", { resolutionGraceSeconds: 0 }, /resolutionGraceSeconds/],
  ["a zero price floor", { minGrossAmount: 0n }, /minGrossAmount/],
];
for (const [name, change, problem] of broken)
  it(`rejects ${name}`, () => {
    const problems = deploymentPolicyProblems({ ...good, ...change }, limits);
    assert.ok(
      problems.some((p) => problem.test(p)),
      problems.join("; "),
    );
  });
