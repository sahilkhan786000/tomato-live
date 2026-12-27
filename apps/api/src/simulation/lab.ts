import express, { type RequestHandler } from "express";
import { Queue } from "bullmq";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Redis } from "ioredis";
import type { Config } from "../config.js";
import { Failure, accountScope } from "../auth.js";
import { connection } from "../dispatch-queue.js";
import { dispatchPolicy } from "../dispatch-policy.js";
import type { RateLimiter } from "../rate-limit.js";

export const scenarios = [
  "engine",
  "payment",
  "fleet",
  "dispatch",
  "expiry",
  "race",
  "load",
  "batch",
  "surge",
  "limit",
  "support",
  "tour",
  "all",
] as const;
export const labInput = z.strictObject({
  scenario: z.enum(scenarios),
  orders: z.number().int().min(1).max(300).default(10),
  riders: z.number().int().min(1).max(100).default(5),
  seed: z.number().int().min(0).max(999999).default(42),
  concurrency: z.number().int().min(1).max(32).default(32),
  requests: z.number().int().min(2).max(100).default(25),
  radius: z.number().min(0.1).max(10).default(3),
  offset: z.number().min(0).max(5).default(0.15),
  question: z
    .enum([
      "Where is my order?",
      "Why is my order late?",
      "What is my ETA?",
      "Has a rider been assigned?",
    ])
    .default("Why is my order late?"),
  manual: z.boolean().default(false),
  bonuses: z.boolean().default(true),
});
export type LabJob = {
  workspace: string;
  id: string;
  options: z.infer<typeof labInput>;
};
export const labQueue = "tomato-simulation-lab",
  slot = "tomato:lab:slot",
  alive = "tomato:lab:worker";
export const stateKey = (workspace: string) => "tomato:lab:state:" + workspace;
export const membership = (scope: string) => "tomato:lab:workspace:" + scope;
export const controls = (id: string) => "tomato:lab:control:" + id;
export const policyKey = (scope: string) => "tomato:lab:policy:" + scope;
export async function scopedPolicy(
  config: Config,
  redis: Redis,
  scope: string | null,
) {
  if (config.ENABLE_EVAL_HOOKS && scope && scope !== accountScope) {
    const mode = await redis.get(policyKey(scope));
    if (mode === "standard" || mode === "advanced")
      return dispatchPolicy({
        ...config,
        ENABLE_ROUTE_BATCHING: mode === "advanced",
        ENABLE_SURGE_DISPATCH: mode === "advanced",
      });
  }
  return dispatchPolicy(config);
}
export const actionInput = z.strictObject({
  id: z.string().uuid(),
  action: z.enum([
    "stop",
    "pay",
    "accept",
    "ready",
    "assign",
    "pickup",
    "deliver",
    "cancel",
    "disconnect",
    "reconnect",
    "ignore",
    "decline",
  ]),
  rider: z.number().int().min(0).max(99).optional(),
});
export type Command = z.infer<typeof actionInput>;
export function labRoutes(
  config: Config,
  redis: Redis,
  auth: RequestHandler,
  limits: RateLimiter,
) {
  const router = express.Router();
  router.use(auth, async (req, res, next) => {
    const { demoScope, role, id } = res.locals.user;
    if (
      !config.ENABLE_EVAL_HOOKS ||
      !demoScope ||
      demoScope === accountScope ||
      role !== "CUSTOMER" ||
      !req.get("Authorization")
    )
      throw new Failure(403, "FORBIDDEN");
    if ((await redis.get(membership(demoScope))) !== id)
      throw new Failure(403, "LAB_SESSION_REQUIRED");
    res.locals.workspace = demoScope;
    next();
  });
  router.get("/", async (_, res) => {
    const [data, online, active] = await redis.mget(
      stateKey(res.locals.workspace),
      alive,
      slot,
    );
    const run = data ? JSON.parse(data) : null;
    if (run && ["running", "queued"].includes(run.status) && active !== run.id)
      run.status = "interrupted";
    res.json({ online: !!online, busy: !!active && active !== run?.id, run });
  });
  router.get("/stream", async (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-store, no-transform",
    });
    res.flushHeaders();
    const key = stateKey(res.locals.workspace);
    // A bounded stream of full snapshots. A fresh connection never needs a replay buffer.
    let pending = false;
    const timer = setInterval(async () => {
      if (pending || res.destroyed) return;
      pending = true;
      try {
        const [raw, active] = await redis.mget(key, slot);
        if (
          !raw ||
          Date.now() >= res.locals.tokenExpiresAt ||
          JSON.parse(raw).id !== active
        ) {
          res.end();
          return;
        }
        if (!res.write("event: lab\ndata: " + raw + "\n\n")) res.destroy();
      } catch {
        res.destroy();
      } finally {
        pending = false;
      }
    }, 900);
    res.once("close", () => clearInterval(timer));
  });
  router.post("/", express.json({ limit: "2kb" }), async (req, res) => {
    const input = labInput.safeParse(req.body);
    if (!input.success) throw new Failure(400, "INVALID_INPUT");
    const workspace = res.locals.workspace;
    const job: LabJob = { workspace, id: randomUUID(), options: input.data };
    if (!(await redis.exists(alive))) throw new Failure(503, "LAB_OFFLINE");
    if (await redis.get(slot)) throw new Failure(409, "LAB_BUSY");
    const heavy =
      ["load", "all"].includes(job.options.scenario) &&
      (job.options.orders > 30 ||
        job.options.scenario === "all" ||
        job.options.riders > 20);
    const wait = await limits.check(
      ["lab:" + workspace, "lab:global", ...(heavy ? ["lab:large"] : [])],
      [12, 30, ...(heavy ? [1] : [])],
    );
    if (wait) {
      res.set("Retry-After", String(wait));
      throw new Failure(429, "RATE_LIMITED");
    }
    if (!(await redis.set(slot, job.id, "EX", 30, "NX")))
      throw new Failure(409, "LAB_BUSY");
    const queue = new Queue<LabJob>(labQueue, {
      connection: { ...connection(config.REDIS_URL), maxRetriesPerRequest: 1 },
    });
    queue.on("error", () => {});
    try {
      const run = {
        id: job.id,
        status: "queued",
        options: input.data,
        started: Date.now(),
        events: [],
        checks: [],
        series: [],
      };
      await redis.set(stateKey(workspace), JSON.stringify(run), "EX", 3600);
      await queue.add("evaluate", job, {
        jobId: job.id,
        removeOnFail: true,
        removeOnComplete: true,
      });
      res.status(202).json({ run, online: true, busy: false });
    } finally {
      await queue.close();
    }
  });
  router.post("/control", express.json({ limit: "1kb" }), async (req, res) => {
    const input = actionInput.safeParse(req.body);
    if (!input.success) throw new Failure(400, "INVALID_INPUT");
    const [raw, active] = await redis.mget(
      stateKey(res.locals.workspace),
      slot,
    );
    if (!raw || active !== input.data.id || JSON.parse(raw).id !== active)
      throw new Failure(409, "LAB_ENDED");
    const key = controls(active!);
    if (input.data.action === "stop")
      await redis.set(key + ":stop", "1", "EX", 120);
    else if ((await redis.llen(key)) < 6)
      await redis
        .multi()
        .rpush(key, JSON.stringify(input.data))
        .expire(key, 90)
        .exec();
    else throw new Failure(409, "LAB_BUSY");
    res.sendStatus(204);
  });
  return router;
}
