import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { RiderLocations, riderLocationChannel } from "../src/locations.js";
import { provision } from "../src/actors.js";

const config = environment.parse({
  ...process.env,
  JWT_SECRET: randomUUID(),
  PAYMENT_WEBHOOK_SECRET: randomUUID(),
});
const db = new PrismaClient();
const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  enableOfflineQueue: false,
});
const locations = new RiderLocations(redis, 3);
const app = createApp(config, db, redis, locations);
const geo = "tomato:riders:geo";
const seen = "tomato:riders:last-seen";
const latest = (id: string) => "tomato:riders:latest:" + id;
const center = { lat: 28.6139, lng: 77.209 };
let actors: Awaited<ReturnType<typeof provision>>;

beforeAll(async () => {
  await redis.connect();
  actors = await provision(
    db,
    {
      riders: 4,
      restaurants: 1,
      customers: 0,
      near: center,
      rider_capacity: 2,
    },
    config.JWT_SECRET,
  );
});
afterAll(async () => {
  try {
    if (actors) {
      const ids = actors.riders.map((r) => r.id);
      await redis.del(...ids.map(latest));
      await redis.zrem(seen, ...ids);
      await redis.zrem(geo, ...ids);
      await db.user.deleteMany({
        where: { id: { in: [...ids, ...actors.restaurants.map((r) => r.id)] } },
      });
    }
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});
function ping(index: number, body: object, token = actors.riders[index].token) {
  return request(app)
    .post("/api/riders/" + actors.riders[index].id + "/location")
    .auth(token, { type: "bearer" })
    .send(body);
}

it("validates coordinates and enforces rider identity", async () => {
  const rider = actors.riders[0];
  await request(app)
    .post("/api/riders/" + rider.id + "/location")
    .send(center)
    .expect(401);
  await ping(0, center, actors.riders[1].token).expect(403);
  await ping(0, center, actors.restaurants[0].token).expect(403);
  for (const body of [
    { ...center, lat: 90 },
    { ...center, lng: 181 },
    { ...center, sequence: -1 },
    { lat: "28", lng: 77 },
  ]) {
    await ping(0, body).expect(400);
  }
  expect(await redis.exists(latest(rider.id))).toBe(0);
});
it("finds the nearest live riders in distance order and respects the radius", async () => {
  const ids = actors.riders.map((r) => r.id);
  expect(
    (await locations.nearest(center)).filter((r) => ids.includes(r.riderId)),
  ).toEqual([]);
  await ping(1, { ...center, lng: center.lng + 0.01 }).expect(200, {
    accepted: true,
  });
  await ping(0, { ...center, lng: center.lng + 0.001 }).expect(200, {
    accepted: true,
  });
  const candidates = (await locations.nearest(center)).filter((r) =>
    ids.includes(r.riderId),
  );
  expect(candidates.map((r) => r.riderId)).toEqual(ids.slice(0, 2));
  expect(candidates[0].distanceKm).toBeLessThan(candidates[1].distanceKm);
  expect(
    (await locations.nearest(center, { radiusKm: 0.3 })).filter((r) =>
      ids.includes(r.riderId),
    ),
  ).toEqual([candidates[0]]);
});
it("ignores old and duplicate sequences without refreshing presence", async () => {
  const id = actors.riders[2].id;
  await ping(2, { ...center, sequence: 7 }).expect(200, { accepted: true });
  const before = await redis.hgetall(latest(id));
  for (const sequence of [7, 6, undefined]) {
    await ping(2, { ...center, lng: 77.21, sequence }).expect(200, {
      accepted: false,
    });
  }
  expect(await redis.hgetall(latest(id))).toEqual(before);
  expect(await redis.pttl(latest(id))).toBeGreaterThan(0);
  expect(await redis.pttl(latest(id))).toBeLessThanOrEqual(60000);
  await Promise.all([
    ping(2, { ...center, sequence: 8 }),
    ping(2, { ...center, sequence: 9 }),
  ]);
  expect(await redis.hget(latest(id), "sequence")).toBe("9");
});
it("excludes stale GEO hits before cleanup and allows a fresh session after expiration", async () => {
  const id = actors.riders[3].id;
  await ping(3, { ...center, sequence: 10 }).expect(200, { accepted: true });
  const [seconds, micros] = await redis.time();
  const serverMs = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
  await redis.zadd(seen, serverMs - 60000, id);
  expect(await redis.zscore(geo, id)).not.toBeNull();
  expect((await locations.nearest(center)).some((r) => r.riderId === id)).toBe(
    false,
  );
  await locations.prune();
  expect(await redis.zscore(geo, id)).toBeNull();
  // Advance the key expiration independently of the sorted-set score.
  await redis.pexpire(latest(id), 1);
  await vi.waitFor(async () => expect(await redis.exists(latest(id))).toBe(0));
  await ping(3, { ...center, sequence: 0 }).expect(200, { accepted: true });
  await locations.prune();
  expect((await locations.nearest(center)).some((r) => r.riderId === id)).toBe(
    true,
  );
});
it("publishes accepted updates with server time for tracking subscribers", async () => {
  const subscriber = redis.duplicate({ lazyConnect: true });
  try {
    await subscriber.connect();
    const messages: unknown[] = [];
    subscriber.on("message", (_, payload) =>
      messages.push(JSON.parse(payload)),
    );
    await subscriber.subscribe(riderLocationChannel);
    await ping(3, { ...center, sequence: 1 }).expect(200, { accepted: true });
    const id = actors.riders[3].id;
    const stored = await redis.hget(latest(id), "last_seen_ms");
    await vi.waitFor(() =>
      expect(messages).toContainEqual({
        rider_id: id,
        ...center,
        last_seen_ms: Number(stored),
      }),
    );
  } finally {
    subscriber.disconnect();
  }
});
it("returns 503 when Redis is disconnected and fails discovery closed", async () => {
  const disconnected = new Redis(config.REDIS_URL, { lazyConnect: true });
  try {
    disconnected.disconnect();
    const offline = new RiderLocations(disconnected, 3);
    const rider = actors.riders[0];
    await request(createApp(config, db, disconnected, offline))
      .post("/api/riders/" + rider.id + "/location")
      .auth(rider.token, { type: "bearer" })
      .send(center)
      .expect(503);
    await expect(offline.nearest(center)).rejects.toMatchObject({
      status: 503,
    });
  } finally {
    disconnected.disconnect();
  }
});
