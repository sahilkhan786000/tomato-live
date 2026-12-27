import type { PrismaClient, User } from "@prisma/client";
import { z } from "zod";
import { authorize, Failure } from "./auth.js";
import type { Config } from "./config.js";
import { nearbyRiders, ridersWithRoom } from "./dispatch.js";
import { presenceMs, type RiderLocations } from "./locations.js";

export const delayCode = z.enum([
  "PAYMENT_PENDING",
  "RESTAURANT_PREPARATION_DELAY",
  "NO_AVAILABLE_RIDER",
  "RIDER_ASSIGNMENT_DELAY",
  "RIDER_PICKUP_DELAY",
  "RIDER_OFFLINE",
  "DELIVERY_DELAY",
  "ON_TRACK",
  "UNKNOWN",
]);
export type DelayCode = z.infer<typeof delayCode>;
const evidenceValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const delayResult = z.object({
  reason: delayCode,
  evidence: z.record(z.string(), evidenceValue),
});
type Evidence = z.infer<typeof delayResult>["evidence"];
export type Viewer = Pick<User, "id" | "role"> &
  Partial<Pick<User, "demoScope">>;

export async function authorizedFacts(
  db: PrismaClient,
  viewer: Viewer,
  id: string,
) {
  authorize(viewer, ["CUSTOMER", "ADMIN"]);
  const facts = await db.$transaction(
    (tx) =>
      tx.order.findFirst({
        where: {
          id,
          ...(viewer.role === "CUSTOMER"
            ? { customerId: viewer.id }
            : { customer: { user: { demoScope: viewer.demoScope ?? null } } }),
        },
        select: {
          id: true,
          status: true,
          createdAt: true,
          dispatchCycle: true,
          payment: { select: { succeededAt: true } },
          customer: { select: { lat: true, lng: true } },
          restaurant: {
            select: {
              lat: true,
              lng: true,
              user: { select: { demoScope: true } },
            },
          },
          assignments: {
            where: { endedAt: null },
            select: { riderId: true, startedAt: true },
            take: 1,
          },
          offers: {
            where: { closedAt: null },
            select: { expiresAt: true, riderId: true },
            take: 1,
          },
          history: {
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            select: { status: true, createdAt: true },
            take: 10,
          },
        },
      }),
    { isolationLevel: "RepeatableRead" },
  );
  if (!facts) throw new Failure(404, "ORDER_NOT_FOUND");
  return facts;
}

export type OrderFacts = Awaited<ReturnType<typeof authorizedFacts>>;

export async function observedLocation(
  locations: RiderLocations,
  riderId: string | undefined,
) {
  if (!riderId) return { state: "unassigned" as const, fix: null };
  try {
    const fix = await locations.latest(riderId);
    return {
      state:
        fix && Date.now() - fix.last_seen_ms < presenceMs
          ? ("online" as const)
          : ("offline" as const),
      fix,
    };
  } catch (error) {
    if (!(error instanceof Failure) || error.status !== 503) throw error;
    return { state: "unavailable" as const, fix: null };
  }
}

export async function classifyDelay(
  db: PrismaClient,
  locations: RiderLocations,
  config: Config,
  order: OrderFacts,
) {
  locations = locations.scoped(order.restaurant.user.demoScope);
  const now = Date.now();
  const evidence: Evidence = {
    status: order.status,
    observed_at: new Date(now).toISOString(),
  };
  const result = (reason: DelayCode, extra: Evidence = {}) => ({
    reason,
    evidence: { ...evidence, ...extra },
  });
  const stageAt = (status: OrderFacts["status"]) =>
    order.history.find((row) => row.status === status)?.createdAt;
  function elapsed(at: Date | undefined, threshold: number, reason: DelayCode) {
    if (!at || at.getTime() > now)
      return result("UNKNOWN", { missing: "reliable_stage_timestamp" });
    const seconds = Math.floor((now - at.getTime()) / 1000);
    return result(seconds >= threshold ? reason : "ON_TRACK", {
      stage_started_at: at.toISOString(),
      elapsed_seconds: seconds,
      threshold_seconds: threshold,
    });
  }
  switch (order.status) {
    case "CANCELLED":
      return result("UNKNOWN", { terminal: true });
    case "DELIVERED":
      return result("ON_TRACK", { terminal: true, active_delay: false });
    case "PLACED":
      if (!order.payment)
        return result("UNKNOWN", { missing: "payment_record" });
      if (!order.payment.succeededAt)
        return elapsed(
          order.createdAt,
          config.DELAY_PAYMENT_SECONDS,
          "PAYMENT_PENDING",
        );
      return elapsed(
        order.payment.succeededAt,
        config.DELAY_PREPARATION_SECONDS,
        "UNKNOWN",
      );
    case "ACCEPTED":
      return elapsed(
        stageAt("ACCEPTED"),
        config.DELAY_PREPARATION_SECONDS,
        "RESTAURANT_PREPARATION_DELAY",
      );
  }
  const assignment = order.assignments[0];
  if (assignment) {
    const presence = await observedLocation(locations, assignment.riderId);
    const observations = {
      assigned_at: assignment.startedAt.toISOString(),
      rider_presence: presence.state,
      last_seen_ms: presence.fix?.last_seen_ms ?? null,
    };
    if (presence.state === "unavailable")
      return result("UNKNOWN", observations);
    if (presence.state === "offline")
      return result("RIDER_OFFLINE", observations);
    const duration =
      order.status === "READY"
        ? elapsed(
            assignment.startedAt,
            config.DELAY_PICKUP_SECONDS,
            "RIDER_PICKUP_DELAY",
          )
        : elapsed(
            stageAt("PICKED_UP"),
            config.DELAY_DELIVERY_SECONDS,
            "DELIVERY_DELAY",
          );
    return { ...duration, evidence: { ...duration.evidence, ...observations } };
  }
  if (order.status === "PICKED_UP")
    return result("UNKNOWN", { missing: "active_assignment" });
  const timing = elapsed(
    stageAt("READY"),
    config.DELAY_ASSIGNMENT_SECONDS,
    "RIDER_ASSIGNMENT_DELAY",
  );
  if (timing.reason !== "RIDER_ASSIGNMENT_DELAY") return timing;
  try {
    const activeOffer = order.offers[0];
    if (
      activeOffer &&
      activeOffer.expiresAt.getTime() > now &&
      (await locations.isOnline(activeOffer.riderId))
    ) {
      return {
        ...timing,
        evidence: {
          ...timing.evidence,
          pending_offer_expires_at: activeOffer.expiresAt.toISOString(),
        },
      };
    }
    const nearby = await nearbyRiders(locations, order.restaurant);
    const scoped = await db.rider.findMany({
      where: {
        id: { in: nearby.map((r) => r.riderId) },
        user: { demoScope: order.restaurant.user.demoScope },
      },
      select: { id: true },
    });
    const room = await ridersWithRoom(
      db,
      scoped.map((r) => r.id),
      order.restaurant.user.demoScope,
    );
    return {
      reason: room.size
        ? ("RIDER_ASSIGNMENT_DELAY" as const)
        : ("NO_AVAILABLE_RIDER" as const),
      evidence: {
        ...timing.evidence,
        online_nearby: scoped.length,
        with_capacity: room.size,
        radius_km: config.RIDER_SEARCH_RADIUS_KM,
        dispatch_cycle: order.dispatchCycle,
      },
    };
  } catch (error) {
    if (!(error instanceof Failure) || error.status !== 503) throw error;
    return {
      ...timing,
      reason: "UNKNOWN" as const,
      evidence: { ...timing.evidence, missing: "rider_availability" },
    };
  }
}
