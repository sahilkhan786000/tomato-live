import type { PrismaClient } from "@prisma/client";

export type SurgePolicy = {
  radiusKm: number;
  minWaitSeconds: number;
  minReady: number;
  multiplier: number;
};

export async function surgeRadius(
  db: PrismaClient,
  orderId: string,
  pickup: { lat: number; lng: number },
  scope: string | null,
  onlineIds: string[],
  policy: SurgePolicy,
  maxCapacity: number,
) {
  const [age] = await db.$queryRaw<{ seconds: number | null }[]>`
 SELECT EXTRACT(epoch FROM ((clock_timestamp() AT TIME ZONE 'UTC')-min("createdAt")))::float8 AS seconds
 FROM "OrderStatusHistory" WHERE "orderId"=${orderId}::uuid AND status='READY'`;
  if (age.seconds === null || age.seconds < policy.minWaitSeconds) return null;
  const [area] = await db.$queryRaw<{ ready: number; slots: number }[]>`
 SELECT (
  SELECT count(*)::int FROM "Order" o JOIN "Restaurant" p ON p.id=o."restaurantId"
  JOIN "User" u ON u.id=p.id
  WHERE o.status='READY' AND u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid
   AND p.lat BETWEEN ${pickup.lat - policy.radiusKm / 110} AND ${pickup.lat + policy.radiusKm / 110}
   AND 6371 * acos(least(1,greatest(-1,
     sin(radians(p.lat))*sin(radians(${pickup.lat}::float8))+
     cos(radians(p.lat))*cos(radians(${pickup.lat}::float8))*cos(radians(p.lng-${pickup.lng}::float8)))))
    <= ${policy.radiusKm}::float8
   AND NOT EXISTS (SELECT 1 FROM "Assignment" a WHERE a."orderId"=o.id AND a."endedAt" IS NULL)
   AND NOT EXISTS (SELECT 1 FROM "DispatchOffer" f WHERE f."orderId"=o.id AND f."closedAt" IS NULL
     AND f."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC')
 ) AS ready, (
  SELECT COALESCE(sum(greatest(0,least(r.capacity,${maxCapacity}::integer)-r."activeLoad" -
   (SELECT count(*) FROM "DispatchOffer" f WHERE f."riderId"=r.id AND f."closedAt" IS NULL
    AND f."expiresAt" > clock_timestamp() AT TIME ZONE 'UTC'))),0)::float8
  FROM "Rider" r JOIN "User" u ON u.id=r.id
  WHERE r.id=ANY(${onlineIds}::uuid[]) AND u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid
 ) AS slots`;
  if (area.ready < policy.minReady || area.ready < 2 * Math.max(1, area.slots))
    return null;
  return Math.min(50, policy.radiusKm * policy.multiplier);
}
