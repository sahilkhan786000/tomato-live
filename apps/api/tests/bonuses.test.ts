import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { dispatchOrder } from "../src/dispatch.js";
import { dispatchPolicy } from "../src/dispatch-policy.js";
import { provision } from "../src/actors.js";
import { sign } from "../src/auth.js";
import { RiderLocations } from "../src/locations.js";
import { RateLimiter } from "../src/rate-limit.js";

const config = environment.parse({
  ...process.env,
  JWT_SECRET: randomUUID(),
  PAYMENT_WEBHOOK_SECRET: randomUUID(),
  ENABLE_EVAL_HOOKS: "true",
  ENABLE_ROUTE_BATCHING: "true",
  ENABLE_SURGE_DISPATCH: "true",
  TRUST_PROXY_CIDRS: "127.0.0.0/8,::1/128",
  CORS_ORIGINS: "https://tracking.example.test",
});
const db = new PrismaClient();
const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  enableOfflineQueue: false,
});
const locations = new RiderLocations(redis, 3);
const policy = dispatchPolicy(config);
const app = createApp(config, db, redis, locations);
const center = { lat: 32, lng: 78 };
let actors: Awaited<ReturnType<typeof provision>>;
let admin: { id: string; token: string };
const orders: string[] = [];
const people: string[] = [];
beforeAll(async () => {
  await redis.connect();
  actors = await provision(
    db,
    {
      riders: 2,
      restaurants: 2,
      customers: 2,
      near: center,
      rider_capacity: 2,
    },
    config.JWT_SECRET,
  );
  people.push(
    ...Object.values(actors).flatMap((group) => group.map((actor) => actor.id)),
  );
  const user = await db.user.create({ data: { role: "ADMIN" } });
  people.push(user.id);
  admin = { id: user.id, token: sign(user.id, user.role, config.JWT_SECRET) };
});
afterAll(async () => {
  try {
    const orderId = { in: orders };
    const offers = await db.dispatchOffer.findMany({ where: { orderId } });
    await db.$transaction([
      ...orders.map((id) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["order_id"], equals: id } },
        }),
      ),
      ...offers.map((o) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["offer_id"], equals: o.id } },
        }),
      ),
      db.assignment.deleteMany({ where: { orderId } }),
      db.dispatchOffer.deleteMany({ where: { orderId } }),
      db.orderStatusHistory.deleteMany({ where: { orderId } }),
      db.order.deleteMany({ where: { id: orderId } }),
      db.user.deleteMany({ where: { id: { in: people } } }),
    ]);
    for (const r of actors.riders) {
      await offline(r.id);
      await redis.zrem("tomato:riders:geo", r.id);
      await redis.zrem("tomato:riders:last-seen", r.id);
    }
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});
const offline = (riderId: string) =>
  redis.del("tomato:riders:latest:" + riderId);
async function fixture({ customer = 0, restaurant = 0, age = 0 } = {}) {
  const result = await db.order.create({
    data: {
      customerId: actors.customers[customer].id,
      restaurantId: actors.restaurants[restaurant].id,
      status: "READY",
      total: 500,
      history: {
        create: {
          status: "READY",
          createdAt: new Date(Date.now() - age * 1000),
        },
      },
    },
  });
  orders.push(result.id);
  return result.id;
}
async function pending(id: string) {
  return db.dispatchOffer.findFirst({
    where: { orderId: id, status: "PENDING" },
  });
}
function accept(offerId: string, index = 0) {
  const rider = actors.riders[index];
  return request(app)
    .post(`/api/riders/${rider.id}/offers/${offerId}/accept`)
    .auth(rider.token, { type: "bearer" });
}
function move(id: string, status: string, index = 0) {
  return request(app)
    .post(`/api/orders/${id}/status`)
    .auth(actors.riders[index].token, { type: "bearer" })
    .send({ status });
}

it("applies a shared atomic Redis quota across callers and expires the window", async () => {
  const key = "test:" + randomUUID();
  const two = [new RateLimiter(redis), new RateLimiter(redis)];
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      two[index % 2].check([key], [4], 5000),
    ),
  );
  expect(results.filter((value) => value === 0)).toHaveLength(4);
  expect(results.filter((value) => value > 0)).toHaveLength(8);
  expect(await redis.get("tomato:limit:" + key)).toBe("4");
  await redis.pexpire("tomato:limit:" + key, 1);
  await vi.waitFor(async () =>
    expect(await redis.exists("tomato:limit:" + key)).toBe(0),
  );
  expect(await two[0].check([key], [4], 5000)).toBe(0);
  await redis.del("tomato:limit:" + key);
});
it("keeps public eval available, returns Retry-After under abuse, and limits failed authentication", async () => {
  const empty = {
    riders: 0,
    restaurants: 0,
    customers: 0,
    rider_capacity: 2,
    near: center,
  };
  for (let i = 0; i < 10; i++) {
    await request(app)
      .post("/api/eval/actors")
      .set("X-Forwarded-For", "192.0.2.35")
      .send(empty)
      .expect(200, { riders: [], restaurants: [], customers: [] });
  }
  const limited = await request(app)
    .post("/api/eval/actors")
    .set("X-Forwarded-For", "192.0.2.35")
    .send(empty)
    .expect(429);
  expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
  expect(limited.body.error.code).toBe("RATE_LIMITED");
  await request(app)
    .post("/api/eval/actors")
    .set("X-Forwarded-For", "192.0.2.36")
    .send(empty)
    .expect(200);
  const auths = await Promise.all(
    Array.from({ length: 61 }, () =>
      request(app)
        .get("/api/me")
        .set("X-Forwarded-For", "192.0.2.37")
        .auth("invalid", { type: "bearer" }),
    ),
  );
  expect(auths.filter((response) => response.status === 401)).toHaveLength(60);
  expect(auths.filter((response) => response.status === 429)).toHaveLength(1);
  await request(app)
    .get("/api/me")
    .set("X-Forwarded-For", "192.0.2.37")
    .auth(admin.token, { type: "bearer" })
    .expect(200);
});
it("allows a normal minute of location updates and rejects actor-specific bursts", async () => {
  const rider = actors.riders[1];
  const ping = () =>
    request(app)
      .post("/api/riders/" + rider.id + "/location")
      .auth(rider.token, { type: "bearer" })
      .send(center);
  for (let i = 0; i < 12; i++) await ping().expect(200);
  const burst = await Promise.all(Array.from({ length: 49 }, ping));
  expect(burst.filter((response) => response.status === 429)).toHaveLength(1);
  expect(burst.filter((response) => response.status === 200)).toHaveLength(48);
  await offline(rider.id);
  await request(app)
    .post("/api/riders/" + actors.riders[0].id + "/location")
    .auth(actors.riders[0].token, { type: "bearer" })
    .send(center)
    .expect(200);
});
it("persists a compatible two-order route, enforces stop sequence, and releases capacity", async () => {
  const rider = actors.riders[0];
  await db.restaurant.update({
    where: { id: actors.restaurants[0].id },
    data: center,
  });
  await db.customer.update({
    where: { id: actors.customers[0].id },
    data: { lat: center.lat + 0.015, lng: center.lng },
  });
  await db.restaurant.update({
    where: { id: actors.restaurants[1].id },
    data: { lat: center.lat + 0.003, lng: center.lng },
  });
  await db.customer.update({
    where: { id: actors.customers[1].id },
    data: { lat: center.lat + 0.02, lng: center.lng },
  });
  await locations.update(rider.id, center);
  const first = await fixture(),
    pair = await fixture({ customer: 1, restaurant: 1 });
  await dispatchOrder(db, locations, first, policy);
  await accept((await pending(first))!.id).expect(200);
  await dispatchOrder(db, locations, pair, policy);
  const offered = await pending(pair);
  expect(offered?.riderId).toBe(rider.id);
  const reply = await accept(offered!.id).expect(200);
  expect(reply.body.batch_anchor_order_id).toBe(first);
  const stored = await db.assignment.findUniqueOrThrow({
    where: { id: reply.body.assignment_id },
  });
  expect(stored.batchAddedMeters).toBeGreaterThan(0);
  expect(stored.batchAnchorDelaySeconds).toBeLessThanOrEqual(
    config.BATCH_MAX_ANCHOR_DELAY_SECONDS,
  );
  const workspace = await request(app)
    .get("/api/workspace")
    .auth(rider.token, { type: "bearer" })
    .expect(200);
  expect(workspace.body.route_batches).toEqual([
    {
      order_id: pair,
      anchor_order_id: first,
      pickup_blocked: true,
      delivery_blocked: true,
    },
  ]);
  const third = await fixture();
  await dispatchOrder(db, locations, third, policy);
  expect(await pending(third)).toBeNull();
  expect(
    (await db.rider.findUniqueOrThrow({ where: { id: rider.id } })).activeLoad,
  ).toBe(2);
  await move(pair, "PICKED_UP").expect(409);
  await move(first, "PICKED_UP").expect(200);
  await move(pair, "PICKED_UP").expect(200);
  await move(pair, "DELIVERED").expect(409);
  await move(first, "DELIVERED").expect(200);
  await move(pair, "DELIVERED").expect(200);
  expect(
    (await db.rider.findUniqueOrThrow({ where: { id: rider.id } })).activeLoad,
  ).toBe(0);
});
it("rejects incompatible detours even when the nearest rider has a spare slot, and rechecks the offer", async () => {
  const rider = actors.riders[0];
  await locations.update(rider.id, center);
  const first = await fixture();
  await dispatchOrder(db, locations, first, policy);
  await accept((await pending(first))!.id).expect(200);
  const pair = await fixture({ customer: 1, restaurant: 1 });
  await dispatchOrder(db, locations, pair, policy);
  const old = await pending(pair);
  expect(old).not.toBeNull();
  await db.customer.update({
    where: { id: actors.customers[1].id },
    data: { lat: center.lat - 0.05, lng: center.lng },
  });
  const rejection = await accept(old!.id).expect(409);
  expect(rejection.body.error.code).toBe("BATCH_ROUTE_CHANGED");
  expect(
    (await db.dispatchOffer.findUniqueOrThrow({ where: { id: old!.id } }))
      .status,
  ).toBe("CANCELLED");
  const incompatible = await fixture({ customer: 1, restaurant: 1 });
  await dispatchOrder(db, locations, incompatible, policy);
  expect(await pending(incompatible)).toBeNull();
  expect(
    (await db.rider.findUniqueOrThrow({ where: { id: rider.id } })).activeLoad,
  ).toBe(1);
  await move(first, "PICKED_UP").expect(200);
  await move(first, "DELIVERED").expect(200);
});
it("keeps a fresh order in the normal radius and expands only on aged local demand pressure", async () => {
  const [inner, outer] = actors.riders;
  await offline(inner.id);
  await locations.update(outer.id, {
    lat: center.lat + 0.035,
    lng: center.lng,
  });
  const fresh = await fixture();
  await dispatchOrder(db, locations, fresh, policy);
  expect(await pending(fresh)).toBeNull();
  await locations.update(inner.id, center);
  const normal = await fixture({ age: 40 });
  await dispatchOrder(db, locations, normal, policy);
  const normalOffer = await pending(normal);
  expect(normalOffer?.riderId).toBe(inner.id);
  await offline(inner.id);
  const pressured = await fixture({ age: 40 });
  // Add demand in the scope and normal radius without leaving runnable jobs in Redis.
  await fixture({ age: 40 });
  await fixture({ age: 40 });
  await dispatchOrder(db, locations, pressured, policy);
  expect((await pending(pressured))?.riderId).toBe(outer.id);
});
it("enforces the origin allowlist and exposes bounded metrics only to admins", async () => {
  await request(app)
    .options("/api/orders")
    .set("Origin", "https://tracking.example.test")
    .set("Access-Control-Request-Method", "POST")
    .expect("Access-Control-Allow-Origin", "https://tracking.example.test")
    .expect(204);
  await request(app)
    .get("/health")
    .set("Origin", "https://untrusted.example.test")
    .expect(403);
  await request(app)
    .get("/api/admin/metrics")
    .auth(actors.customers[0].token, { type: "bearer" })
    .expect(403);
  const { body } = await request(app)
    .get("/api/admin/metrics")
    .auth(admin.token, { type: "bearer" })
    .expect(200);
  expect(body.http.routes["POST /api/riders/:id/location"]).toBeDefined();
  expect(JSON.stringify(body)).not.toContain(actors.riders[0].id);
  expect(body.sse_active).toBe(0);
});
it("meters order creation, offer writes, and support per authenticated actor", async () => {
  const normal = createApp(
    { ...config, ENABLE_EVAL_HOOKS: false },
    db,
    redis,
    locations,
  );
  const customer = actors.customers[1],
    rider = actors.riders[1];
  const calls = [
    {
      limit: 30,
      send: () =>
        request(normal)
          .post("/api/orders")
          .auth(customer.token, { type: "bearer" })
          .send({}),
    },
    {
      limit: 60,
      send: () =>
        request(normal)
          .post("/api/riders/" + rider.id + "/offers/no-id/accept")
          .auth(rider.token, { type: "bearer" }),
    },
    {
      limit: 15,
      send: () =>
        request(normal)
          .post("/api/support/ask")
          .auth(customer.token, { type: "bearer" })
          .send({}),
    },
  ];
  for (const { limit, send } of calls) {
    const results = await Promise.all(Array.from({ length: limit + 1 }, send));
    expect(results.filter((result) => result.status === 400)).toHaveLength(
      limit,
    );
    const rejected = results.filter((result) => result.status === 429);
    expect(rejected).toHaveLength(1);
    expect(Number(rejected[0].headers["retry-after"])).toBeGreaterThan(0);
  }
});
