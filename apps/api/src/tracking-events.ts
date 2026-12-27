import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { z } from "zod";
import { scopedChannel } from "./locations.js";

export const trackingChannel = "tomato:tracking:changed";
export const trackingChange = z.object({
  order_id: z.string().uuid(),
  event_id: z.string().uuid(),
});

export async function relayTracking(db: PrismaClient, redis: Redis) {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      { id: string; payload: unknown; scope: string | null }[]
    >`
  SELECT e.id,e.payload,u."demoScope" AS scope FROM "OutboxEvent" e
  LEFT JOIN "Order" o ON o.id=(e.payload->>'order_id')::uuid
  LEFT JOIN "User" u ON u.id=o."customerId"
  WHERE e."publishedAt" IS NULL AND e.topic IN ('order.status_changed','dispatch.assigned')
  ORDER BY e."createdAt",e.id LIMIT 100 FOR UPDATE OF e SKIP LOCKED`;
    if (!rows.length) return 0;
    const batch = redis.pipeline();
    for (const { id, payload, scope } of rows) {
      const { order_id } = z
        .object({ order_id: z.string().uuid() })
        .parse(payload);
      batch.publish(
        scopedChannel(trackingChannel, scope),
        JSON.stringify({ order_id, event_id: id }),
      );
    }
    const result = await batch.exec();
    if (!result || result.some(([error]) => error))
      throw new Error("Tracking publication failed");
    await tx.outboxEvent.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { publishedAt: new Date() },
    });
    return rows.length;
  });
}
