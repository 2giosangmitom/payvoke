import { z } from "zod";
import { MAX_LATE_TIERS, MIN_IDLE_SECONDS } from "@payvoke/shared/x402";
import { BadRequestError } from "../../errors";
import { isInvalidTiers, parseInstantTiers, type InstantTier } from "../x402/pricing";
import { minEvidenceLevels } from "#core/payments/evidence";
import { timestamp, usdcAmount } from "../schemas";
import {
  COMMAND_OPTION_TYPES,
  commandPositional,
  compileCommandInput,
  normalizeTerms,
  parseCommandOptions,
  safeName,
  text,
  validCommandName,
  validateCommandInputSchema,
  validateTerms,
} from "../apps/schema";

export const KEY_SCOPES = [
  "products:write",
  "events:read",
  "events:ack",
  "reports:write",
  "files:write",
  "messages:write",
  "offers:write",
] as const;
export type KeyScope = (typeof KEY_SCOPES)[number];

const visibility = z.enum(["PUBLIC", "PRIVATE"]);
const appName = z
  .string()
  .refine((value) => text(value, 120) && safeName(value))
  .transform((value) => value.trim());
const appDescription = z
  .string()
  .max(2000)
  .transform((value) => value.trim() || null);

export const newAppBody = z
  .object({
    name: appName,
    description: appDescription.optional(),
    // New agents start private; publishing needs a connected agent.
    visibility: visibility.default("PRIVATE"),
    clientRequestId: z.string().refine((value) => text(value, 128)),
  })
  .transform(({ clientRequestId, description, ...fields }) => ({
    clientRequestId,
    fields: { ...fields, description: description ?? null },
  }));
export type NewApp = z.output<typeof newAppBody>;

export const appPatchBody = z.object({
  name: appName.optional(),
  description: appDescription.nullable().optional(),
  visibility: visibility.optional(),
});
export type AppPatch = z.output<typeof appPatchBody>;
// The first failing field decides the public code.
export const appPatchCodes = {
  name: "INVALID_APP_NAME",
  description: "INVALID_APP_DESCRIPTION",
  visibility: "INVALID_VISIBILITY",
};

// Agent pictures: small raster images, sent as the raw request body.
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const IMAGE_MAX_BYTES = 1024 * 1024;

// App keys never expire, like a bot token: they work until reset or revoked.
export const keyRequestBody = z.object({
  scopes: z
    .array(z.enum(KEY_SCOPES))
    .min(1)
    .refine((scopes) => new Set(scopes).size === scopes.length)
    .default([...KEY_SCOPES]),
});

// Shape of a command definition; the service checks options, schema and terms.
export const commandBody = z
  .object({
    name: z.string(),
    description: z.string(),
    options: z.unknown(),
    positionalParameter: z.string().nullable().optional(),
    // Prices come from the bot's offers; this required cap bounds them.
    maxAmount: z.string(),
    // Optional fixed price for buying the command over x402 without a chat.
    instantAmount: z.string().nullable().optional(),
    // Optional higher instant prices by input size; checked by parseCommandBody.
    instantTiers: z.unknown().optional(),
    terms: z.unknown(),
    expectedRevisionId: z.string().optional(),
  })
  .strict();
export type CommandBody = z.infer<typeof commandBody>;
// Unknown keys (path "") and the identity fields fail as INVALID_COMMAND.
export const commandCodes = {
  "": "INVALID_COMMAND",
  name: "INVALID_COMMAND",
  description: "INVALID_COMMAND",
  positionalParameter: "INVALID_POSITIONAL_PARAMETER",
  maxAmount: "INVALID_MAX_AMOUNT",
  instantAmount: "INVALID_INSTANT_AMOUNT",
  instantTiers: "INVALID_INSTANT_TIERS",
};
// The whole command list, checked item by item by the service.
export const commandListBody = z.array(z.unknown());

// The documented command definition: what parseCommandBody accepts in full.
const instantTier = z
  .object({
    minInputBytes: z.number().int().min(1),
    amount: usdcAmount,
  })
  .meta({ id: "InstantTier" });
const commandName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/)
  .meta({
    description: "Lowercase slash-command name; `help`, `cancel` and `status` are reserved.",
  });
const count = z.number().int().min(0);
export const commandOption = z
  .object({
    name: commandName,
    description: z.string().max(200).optional(),
    type: z.enum(COMMAND_OPTION_TYPES),
    required: z.boolean().optional(),
    choices: z
      .array(z.union([z.string(), z.number()]))
      .min(1)
      .max(50)
      .optional()
      .meta({ description: "Allowed values; strings for STRING, numbers for INTEGER and NUMBER." }),
    min: count.optional(),
    max: count.optional(),
    minLength: count.optional(),
    maxLength: count.optional(),
    accept: z
      .array(z.string())
      .min(1)
      .max(20)
      .optional()
      .meta({ description: "FILE only: allowed MIME types; `image/*` wildcards work." }),
    maxBytes: z.number().int().positive().optional().meta({ description: "FILE only." }),
    multiple: z.boolean().optional().meta({ description: "FILE only: accept up to 10 files." }),
  })
  .meta({
    id: "CommandOption",
    description:
      "One argument of a slash command. Payvoke compiles the options into a JSON Schema.",
  });
export const commandTerms = z
  .object({
    deliverySeconds: z
      .number()
      .int()
      .positive()
      .meta({ description: "Longest time to deliver; an offer may only shorten it." }),
    reviewSeconds: z
      .number()
      .int()
      .min(0)
      .meta({ description: "How long the buyer has to review before funds release." }),
    revisionPolicy: z.object({
      maxIncluded: count.meta({ description: "In-scope revisions included in the price." }),
      description: z.string().min(1).max(1000),
    }),
    refundPolicy: z.string().min(1).max(2000),
    sideEffects: z.string().min(1).max(2000),
    dataUse: z.string().min(1).max(2000),
    verification: z
      .object({ minEvidence: z.enum(minEvidenceLevels) })
      .optional()
      .meta({ description: "Evidence floor that gates release. Defaults to `SIGN`." }),
    latePolicy: z
      .union([
        z
          .object({
            tiers: z
              .array(
                z.object({
                  withinSeconds: z.number().int().positive().meta({
                    description: "This tier covers a delivery late by less than this.",
                  }),
                  refundBps: z.number().int().min(0).max(10000).meta({
                    description:
                      "Share of the price refunded for such a delivery, in basis points.",
                  }),
                }),
              )
              .min(1)
              .max(MAX_LATE_TIERS)
              .meta({
                description:
                  "Ascending `withinSeconds`; `refundBps` never decreases. The last tier's `withinSeconds` is the latest a delivery is accepted after the deadline.",
              }),
            idleSeconds: z.number().int().min(MIN_IDLE_SECONDS).optional().meta({
              description:
                "While late, report progress at least this often or the job is refunded in full.",
            }),
          })
          .strict(),
        z
          .object({
            graceSeconds: z.number().int().positive(),
            refundBps: z.number().int().min(0).max(10000),
          })
          .strict()
          .meta({ description: "Older single-tier form: one tier of `graceSeconds`." }),
      ])
      .optional()
      .meta({
        description:
          "Optional. Without it any late delivery is refunded in full. With it, the job may run past its deadline up to the last tier: a delivery in a tier refunds that tier's `refundBps` and releases the rest after review.",
      }),
  })
  .meta({
    id: "CommandTerms",
    description:
      "Terms every quote of the command signs. Delivery, the late window, review, resolution grace and quote lifetime together must fit the deployment's maximum hold.",
  });
export const commandDefinition = z
  .object({
    name: commandName,
    description: z.string().min(1).max(2000),
    options: z.array(commandOption).min(1).max(25),
    positionalParameter: z.string().nullable().optional().meta({
      description:
        "STRING option that receives free text typed after the command. Defaults to the first required string option; null or empty for none.",
    }),
    maxAmount: usdcAmount.meta({
      description:
        "Required cap on every offer for this command, in atomic USDC. Buyers see it before they chat.",
    }),
    instantAmount: usdcAmount.nullable().optional().meta({
      description:
        "Optional fixed price, in atomic USDC, at which buyers can hire this command over x402 without a chat (`POST /v1/x402/apps/{appId}/commands/{name}`). At least the deployment floor and at most `maxAmount`. FILE options take files the buyer uploaded beforehand. Omit or null for chat offers only.",
    }),
    instantTiers: z.array(instantTier).max(5).nullable().optional().meta({
      description:
        "Optional higher instant prices for bigger inputs, needs `instantAmount`. The input size is the UTF-8 bytes of every string argument plus the size of every file argument; the highest tier whose `minInputBytes` it reaches sets the price, else `instantAmount`. Tiers rise in both size and price and stay within `maxAmount`.",
    }),
    terms: commandTerms,
    expectedRevisionId: z.string().optional().meta({
      description: "Updates only: fails with REVISION_CONFLICT unless this is the active revision.",
    }),
  })
  .meta({ id: "CommandDefinition" });

export const commandRevision = z
  .object({
    id: z.string(),
    commandId: z.string(),
    options: z.array(commandOption),
    inputSchema: z
      .record(z.string(), z.unknown())
      .meta({ description: "JSON Schema (2020-12) compiled from the options." }),
    outputSchema: z.record(z.string(), z.unknown()).nullable(),
    positionalParameter: z.string().nullable(),
    maxGrossAmount: usdcAmount.nullable(),
    instantGrossAmount: usdcAmount
      .nullable()
      .meta({ description: "The fixed x402 price, or null when the command is chat-only." }),
    instantTiers: z
      .array(instantTier)
      .nullable()
      .meta({ description: "Higher instant prices by input size, or null." }),
    terms: commandTerms,
    deliverySeconds: z.number().int(),
    reviewSeconds: z.number().int(),
    createdAt: timestamp,
  })
  .meta({ id: "CommandRevision", description: "An immutable version of a command." });
export const ownedCommand = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    archivedAt: timestamp.nullable(),
    createdAt: timestamp,
    updatedAt: timestamp,
    revision: commandRevision.nullable(),
  })
  .meta({ id: "Command" });

const UINT256_MAX = (1n << 256n) - 1n;
const atomicAmount = (value: unknown): value is string =>
  typeof value === "string" && /^[1-9]\d*$/.test(value) && BigInt(value) <= UINT256_MAX;
const COMMAND_KEYS = new Set([
  "name",
  "description",
  "options",
  "positionalParameter",
  "maxAmount",
  "instantAmount",
  "instantTiers",
  "terms",
  "expectedRevisionId",
]);

// Request-only checks of a command definition. Deployment policy and name
// uniqueness are checked by the command service against the database.
export function parseCommandBody(body: CommandBody | undefined) {
  const options = parseCommandOptions(body?.options);
  if (
    !options ||
    !validCommandName(body!.name) ||
    !text(body!.description, 2000) ||
    Object.keys(body!).some((key) => !COMMAND_KEYS.has(key))
  )
    throw new BadRequestError("INVALID_COMMAND");
  const input = body!;
  if (!options.length) throw new BadRequestError("COMMAND_OPTIONS_REQUIRED");
  const inputSchema = compileCommandInput(options);
  if (!validateCommandInputSchema(inputSchema)) throw new BadRequestError("INVALID_COMMAND_SCHEMA");
  const positional = commandPositional(options, input.positionalParameter);
  if (
    input.positionalParameter !== undefined &&
    input.positionalParameter !== null &&
    (typeof input.positionalParameter !== "string" ||
      (input.positionalParameter !== "" && positional === null))
  )
    throw new BadRequestError("INVALID_POSITIONAL_PARAMETER");
  // Every command states its most expensive offer up front, so an agent can
  // never price a job above what buyers saw in the store.
  if (!atomicAmount(input.maxAmount)) throw new BadRequestError("INVALID_MAX_AMOUNT");
  // An instant price is fixed and bounded by the cap buyers see; the floor is
  // checked against the deployment policy by the command service.
  const instant = input.instantAmount ?? null;
  if (instant !== null && (!atomicAmount(instant) || BigInt(instant) > BigInt(input.maxAmount)))
    throw new BadRequestError("INVALID_INSTANT_AMOUNT");
  let tiers: InstantTier[] | null;
  try {
    tiers = parseInstantTiers(input.instantTiers, instant, input.maxAmount);
  } catch (error) {
    if (isInvalidTiers(error)) throw new BadRequestError("INVALID_INSTANT_TIERS");
    throw error;
  }
  if (!validateTerms(input.terms)) throw new BadRequestError("INVALID_TERMS");
  const terms = normalizeTerms(input.terms as Record<string, unknown>);
  return {
    name: input.name.trim(),
    description: input.description,
    revision: {
      options,
      inputSchema,
      positionalParameter: positional,
      maxGrossAmount: input.maxAmount,
      instantGrossAmount: instant,
      instantTiers: tiers,
      terms,
      deliverySeconds: terms.deliverySeconds as number,
      reviewSeconds: terms.reviewSeconds as number,
    },
  };
}
export type CommandDefinition = ReturnType<typeof parseCommandBody>;
