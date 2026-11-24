import { getAddress, isAddress, zeroAddress } from "viem";

// The commercial terms every quote is built from: the vault, Payvoke's fee,
// quote lifetime, hold limits and the price floor that covers sponsored gas.
export type DeploymentPolicyInput = {
  vault: string;
  feeBps: number;
  feeRecipient: string;
  quoteLifetimeSeconds: number;
  maxHoldSeconds: number;
  resolutionGraceSeconds: number;
  // Atomic USDC (6 decimals).
  minGrossAmount: bigint;
};

// The vault's immutable limits (VAULT_* settings) a policy must fit inside.
export type VaultLimits = {
  vault: string;
  feeCapBps: number;
  maxQuoteLifetimeSeconds: number;
  maxHoldSeconds: number;
  // A quote must outlive the funding window, or none could ever be paid.
  minFundingWindowSeconds?: number;
};

// Every rule a policy breaks, empty when it is acceptable. The facilitator
// refuses to serve payments with a policy that breaks any of them, and the
// `policy` script refuses to activate one.
export function deploymentPolicyProblems(
  policy: DeploymentPolicyInput,
  limits: VaultLimits,
): string[] {
  const problems: string[] = [];
  const int = (value: number) => Number.isSafeInteger(value);
  if (!isAddress(policy.vault) || getAddress(policy.vault) !== getAddress(limits.vault))
    problems.push("vault does not match VAULT_ADDRESS");
  if (!int(policy.feeBps) || policy.feeBps < 0 || policy.feeBps > limits.feeCapBps)
    problems.push(`feeBps must be between 0 and the vault fee cap (${limits.feeCapBps})`);
  if (!isAddress(policy.feeRecipient) || getAddress(policy.feeRecipient) === zeroAddress)
    problems.push("feeRecipient must be a non-zero address");
  if (
    !int(policy.quoteLifetimeSeconds) ||
    policy.quoteLifetimeSeconds <= 0 ||
    policy.quoteLifetimeSeconds > limits.maxQuoteLifetimeSeconds
  )
    problems.push(
      `quoteLifetimeSeconds must be between 1 and the vault maximum (${limits.maxQuoteLifetimeSeconds})`,
    );
  const window = limits.minFundingWindowSeconds ?? 30;
  if (int(policy.quoteLifetimeSeconds) && policy.quoteLifetimeSeconds <= window)
    problems.push(
      `quoteLifetimeSeconds must exceed the funding window (MIN_FUNDING_WINDOW_SECONDS, ${window}s), or no quote could be paid`,
    );
  if (!int(policy.resolutionGraceSeconds) || policy.resolutionGraceSeconds <= 0)
    problems.push("resolutionGraceSeconds must be positive");
  if (
    !int(policy.maxHoldSeconds) ||
    policy.maxHoldSeconds <= policy.quoteLifetimeSeconds + policy.resolutionGraceSeconds ||
    policy.maxHoldSeconds > limits.maxHoldSeconds
  )
    problems.push(
      `maxHoldSeconds must exceed quoteLifetimeSeconds + resolutionGraceSeconds and stay within the vault maximum (${limits.maxHoldSeconds})`,
    );
  if (policy.minGrossAmount <= 0n) problems.push("minGrossAmount must be positive");
  return problems;
}
