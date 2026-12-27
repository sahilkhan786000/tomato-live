import { randomUUID } from "node:crypto";
import { type PrismaClient, Role } from "@prisma/client";
import { z } from "zod";
import { sign } from "./auth.js";
import { maxGeoLatitude } from "./locations.js";
const count = z.number().int().min(0).max(1000);
export const actorInput = z.strictObject({
  riders: count,
  restaurants: count,
  customers: count,
  near: z.strictObject({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().positive().max(2147483647),
});
export async function provision(
  db: PrismaClient,
  input: z.infer<typeof actorInput>,
  secret: string,
  demoScope?: string,
) {
  function group(length: number, role: Role) {
    return Array.from({ length }, () => ({
      id: randomUUID(),
      role,
      demoScope,
    }));
  }
  const riders = group(input.riders, Role.RIDER);
  const customers = group(input.customers, Role.CUSTOMER);
  const restaurants = group(input.restaurants, Role.RESTAURANT);
  const profile = ({ id }: { id: string }) => ({ id, ...input.near });
  // Seed initial positions in a small ring. A real ping establishes presence.
  function nearby({ id }: { id: string }, index: number, group: unknown[]) {
    const angle = (index / group.length) * 2 * Math.PI;
    const lat = input.near.lat + 0.0002 * Math.cos(angle);
    const lng = input.near.lng + 0.0002 * Math.sin(angle);
    return {
      id,
      lat: Math.max(-maxGeoLatitude, Math.min(maxGeoLatitude, lat)),
      lng: ((lng + 540) % 360) - 180,
    };
  }
  // Generate all keys up front so four bulk inserts can share one transaction.
  await db.$transaction([
    db.user.createMany({ data: [...riders, ...customers, ...restaurants] }),
    db.customer.createMany({ data: customers.map(profile) }),
    db.restaurant.createMany({ data: restaurants.map(nearby) }),
    db.rider.createMany({
      data: riders.map((u, index) => ({
        ...nearby(u, index, riders),
        capacity: input.rider_capacity,
      })),
    }),
  ]);
  const actor = ({ id, role }: { id: string; role: Role }) => ({
    id,
    token: sign(id, role, secret),
  });
  return {
    riders: riders.map((u) => ({
      ...actor(u),
      capacity: input.rider_capacity,
    })),
    restaurants: restaurants.map(actor),
    customers: customers.map(actor),
  };
}
