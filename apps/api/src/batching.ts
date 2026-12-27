import type { Prisma } from "@prisma/client";
import { haversineKm } from "./eta.js";
import { presenceMs, type RiderLocations } from "./locations.js";

type Point = { lat: number; lng: number };
type Stops = { restaurant: Point; customer: Point };
export type BatchPolicy = {
  maxAddedKm: number;
  maxDetourKm: number;
  maxAnchorDelaySeconds: number;
  speedKmh: number;
  roadFactor: number;
};
export const stopsSelect = {
  restaurant: { select: { lat: true, lng: true } },
  customer: { select: { lat: true, lng: true } },
} satisfies Prisma.OrderSelect;

export function scoreBatch(
  position: Point,
  anchor: Stops & { status: "READY" | "PICKED_UP" },
  candidate: Stops,
  policy: BatchPolicy,
) {
  const origin = anchor.status === "READY" ? anchor.restaurant : position;
  const directAnchor = haversineKm(origin, anchor.customer);
  const viaPickup =
    haversineKm(origin, candidate.restaurant) +
    haversineKm(candidate.restaurant, anchor.customer);
  const anchorDetour = Math.max(0, viaPickup - directAnchor);
  const added = anchorDetour + haversineKm(anchor.customer, candidate.customer);
  const solo =
    haversineKm(position, candidate.restaurant) +
    haversineKm(candidate.restaurant, candidate.customer);
  const delay = Math.ceil(
    ((anchorDetour * policy.roadFactor) / policy.speedKmh) * 3600,
  );
  return {
    compatible:
      added <= policy.maxAddedKm &&
      added - solo <= policy.maxDetourKm &&
      delay <= policy.maxAnchorDelaySeconds,
    addedMeters: Math.round(added * 1000),
    relativeMeters: Math.round((added - solo) * 1000),
    anchorDelaySeconds: delay,
  };
}

// The caller holds the rider lock. Pickup and release use the same lock, so
// the anchor stage and active assignments remain stable during the decision.
export async function batchPlan(
  tx: Prisma.TransactionClient,
  locations: RiderLocations,
  riderId: string,
  candidate: Stops,
  policy: BatchPolicy,
) {
  const active = await tx.assignment.findMany({
    where: { riderId, endedAt: null },
    select: {
      id: true,
      orderId: true,
      order: { select: { ...stopsSelect, status: true } },
    },
    take: 2,
  });
  const [anchor] = active;
  if (active.length !== 1) return null;
  if (
    !anchor ||
    !(anchor.order.status === "READY" || anchor.order.status === "PICKED_UP")
  )
    return null;
  const position = await locations.latest(riderId);
  if (!position || Date.now() - position.last_seen_ms >= presenceMs)
    return null;
  const score = scoreBatch(
    position,
    { ...anchor.order, status: anchor.order.status },
    candidate,
    policy,
  );
  return score.compatible
    ? {
        batchAnchorId: anchor.id,
        anchorOrderId: anchor.orderId,
        batchAddedMeters: score.addedMeters,
        batchAnchorDelaySeconds: score.anchorDelaySeconds,
      }
    : null;
}
