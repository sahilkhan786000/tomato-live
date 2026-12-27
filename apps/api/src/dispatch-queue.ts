import { Queue, Worker, type JobsOptions } from "bullmq";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { dispatchOrder, expireOffer } from "./dispatch.js";
import type { RiderLocations } from "./locations.js";
import type { DispatchPolicy } from "./dispatch-policy.js";

type DispatchJob = { id: string; scope?: string | null };
const jobScope = z.string().uuid().nullable().optional();

type Topic = "dispatch.requested" | "dispatch.expire";
type DispatchQueue = Queue<DispatchJob, void, Topic>;
const queueName = "tomato-dispatch";
export const dispatchHealthKey = "tomato:dispatch:health";
export const dispatchHealth = z.object({
  at: z.number(),
  counts: z.record(z.string(), z.number()),
});
const recoveryMs = 5000;

export function connection(url: string) {
  const redis = new URL(url);
  return {
    host: redis.hostname.replace(/^\[|\]$/g, ""),
    port: Number(redis.port || 6379),
    username: decodeURIComponent(redis.username) || undefined,
    password: decodeURIComponent(redis.password) || undefined,
    db: Number(redis.pathname.slice(1) || 0),
    tls: redis.protocol === "rediss:" ? {} : undefined,
  };
}

export function createDispatchQueue(url: string) {
  return new Queue<DispatchJob, void, Topic, DispatchJob, void, Topic>(
    queueName,
    {
      connection: {
        ...connection(url),
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        commandTimeout: 2000,
      },
      defaultJobOptions: {
        attempts: 4,
        backoff: { type: "exponential", delay: 1000 },
        removeOnComplete: { age: 3600, count: 5000 },
        removeOnFail: { age: 86400, count: 5000 },
      },
    },
  );
}

export function createDispatchWorker(
  db: PrismaClient,
  locations: RiderLocations,
  url: string,
  policy: DispatchPolicy = {},
  resolvePolicy?: (scope: string) => Promise<DispatchPolicy>,
) {
  return new Worker<DispatchJob, void, Topic>(
    queueName,
    async (job) => {
      const id = z.string().uuid().parse(job.data.id);
      const scope = jobScope.parse(job.data.scope);
      switch (job.name) {
        case "dispatch.requested":
          await dispatchOrder(
            db,
            locations,
            id,
            scope && resolvePolicy ? await resolvePolicy(scope) : policy,
            scope,
          );
          break;
        case "dispatch.expire":
          await expireOffer(db, id, scope);
          break;
      }
    },
    {
      connection: { ...connection(url), maxRetriesPerRequest: null },
      concurrency: 8,
    },
  );
}

type JobSpec = { name: Topic; data: DispatchJob; opts: JobsOptions };

export async function relayDispatch(db: PrismaClient, queue: DispatchQueue) {
  return db.$transaction(async (tx) => {
    const events = await tx.$queryRaw<
      { id: string; topic: Topic; payload: unknown; delay: number }[]
    >`
   SELECT id,topic,payload, COALESCE(GREATEST(0,CEIL(EXTRACT(EPOCH FROM
    ("runAt" - (clock_timestamp() AT TIME ZONE 'UTC')))*1000))::integer,0) AS delay
   FROM "OutboxEvent" WHERE "publishedAt" IS NULL AND topic IN ('dispatch.requested','dispatch.expire')
   ORDER BY "createdAt",id LIMIT 100 FOR UPDATE SKIP LOCKED`;
    if (!events.length) return 0;
    const jobs = events.map(({ id, topic, payload, delay }): JobSpec => {
      const key = topic === "dispatch.expire" ? "offer_id" : "order_id";
      const data = z.record(z.string(), z.unknown()).parse(payload);
      const scope = jobScope.parse(data.scope);
      return {
        name: topic,
        data: {
          id: z.string().uuid().parse(data[key]),
          ...(scope ? { scope } : {}),
        },
        opts: { jobId: "event-" + id, delay },
      };
    });
    await queue.addBulk(jobs);
    await tx.outboxEvent.updateMany({
      where: { id: { in: events.map((e) => e.id) } },
      data: { publishedAt: new Date() },
    });
    return events.length;
  });
}

// Database state remains the source of work if Redis loses a job or a worker dies.
export async function reconcileDispatch(
  db: PrismaClient,
  queue: DispatchQueue,
) {
  const [clock] = await db.$queryRaw<{ bucket: number }[]>`
 SELECT floor(EXTRACT(EPOCH FROM clock_timestamp())*1000/${recoveryMs})::integer AS bucket`;
  const [orders, offers] = await Promise.all([
    db.$queryRaw<{ id: string; scope: string | null }[]>`
   SELECT o.id,u."demoScope" AS scope FROM "Order" o JOIN "User" u ON u.id=o."customerId" WHERE o.status='READY' AND "dispatchAfter" <= clock_timestamp() AT TIME ZONE 'UTC'
   AND NOT EXISTS (SELECT 1 FROM "Assignment" a WHERE a."orderId"=o.id AND a."endedAt" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM "DispatchOffer" f WHERE f."orderId"=o.id AND f."closedAt" IS NULL)
   ORDER BY o."dispatchAfter",o.id LIMIT 500`,
    db.$queryRaw<{ id: string; scope: string | null }[]>`
   SELECT f.id,u."demoScope" AS scope FROM "DispatchOffer" f JOIN "Order" o ON o.id=f."orderId" JOIN "User" u ON u.id=o."customerId"
   WHERE f.status='PENDING' AND f."expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC'
   ORDER BY f."expiresAt",f.id LIMIT 500`,
  ]);
  const jobs: JobSpec[] = [
    ...orders.map(({ id, scope }): JobSpec => ({
      name: "dispatch.requested",
      data: { id, ...(scope ? { scope } : {}) },
      opts: { jobId: `recover-order-${id}-${clock.bucket}` },
    })),
    ...offers.map(({ id, scope }): JobSpec => ({
      name: "dispatch.expire",
      data: { id, ...(scope ? { scope } : {}) },
      opts: { jobId: `recover-offer-${id}-${clock.bucket}` },
    })),
  ];
  if (jobs.length) await queue.addBulk(jobs);
}

export const dispatchRecoveryMs = recoveryMs;
