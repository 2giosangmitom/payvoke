// Shows or activates the deployment policy: the fee, quote lifetime, hold
// limits and price floor every quote is built from. Without an active policy
// no agent can register commands and no quote can be made.
//
//   bun run policy                       print the active policy
//   bun run policy --set [flags]         validate and activate a new version
//
// Flags for --set (each falls back to the active policy, then to a default):
//   --version <id>             unique name for this version (default: a timestamp)
//   --fee-bps <n>              Payvoke fee in basis points        (default 500 = 5%)
//   --fee-recipient <0x..>     where the fee goes                 (required the first time)
//   --quote-lifetime <s>       seconds a quote can be paid         (default 300)
//   --max-hold <s>             longest hold, quote to resolveBy    (default 7 days)
//   --resolution-grace <s>     time after review for a decision    (default 1 hour)
//   --min-gross <atomic USDC>  price floor covering sponsored gas  (default 100000 = 0.10 USDC)
//   --dry-run                  validate and print, change nothing
//
// The vault is VAULT_ADDRESS, and the limits are VAULT_FEE_CAP_BPS,
// VAULT_MAX_QUOTE_LIFETIME_SECONDS and VAULT_MAX_HOLD_SECONDS from the API's
// environment: the same rules the facilitator enforces at startup. The old
// version is kept, only retired, so quotes made under it still verify.
import { parseArgs } from "node:util";
import { getAddress } from "viem";
import { createDatabase } from "#core/db";
import {
  deploymentPolicyProblems,
  type DeploymentPolicyInput,
} from "#core/payments/deployment-policy";

const { values } = parseArgs({
  options: {
    set: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    version: { type: "string" },
    "fee-bps": { type: "string" },
    "fee-recipient": { type: "string" },
    "quote-lifetime": { type: "string" },
    "max-hold": { type: "string" },
    "resolution-grace": { type: "string" },
    "min-gross": { type: "string" },
  },
  strict: true,
});

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const integer = (name: string, value: string) => {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) throw new Error(`${name} must be a whole number`);
  return Number(value);
};

const db = createDatabase(env("DATABASE_URL"), 1);
try {
  const active = await db.deploymentPolicy.findUnique({ where: { activeSlot: "active" } });
  const show = (label: string, policy: object) =>
    console.log(
      `${label}\n${JSON.stringify(policy, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}`,
    );

  if (!values.set) {
    if (!active) {
      console.log(
        "No active deployment policy. Create one with: bun run policy --set --fee-recipient 0x…",
      );
      process.exitCode = 1;
    } else
      show("Active deployment policy", {
        ...active,
        minGrossAmount: active.minGrossAmount.toFixed(0),
      });
  } else {
    const limits = {
      vault: env("VAULT_ADDRESS"),
      feeCapBps: integer("VAULT_FEE_CAP_BPS", env("VAULT_FEE_CAP_BPS")),
      maxQuoteLifetimeSeconds: integer(
        "VAULT_MAX_QUOTE_LIFETIME_SECONDS",
        env("VAULT_MAX_QUOTE_LIFETIME_SECONDS"),
      ),
      maxHoldSeconds: integer("VAULT_MAX_HOLD_SECONDS", env("VAULT_MAX_HOLD_SECONDS")),
      minFundingWindowSeconds: integer(
        "MIN_FUNDING_WINDOW_SECONDS",
        process.env.MIN_FUNDING_WINDOW_SECONDS || "30",
      ),
    };
    const pick = (
      flag: string | undefined,
      current: number | undefined,
      fallback: number,
      name: string,
    ) => (flag !== undefined ? integer(name, flag) : (current ?? fallback));
    const recipient = values["fee-recipient"] ?? active?.feeRecipient;
    if (!recipient) throw new Error("--fee-recipient is required for the first policy");
    const next: DeploymentPolicyInput = {
      vault: getAddress(limits.vault),
      feeBps: pick(values["fee-bps"], active?.feeBps, 500, "--fee-bps"),
      feeRecipient: recipient,
      quoteLifetimeSeconds: pick(
        values["quote-lifetime"],
        active?.quoteLifetimeSeconds,
        300,
        "--quote-lifetime",
      ),
      maxHoldSeconds: pick(values["max-hold"], active?.maxHoldSeconds, 7 * 24 * 3600, "--max-hold"),
      resolutionGraceSeconds: pick(
        values["resolution-grace"],
        active?.resolutionGraceSeconds,
        3600,
        "--resolution-grace",
      ),
      minGrossAmount:
        values["min-gross"] !== undefined
          ? BigInt(integer("--min-gross", values["min-gross"]))
          : active
            ? BigInt(active.minGrossAmount.toFixed(0))
            : 100000n,
    };
    const problems = deploymentPolicyProblems(next, limits);
    if (problems.length) throw new Error(`Policy rejected:\n- ${problems.join("\n- ")}`);
    const version = values.version ?? `policy-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    const row = { ...next, feeRecipient: getAddress(next.feeRecipient), version };
    if (values["dry-run"]) {
      show("Valid policy (dry run, nothing changed)", row);
    } else {
      await db.$transaction(async (tx) => {
        if (active)
          await tx.deploymentPolicy.update({
            where: { version: active.version },
            data: { activeSlot: null },
          });
        await tx.deploymentPolicy.create({
          data: { ...row, activeSlot: "active", minGrossAmount: row.minGrossAmount.toString() },
        });
      });
      show(
        active ? `Activated ${version}, retired ${active.version}` : `Activated ${version}`,
        row,
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
