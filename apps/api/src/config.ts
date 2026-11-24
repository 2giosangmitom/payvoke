import { z } from "zod";
import { envBoolean, envInteger, envString, loadEnv, type DeploymentEnv } from "#core/runtime";
import { storageEnv } from "#core/storage";

const optionalText = () => envString().optional();
const optionalInteger = () => envInteger().optional();

const schema = z.object({
  HOST: envString().default("127.0.0.1"),
  PORT: envInteger().default(3001),
  LOG_LEVEL: envString().default("info"),
  // Reverse proxies in front of the API that append X-Forwarded-For. 0 trusts
  // no header and limits by socket address. Set 1 behind one TLS proxy.
  TRUSTED_PROXY_HOPS: envInteger({ min: 0, max: 5 }).default(0),
  // Baseline abuse limits on every route, per client and minute (0 = off),
  // and live event streams (SSE) one client may hold open at once.
  RATE_LIMIT_PER_MINUTE: envInteger({ min: 0, max: 100000 }).default(1200),
  RATE_LIMIT_WRITES_PER_MINUTE: envInteger({ min: 0, max: 100000 }).default(300),
  STREAMS_PER_CLIENT: envInteger({ min: 0, max: 1000 }).default(16),
  // Housekeeping: auto-archive agents offline this many days, delete unused
  // accounts this many days old, and remove unreferenced storage objects.
  // Abuse limits on agent creation: live agents per owner, and create
  // attempts per owner per day.
  MAX_APPS_PER_OWNER: envInteger({ min: 1, max: 1000 }).default(3),
  APP_CREATES_PER_DAY: envInteger({ min: 1, max: 1000 }).default(5),
  CLEANUP_ENABLED: envBoolean().default(true),
  STALE_APP_DAYS: envInteger({ min: 1, max: 365 }).default(7),
  UNUSED_ACCOUNT_DAYS: envInteger({ min: 1, max: 365 }).default(14),
  DATABASE_URL: envString(),
  // Postgres connections per process; the API and its workers share them.
  DATABASE_POOL_MAX: envInteger({ min: 1, max: 50 }).default(5),
  // Wake-ups, job queues and the shared rate-limit store; not a source of truth.
  REDIS_URL: envString(),
  API_ORIGIN: envString(),
  WEB_ORIGIN: envString(),
  BETTER_AUTH_SECRET: envString(),
  CHAIN_ID: envInteger().default(43113),
  USDC_ADDRESS: envString().default("0x5425890298aed601595a70AB815c96711a31Bc65"),
  VAULT_ADDRESS: optionalText(),
  // true runs the in-process facilitator and needs the vault deployment below.
  PAYMENTS_ENABLED: envBoolean().default(false),
  // false = verify/preview only. true durably journals new submissions for the
  // settlement worker; journaling signs nothing.
  SETTLEMENT_ENABLED: envBoolean().default(false),
  // Vault deployment (packages/vault/ignition/deployments), required by the
  // facilitator and both signing workers.
  RPC_URL: optionalText(),
  RELAYER_ADDRESS: optionalText(),
  EXPECTED_VAULT_CODE_HASH: optionalText(),
  VAULT_FEE_CAP_BPS: optionalInteger(),
  VAULT_MAX_QUOTE_LIFETIME_SECONDS: optionalInteger(),
  VAULT_MAX_HOLD_SECONDS: optionalInteger(),
  // Seconds of quote lifetime a payment needs left to be admitted, so the
  // relayer's funding lands before the buyer's authorization expires.
  MIN_FUNDING_WINDOW_SECONDS: envInteger({ min: 0, max: 300 }).default(30),
  // S3-compatible file storage; FILES_ENABLED=true requires the S3_* settings.
  ...storageEnv,
  FILE_MAX_BYTES: envInteger({ min: 1, max: 1073741824 }).default(26214400),
  FILE_UPLOAD_TTL_SECONDS: envInteger({ min: 60, max: 3600 }).default(600),
  FILE_DOWNLOAD_TTL_SECONDS: envInteger({ min: 30, max: 3600 }).default(300),
  // Free pre-sale buyer messages per chat thread between paid invocations.
  PRESALE_MESSAGE_LIMIT: envInteger({ min: 1, max: 500 }).default(20),

  // --- Workers, run inside this process ---
  // Keyless: delivery verification and upload cleanup.
  JOB_WORKER_ENABLED: envBoolean().default(true),
  // Signs and sends job funding and relayed grant changes with the relayer key.
  SETTLEMENT_WORKER_ENABLED: envBoolean().default(false),
  RELAYER_PRIVATE_KEY: optionalText(),
  // First block scanned for finalized holds (the vault deployment block).
  DEPLOYMENT_START_BLOCK: optionalText(),
  // Automatic refunds and releases with two distinct wallets.
  FINANCE_WORKER_ENABLED: envBoolean().default(false),
  FINANCE_APPROVER_PRIVATE_KEY: optionalText(),
  FINANCE_EXECUTOR_PRIVATE_KEY: optionalText(),
  // Gas budgets: integer strings in wei. Each signing wallet has its own.
  SETTLEMENT_GAS_MAX_LIMIT: optionalText(),
  SETTLEMENT_GAS_MAX_FEE_PER_GAS: optionalText(),
  SETTLEMENT_GAS_MAX_PRIORITY_FEE_PER_GAS: optionalText(),
  SETTLEMENT_GAS_MAX_TRANSACTION_COST: optionalText(),
  SETTLEMENT_GAS_MAX_OUTSTANDING_COST: optionalText(),
  SETTLEMENT_GAS_WINDOW_SECONDS: optionalInteger(),
  SETTLEMENT_GAS_MAX_WINDOW_COST: optionalText(),
  FINANCE_GAS_MAX_LIMIT: optionalText(),
  FINANCE_GAS_MAX_FEE_PER_GAS: optionalText(),
  FINANCE_GAS_MAX_PRIORITY_FEE_PER_GAS: optionalText(),
  FINANCE_GAS_MAX_TRANSACTION_COST: optionalText(),
  FINANCE_GAS_MAX_OUTSTANDING_COST: optionalText(),
  FINANCE_GAS_WINDOW_SECONDS: optionalInteger(),
  FINANCE_GAS_MAX_WINDOW_COST: optionalText(),
});

export type Config = Readonly<z.output<typeof schema>>;

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  return loadEnv(schema, source);
}

// The full vault deployment. Missing values fail startup instead of silently
// disabling a check.
export function deploymentConfig(config: Config): DeploymentEnv {
  const value = {
    API_ORIGIN: config.API_ORIGIN,
    RPC_URL: config.RPC_URL,
    VAULT_ADDRESS: config.VAULT_ADDRESS,
    RELAYER_ADDRESS: config.RELAYER_ADDRESS,
    EXPECTED_VAULT_CODE_HASH: config.EXPECTED_VAULT_CODE_HASH,
    VAULT_FEE_CAP_BPS: config.VAULT_FEE_CAP_BPS,
    VAULT_MAX_QUOTE_LIFETIME_SECONDS: config.VAULT_MAX_QUOTE_LIFETIME_SECONDS,
    VAULT_MAX_HOLD_SECONDS: config.VAULT_MAX_HOLD_SECONDS,
  };
  if (Object.values(value).some((entry) => entry === undefined))
    throw new Error("Payments require the vault deployment configuration");
  return {
    ...value,
    MIN_FUNDING_WINDOW_SECONDS: config.MIN_FUNDING_WINDOW_SECONDS,
  } as DeploymentEnv;
}

// A signing worker's gas budget; every value is required and none is inferred.
export function gasBudget(config: Config, wallet: "SETTLEMENT" | "FINANCE") {
  const integer = (name: string) => {
    const value = config[`${wallet}_GAS_${name}` as keyof Config];
    if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value))
      throw new Error("Invalid worker policy");
    return BigInt(value);
  };
  const windowSeconds = config[`${wallet}_GAS_WINDOW_SECONDS`];
  if (windowSeconds === undefined) throw new Error("Invalid worker policy");
  return {
    maxGasLimit: integer("MAX_LIMIT"),
    maxFeePerGas: integer("MAX_FEE_PER_GAS"),
    maxPriorityFeePerGas: integer("MAX_PRIORITY_FEE_PER_GAS"),
    maxTransactionCost: integer("MAX_TRANSACTION_COST"),
    maxOutstandingCost: integer("MAX_OUTSTANDING_COST"),
    windowSeconds,
    maxWindowCost: integer("MAX_WINDOW_COST"),
  };
}
