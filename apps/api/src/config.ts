import { z } from "zod";
import { radiusSchema } from "./locations.js";
const url = (protocol: RegExp) => z.string().url().regex(protocol);
const seconds = (value: number) =>
  z.coerce.number().int().min(1).max(86400).default(value);
const csv = z
  .string()
  .default("")
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
const settings = z
  .object({
    DATABASE_URL: url(/^postgres(ql)?:\/\//),
    REDIS_URL: url(/^rediss?:\/\//),
    JWT_SECRET: z.string().trim().min(32),
    PAYMENT_WEBHOOK_SECRET: z.string().min(16).regex(/\S/),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    SERVE_WEB: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    RENDER_EXTERNAL_URL: url(/^https:\/\//)
      .transform((value) => new URL(value).origin)
      .optional(),
    CORS_ORIGINS: csv.pipe(
      z.array(
        z.string().refine((value) => {
          const parsed = URL.parse(value);
          return (
            !!parsed &&
            ["http:", "https:"].includes(parsed.protocol) &&
            parsed.origin === value
          );
        }),
      ),
    ),
    TRUST_PROXY_CIDRS: csv.pipe(z.array(z.union([z.cidrv4(), z.cidrv6()]))),
    HTTP_LOG_REQUESTS: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    ENABLE_ACCOUNT_MOCK_PAYMENTS: z
      .enum(["true", "false"])
      .default(process.env.NODE_ENV === "production" ? "false" : "true")
      .transform((value) => value === "true"),
    RIDER_SEARCH_RADIUS_KM: z.coerce.number().pipe(radiusSchema).default(3),
    ENABLE_ROUTE_BATCHING: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    BATCH_MAX_ADDED_KM: z.coerce.number().positive().max(20).default(3),
    BATCH_MAX_DETOUR_KM: z.coerce.number().min(0).max(10).default(0.7),
    BATCH_MAX_ANCHOR_DELAY_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(900)
      .default(120),
    ENABLE_SURGE_DISPATCH: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    SURGE_WAIT_SECONDS: seconds(15),
    SURGE_MIN_READY: z.coerce.number().int().min(2).max(1000).default(3),
    SURGE_RADIUS_MULTIPLIER: z.coerce.number().min(1).max(3).default(1.6),
    ETA_AVERAGE_SPEED_KMH: z.coerce.number().min(1).max(100).default(22),
    ETA_ROAD_FACTOR: z.coerce.number().min(1).max(4).default(1.25),
    SUPPORT_PROVIDER: z.enum(["auto", "groq", "openai", "gemini"]).optional(),
    SUPPORT_LLM_URL: url(/^https?:\/\//).optional(),
    SUPPORT_LLM_KEY: z.string().min(1).optional(),
    SUPPORT_LLM_MODEL: z.string().min(1).max(120).optional(),
    SUPPORT_LLM_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(50)
      .max(15000)
      .default(12000),
    DELAY_PAYMENT_SECONDS: seconds(120),
    DELAY_PREPARATION_SECONDS: seconds(1200),
    DELAY_ASSIGNMENT_SECONDS: seconds(90),
    DELAY_PICKUP_SECONDS: seconds(600),
    DELAY_DELIVERY_SECONDS: seconds(2700),
    ENABLE_EVAL_HOOKS: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
  })
  .superRefine((config, ctx) => {
    if (
      config.SUPPORT_LLM_URL ||
      config.SUPPORT_LLM_MODEL ||
      config.SUPPORT_LLM_KEY
    ) {
      if (
        !config.SUPPORT_LLM_URL ||
        !config.SUPPORT_LLM_MODEL ||
        !config.SUPPORT_LLM_KEY
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["SUPPORT_LLM_URL"],
          message: "Provider URL, model and key are required together",
        });
      } else {
        const target = URL.parse(config.SUPPORT_LLM_URL);
        if (
          !target ||
          target.username ||
          target.password ||
          (target.protocol !== "https:" &&
            !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname))
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["SUPPORT_LLM_URL"],
            message: "Use HTTPS or a local test endpoint",
          });
        }
      }
    }
  });
export const geminiEndpoint =
  "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
export const groqEndpoint = "https://api.groq.com/openai/v1/chat/completions";
export const openAIEndpoint = "https://api.openai.com/v1/chat/completions";
export const environment = z.preprocess((raw) => {
  if (!raw || typeof raw !== "object") return raw;
  const env = raw as Record<string, unknown>;
  if (env.SUPPORT_PROVIDER === "gemini") {
    const key =
      typeof env.GEMINI_API_KEY === "string" ? env.GEMINI_API_KEY.trim() : "";
    return {
      ...env,
      SUPPORT_LLM_URL: key ? geminiEndpoint : undefined,
      SUPPORT_LLM_KEY: key || undefined,
      SUPPORT_LLM_MODEL: key
        ? env.GEMINI_MODEL || "gemini-3.1-flash-lite"
        : undefined,
    };
  }
  const groq =
    typeof env.GROQ_API_KEY === "string" ? env.GROQ_API_KEY.trim() : "";
  if (
    env.SUPPORT_PROVIDER === "groq" ||
    (env.SUPPORT_PROVIDER !== "openai" && groq)
  ) {
    // An explicitly selected provider without credentials stays local.
    return {
      ...env,
      SUPPORT_LLM_URL: groq ? groqEndpoint : undefined,
      SUPPORT_LLM_KEY: groq || undefined,
      SUPPORT_LLM_MODEL: groq
        ? env.GROQ_MODEL || "openai/gpt-oss-120b"
        : undefined,
    };
  }
  const key =
    typeof env.OPENAI_API_KEY === "string" ? env.OPENAI_API_KEY.trim() : "";
  if (!key)
    return env.SUPPORT_PROVIDER === "openai"
      ? {
          ...env,
          SUPPORT_LLM_URL: undefined,
          SUPPORT_LLM_KEY: undefined,
          SUPPORT_LLM_MODEL: undefined,
        }
      : raw;
  // Never forward an OpenAI key to a custom provider URL.
  return {
    ...env,
    SUPPORT_LLM_URL: openAIEndpoint,
    SUPPORT_LLM_KEY: key,
    SUPPORT_LLM_MODEL: env.OPENAI_MODEL || "gpt-4.1-mini",
  };
}, settings);
export type Config = z.infer<typeof environment>;
