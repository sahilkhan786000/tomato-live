import { PrismaClient } from "@prisma/client";
import { percentiles } from "./simulator-client.js";

export async function auditSimulation(
  databaseUrl: string,
  orders: string[],
  riders: string[],
) {
  const db = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    return await db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const [identity] = await tx.$queryRaw<
          { engine: string }[]
        >`SELECT version() AS engine`;
        const [counts] = await tx.$queryRaw<
          {
            found: number;
            paid: number;
            assigned: number;
            delivered: number;
            expiredOffers: number;
            pendingOffers: number;
            duplicateAssignmentOrders: number;
            batchedAssignments: number;
            invalidBatchLinks: number;
          }[]
        >`
   SELECT
    (SELECT count(*)::int FROM "Order" WHERE id=ANY(${orders}::uuid[])) AS found,
    (SELECT count(*)::int FROM "Payment" WHERE "orderId"=ANY(${orders}::uuid[]) AND "succeededAt" IS NOT NULL) AS paid,
    (SELECT count(DISTINCT "orderId")::int FROM "Assignment" WHERE "orderId"=ANY(${orders}::uuid[])) AS assigned,
    (SELECT count(*)::int FROM "Order" WHERE id=ANY(${orders}::uuid[]) AND status='DELIVERED') AS delivered,
    (SELECT count(*)::int FROM "DispatchOffer" WHERE "orderId"=ANY(${orders}::uuid[]) AND status='EXPIRED') AS "expiredOffers",
    (SELECT count(*)::int FROM "DispatchOffer" WHERE "orderId"=ANY(${orders}::uuid[]) AND status='PENDING') AS "pendingOffers",
    (SELECT count(*)::int FROM (
      SELECT "orderId" FROM "Assignment" WHERE "orderId"=ANY(${orders}::uuid[]) GROUP BY "orderId" HAVING count(*)>1
    ) repeated) AS "duplicateAssignmentOrders",
    (SELECT count(*)::int FROM "Assignment" WHERE "orderId"=ANY(${orders}::uuid[]) AND "batchAnchorId" IS NOT NULL) AS "batchedAssignments",
    (SELECT count(*)::int FROM "Assignment" b JOIN "Assignment" a ON a.id=b."batchAnchorId"
      JOIN "Order" o ON o.id=b."orderId"
      WHERE b."orderId"=ANY(${orders}::uuid[]) AND
       (a."riderId"<>b."riderId" OR a."startedAt">b."startedAt"
       OR (o.status='DELIVERED' AND (a."endedAt" IS NULL OR a."endedAt">b."endedAt")))) AS "invalidBatchLinks"`;
        const [global] = await tx.$queryRaw<
          {
            duplicateActiveOrders: number;
            capacityViolations: number;
            negativeLoads: number;
            loadMismatches: number;
            outOfRangeSlots: number;
          }[]
        >`
   WITH active AS (SELECT "riderId", count(*) AS count FROM "Assignment" WHERE "endedAt" IS NULL GROUP BY "riderId")
   SELECT
    (SELECT count(*)::int FROM (SELECT "orderId" FROM "Assignment" WHERE "endedAt" IS NULL GROUP BY "orderId" HAVING count(*)>1) a) AS "duplicateActiveOrders",
    count(*) FILTER (WHERE COALESCE(a.count,0)>r.capacity OR r."activeLoad">r.capacity)::int AS "capacityViolations",
    count(*) FILTER (WHERE r."activeLoad"<0)::int AS "negativeLoads",
    count(*) FILTER (WHERE r."activeLoad"<>COALESCE(a.count,0))::int AS "loadMismatches",
    (SELECT count(*)::int FROM "Assignment" WHERE slot<1 OR slot>capacity) AS "outOfRangeSlots"
   FROM "Rider" r LEFT JOIN active a ON r.id=a."riderId"`;
        const [historical] = await tx.$queryRaw<
          {
            checkedRiders: number;
            peakConcurrentLoad: number;
            overCapacityRiders: number;
            negativeIntervalRiders: number;
            invalidIntervals: number;
          }[]
        >`
    WITH changes AS (
     SELECT "riderId","startedAt" AS time,1 AS delta FROM "Assignment" WHERE "riderId"=ANY(${riders}::uuid[])
     UNION ALL
     SELECT "riderId","endedAt" AS time,-1 AS delta FROM "Assignment" WHERE "riderId"=ANY(${riders}::uuid[]) AND "endedAt" IS NOT NULL
    ), moments AS (
     SELECT "riderId", time, sum(delta) AS delta FROM changes GROUP BY "riderId", time
    ), loads AS (
     SELECT "riderId",sum(delta) OVER(PARTITION BY "riderId" ORDER BY time) AS load FROM moments
    )
    SELECT count(DISTINCT r.id)::int AS "checkedRiders", COALESCE(max(l.load),0)::int AS "peakConcurrentLoad",
     count(DISTINCT r.id) FILTER (WHERE l.load>r.capacity)::int AS "overCapacityRiders",
     count(DISTINCT r.id) FILTER (WHERE l.load<0)::int AS "negativeIntervalRiders",
     (SELECT count(*)::int FROM "Assignment" WHERE "riderId"=ANY(${riders}::uuid[]) AND "endedAt"<"startedAt") AS "invalidIntervals"
    FROM "Rider" r LEFT JOIN loads l ON l."riderId"=r.id WHERE r.id=ANY(${riders}::uuid[])`;
        const latencies = await tx.$queryRaw<{ ms: number }[]>`
   SELECT (EXTRACT(EPOCH FROM
    (min(f."expiresAt") - interval '30 seconds' - min(h."createdAt"))) * 1000)::float8 AS ms
   FROM "DispatchOffer" f JOIN "OrderStatusHistory" h ON h."orderId"=f."orderId" AND h.status='READY'
   WHERE f."orderId"=ANY(${orders}::uuid[]) GROUP BY f."orderId"`;
        const badClock = latencies.filter((sample) => sample.ms < 0).length;
        return {
          engine: identity.engine,
          ...counts,
          global,
          historical,
          negativeDispatchSamples: badClock,
          readyToFirstOfferMs: percentiles(
            latencies
              .filter((sample) => sample.ms >= 0)
              .map((sample) => sample.ms),
          ),
        };
      },
      { isolationLevel: "RepeatableRead" },
    );
  } finally {
    await db.$disconnect();
  }
}
