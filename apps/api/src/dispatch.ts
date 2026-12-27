import type { DispatchOffer, PrismaClient } from "@prisma/client";
import { Failure } from "./auth.js";
import { lockOrder } from "./orders.js";
import {
  activeAssignment,
  databaseTime,
  lockRider,
  type Tx,
} from "./assignments.js";
import { maxGeoLatitude, type RiderLocations } from "./locations.js";
import { batchPlan, stopsSelect, type BatchPolicy } from "./batching.js";
import type { DispatchPolicy } from "./dispatch-policy.js";
import { surgeRadius } from "./surge.js";

export function nearbyRiders(
  locations: RiderLocations,
  pickup: { lat: number; lng: number },
  radiusKm?: number,
) {
  return locations.nearest(
    {
      ...pickup,
      lat: Math.min(maxGeoLatitude, Math.max(-maxGeoLatitude, pickup.lat)),
    },
    { limit: null, radiusKm },
  );
}

export async function ridersWithRoom(
  db: PrismaClient,
  candidateIds: string[],
  scope: string | null,
) {
  if (!candidateIds.length) return new Set<string>();
  const rows = await db.$queryRaw<{ id: string }[]>`
  SELECT r.id FROM "Rider" r JOIN "User" u ON u.id=r.id
  WHERE r.id=ANY(${candidateIds}::uuid[]) AND u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid
  AND "activeLoad" + (SELECT count(*) FROM "DispatchOffer" f
   WHERE f."riderId"=r.id AND f."closedAt" IS NULL
   AND f."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC') < capacity`;
  return new Set(rows.map((r) => r.id));
}

async function readyForOffer(tx: Tx, orderId: string, cycle: number) {
  const order = await lockOrder(tx, orderId);
  return (
    order.status === "READY" &&
    order.dispatchCycle === cycle &&
    order.dispatchAfter <= (await databaseTime(tx)) &&
    !(await activeAssignment(tx, orderId)) &&
    !(await tx.dispatchOffer.findFirst({ where: { orderId, closedAt: null } }))
  );
}

function requestDispatch(
  tx: Tx,
  orderId: string,
  scope: string | null,
  runAt?: Date,
) {
  return tx.outboxEvent.create({
    data: {
      topic: "dispatch.requested",
      payload: { order_id: orderId, scope },
      runAt,
    },
  });
}

export async function dispatchOrder(
  db: PrismaClient,
  locations: RiderLocations,
  orderId: string,
  policy: DispatchPolicy = {},
  expectedScope?: string | null,
) {
  const order = await db.order.findUnique({
    where: { id: orderId },
    include: {
      restaurant: {
        select: { lat: true, lng: true, user: { select: { demoScope: true } } },
      },
      customer: {
        select: { lat: true, lng: true, user: { select: { demoScope: true } } },
      },
      offers: { where: { closedAt: null }, take: 1 },
      assignments: { where: { endedAt: null }, take: 1 },
    },
  });
  if (
    !order ||
    order.status !== "READY" ||
    order.offers.length ||
    order.assignments.length
  )
    return;
  const scope = order.customer.user.demoScope;
  if (
    order.restaurant.user.demoScope !== scope ||
    (expectedScope !== undefined && expectedScope !== scope)
  )
    return;
  locations = locations.scoped(scope);
  const cycle = order.dispatchCycle;
  const [nearby, attempts] = await Promise.all([
    nearbyRiders(locations, order.restaurant),
    db.dispatchOffer.findMany({
      where: { orderId, cycle },
      select: { riderId: true },
    }),
  ]);
  const attempted = new Set(attempts.map((offer) => offer.riderId));
  const target = order;
  async function tryCandidates(ids: string[]) {
    const candidateIds = ids.filter((id) => !attempted.has(id));
    // Filter obviously full riders in one read. Recheck under the rider lock.
    const eligible = await ridersWithRoom(
      db,
      candidateIds,
      target.restaurant.user.demoScope,
    );
    for (const riderId of candidateIds.filter((id) => eligible.has(id))) {
      attempted.add(riderId);
      const result = await db.$transaction(async (tx) => {
        if (!(await readyForOffer(tx, orderId, cycle))) return "done";
        if (
          await tx.dispatchOffer.findFirst({
            where: { orderId, cycle, riderId },
          })
        )
          return "skip";
        const rider = await lockRider(tx, riderId);
        if (!rider) return "skip";
        const now = await databaseTime(tx);
        const reservations = await tx.dispatchOffer.count({
          where: { riderId, closedAt: null, expiresAt: { gt: now } },
        });
        const capacity = policy.batch
          ? Math.min(2, rider.capacity)
          : rider.capacity;
        if (
          rider.activeLoad + reservations >= capacity ||
          (policy.batch && reservations > 0) ||
          !(await locations.isOnline(riderId))
        )
          return "skip";
        if (
          policy.batch &&
          rider.activeLoad === 1 &&
          !(await batchPlan(tx, locations, riderId, target, policy.batch))
        )
          return "skip";
        const expiresAt = new Date((await databaseTime(tx)).getTime() + 30_000);
        const offer = await tx.dispatchOffer.create({
          data: { orderId, riderId, cycle, expiresAt },
        });
        await tx.outboxEvent.create({
          data: {
            topic: "dispatch.expire",
            payload: { offer_id: offer.id, scope },
            runAt: expiresAt,
          },
        });
        return "done";
      });
      if (result === "done") return true;
    }
    return false;
  }
  if (await tryCandidates(nearby.map((r) => r.riderId))) return;
  if (policy.surge) {
    const radius = await surgeRadius(
      db,
      orderId,
      order.restaurant,
      order.restaurant.user.demoScope,
      nearby.map((r) => r.riderId),
      policy.surge,
      policy.batch ? 2 : 2147483647,
    );
    if (radius && radius > policy.surge.radiusKm) {
      const expanded = await nearbyRiders(locations, order.restaurant, radius);
      if (await tryCandidates(expanded.map((r) => r.riderId))) return;
    }
  }
  await db.$transaction(async (tx) => {
    if (!(await readyForOffer(tx, orderId, cycle))) return;
    const delay = Math.min(30_000, 2000 * 2 ** Math.min(cycle, 4));
    const runAt = new Date((await databaseTime(tx)).getTime() + delay);
    await tx.order.update({
      where: { id: orderId },
      data: { dispatchCycle: { increment: 1 }, dispatchAfter: runAt },
    });
    await requestDispatch(tx, orderId, scope, runAt);
  });
}

export async function listOffers(
  db: PrismaClient,
  locations: RiderLocations,
  riderId: string,
) {
  if (!(await locations.isOnline(riderId))) return { offers: [] };
  const offers = await db.$queryRaw<{ offer_id: string; order_id: string }[]>`
 SELECT f.id AS offer_id, f."orderId" AS order_id
 FROM "DispatchOffer" f JOIN "Order" o ON o.id=f."orderId"
 JOIN "Rider" r ON r.id=f."riderId"
 JOIN "User" rider ON rider.id=r.id
 JOIN "User" customer ON customer.id=o."customerId" AND customer."demoScope" IS NOT DISTINCT FROM rider."demoScope"
 WHERE f."riderId"=${riderId}::uuid AND f."closedAt" IS NULL
 AND f."expiresAt">clock_timestamp() AT TIME ZONE 'UTC' AND o.status='READY'
 AND r."activeLoad"<r.capacity AND NOT EXISTS
 (SELECT 1 FROM "Assignment" a WHERE a."orderId"=o.id AND a."endedAt" IS NULL)
 ORDER BY f."expiresAt", f.id`;
  return { offers };
}

async function lockedOffer(tx: Tx, offerId: string, riderId?: string) {
  const offer = await tx.dispatchOffer.findUnique({ where: { id: offerId } });
  if (!offer || (riderId !== undefined && offer.riderId !== riderId))
    throw new Failure(404, "OFFER_NOT_FOUND");
  const order = await lockOrder(tx, offer.orderId);
  const scope = order.customer.user.demoScope;
  if (
    riderId !== undefined &&
    !(await tx.user.findFirst({
      where: { id: riderId, demoScope: scope },
      select: { id: true },
    }))
  )
    throw new Failure(404, "OFFER_NOT_FOUND");
  return {
    scope,
    offer: await tx.dispatchOffer.findUniqueOrThrow({ where: { id: offerId } }),
    order,
  };
}

export async function acceptOffer(
  db: PrismaClient,
  locations: RiderLocations,
  riderId: string,
  offerId: string,
  batch?: BatchPolicy,
) {
  const result = await db.$transaction(async (tx) => {
    const { offer, order, scope } = await lockedOffer(tx, offerId, riderId);
    if (offer.status === "ACCEPTED") {
      const assignment = await tx.assignment.findFirstOrThrow({
        where: { orderId: order.id, riderId },
        include: { batchAnchor: { select: { orderId: true } } },
      });
      return {
        assignment_id: assignment.id,
        order_id: order.id,
        offer_id: offer.id,
        ...(assignment.batchAnchor && {
          batch_anchor_order_id: assignment.batchAnchor.orderId,
        }),
      };
    }
    if (offer.status !== "PENDING") throw new Failure(409, "OFFER_CLOSED");
    if (order.status !== "READY" || (await activeAssignment(tx, order.id)))
      throw new Failure(409, "ORDER_UNAVAILABLE");
    const rider = await lockRider(tx, riderId);
    if (
      !rider ||
      rider.activeLoad >= (batch ? Math.min(2, rider.capacity) : rider.capacity)
    )
      throw new Failure(409, "RIDER_AT_CAPACITY");
    if (!(await locations.isOnline(riderId)))
      throw new Failure(409, "RIDER_OFFLINE");
    if (offer.expiresAt <= (await databaseTime(tx)))
      throw new Failure(409, "OFFER_EXPIRED");
    let plan: Awaited<ReturnType<typeof batchPlan>> | undefined;
    if (batch && rider.activeLoad === 1) {
      const candidate = await tx.order.findUniqueOrThrow({
        where: { id: order.id },
        select: stopsSelect,
      });
      plan = await batchPlan(tx, locations, riderId, candidate, batch);
      if (!plan) {
        await tx.dispatchOffer.update({
          where: { id: offer.id },
          data: { status: "CANCELLED", closedAt: await databaseTime(tx) },
        });
        await requestDispatch(tx, order.id, scope);
        return null;
      }
    }
    // This check runs after lock waits and the Redis read. A later failure rolls it back.
    const accepted = await tx.$executeRaw`
   UPDATE "DispatchOffer" SET status='ACCEPTED',"closedAt"=clock_timestamp() AT TIME ZONE 'UTC'
   WHERE id=${offerId}::uuid AND status='PENDING'
   AND "expiresAt" > clock_timestamp() AT TIME ZONE 'UTC'`;
    if (!accepted) throw new Failure(409, "OFFER_EXPIRED");
    const taken = await tx.assignment.findMany({
      where: { riderId, endedAt: null },
      select: { slot: true },
      orderBy: { slot: "asc" },
    });
    let slot = 1;
    for (const item of taken) {
      if (item.slot !== slot) break;
      slot++;
    }
    const assignment = await tx.assignment.create({
      data: {
        orderId: order.id,
        riderId,
        slot,
        capacity: rider.capacity,
        startedAt: await databaseTime(tx),
        batchAnchorId: plan?.batchAnchorId,
        batchAddedMeters: plan?.batchAddedMeters,
        batchAnchorDelaySeconds: plan?.batchAnchorDelaySeconds,
      },
    });
    await tx.order.update({
      where: { id: order.id },
      data: { activityAt: assignment.startedAt },
    });
    const payload = {
      assignment_id: assignment.id,
      order_id: order.id,
      offer_id: offerId,
      ...(plan && { batch_anchor_order_id: plan.anchorOrderId }),
    };
    await tx.outboxEvent.create({
      data: {
        topic: "dispatch.assigned",
        payload: { ...payload, rider_id: riderId, scope },
      },
    });
    return payload;
  });
  if (!result) throw new Failure(409, "BATCH_ROUTE_CHANGED");
  return result;
}

async function closeOffer(
  tx: Tx,
  offer: Pick<DispatchOffer, "id" | "orderId">,
  action: "expire" | "decline",
  scope: string | null,
) {
  const status = action === "expire" ? "EXPIRED" : "DECLINED";
  const count = await tx.$executeRaw`
 UPDATE "DispatchOffer" SET status=${status}::"OfferStatus","closedAt"=clock_timestamp() AT TIME ZONE 'UTC'
 WHERE id=${offer.id}::uuid AND status='PENDING'
 AND ("expiresAt" <= clock_timestamp() AT TIME ZONE 'UTC') = ${action === "expire"}`;
  if (count) await requestDispatch(tx, offer.orderId, scope);
  return count === 1;
}

export async function expireOffer(
  db: PrismaClient,
  offerId: string,
  expectedScope?: string | null,
) {
  return db.$transaction(async (tx) => {
    // Lock the order in the lookup itself. Lab cleanup can delete both rows
    // while expiry waits for that lock. A removed offer needs no retry.
    const [offer] = await tx.$queryRaw<
      { id: string; orderId: string; scope: string | null }[]
    >`
      SELECT f.id, f."orderId", u."demoScope" AS scope
      FROM "DispatchOffer" f JOIN "Order" o ON o.id=f."orderId"
      JOIN "User" u ON u.id=o."customerId"
      WHERE f.id=${offerId}::uuid AND f.status='PENDING'
      FOR UPDATE OF o`;
    if (
      !offer ||
      (expectedScope !== undefined && expectedScope !== offer.scope)
    )
      return false;
    return closeOffer(tx, offer, "expire", offer.scope);
  });
}

export async function declineOffer(
  db: PrismaClient,
  riderId: string,
  offerId: string,
) {
  return db.$transaction(async (tx) => {
    const { offer, scope } = await lockedOffer(tx, offerId, riderId);
    if (offer.status === "DECLINED") return { declined: true };
    if (!(await closeOffer(tx, offer, "decline", scope)))
      throw new Failure(409, "OFFER_UNAVAILABLE");
    return { declined: true };
  });
}
