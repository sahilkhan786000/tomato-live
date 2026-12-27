import "dotenv/config";
import { scopedPolicy } from "./simulation/lab.js";
import { createLabWorker } from "./simulation/runner.js";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { environment } from "./config.js";
import { RiderLocations } from "./locations.js";
import { relayTracking } from "./tracking-events.js";
import { dispatchPolicy } from "./dispatch-policy.js";
import { log } from "./observability.js";
import {
  createDispatchQueue,
  createDispatchWorker,
  dispatchRecoveryMs,
  reconcileDispatch,
  relayDispatch,
  dispatchHealthKey,
} from "./dispatch-queue.js";

const result = environment.safeParse(process.env);
if (!result.success) {
  log("error", "invalid_worker_settings", {
    fields: result.error.issues.map((issue) => issue.path.join(".")),
  });
  process.exit(1);
}
const config = result.data;
const db = new PrismaClient({ datasourceUrl: config.DATABASE_URL });
const redis = new Redis(config.REDIS_URL, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
});
const queue = createDispatchQueue(config.REDIS_URL);
const worker = createDispatchWorker(
  db,
  new RiderLocations(redis, config.RIDER_SEARCH_RADIUS_KM),
  config.REDIS_URL,
  dispatchPolicy(config),
  config.ENABLE_EVAL_HOOKS
    ? (scope) => scopedPolicy(config, redis, scope)
    : undefined,
);

function report(error: unknown) {
  log("error", "dispatch_infrastructure_error", {
    type: error instanceof Error ? error.constructor.name : "unknown",
  });
}
redis.on("error", report);
queue.on("error", report);
worker.on("error", report);
worker.on("failed", (job) =>
  log("error", "dispatch_job_failed", {
    task: job?.name,
    attempt: job?.attemptsMade,
  }),
);

function poll(interval: number, work: () => Promise<unknown>) {
  let pending: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = work()
      .catch(report)
      .finally(() => {
        pending = undefined;
      });
  }, interval);
  return async () => {
    clearInterval(timer);
    await pending;
  };
}

const lab = config.ENABLE_EVAL_HOOKS
  ? createLabWorker(db, redis, config)
  : null;
const stopRelay = poll(400, () => relayDispatch(db, queue));
const stopTracking = poll(400, () => relayTracking(db, redis));
const stopRecovery = poll(dispatchRecoveryMs, () =>
  reconcileDispatch(db, queue),
);
const stopHealth = poll(5000, async () => {
  const counts = await queue.getJobCounts(
    "wait",
    "active",
    "delayed",
    "failed",
  );
  await redis.set(
    dispatchHealthKey,
    JSON.stringify({ counts, at: Date.now() }),
    "PX",
    15000,
  );
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  log("info", "worker_draining");
  const deadline = setTimeout(() => {
    log("error", "worker_shutdown_timeout");
    process.exit(1);
  }, 20000);
  deadline.unref();
  await Promise.all([
    lab?.close(),
    stopRelay(),
    stopTracking(),
    stopRecovery(),
    stopHealth(),
    worker.close(),
  ]);
  await queue.close();
  redis.disconnect();
  await db.$disconnect();
  clearTimeout(deadline);
}
process.once("SIGINT", () => void stop().catch(report));
process.once("SIGTERM", () => void stop().catch(report));
