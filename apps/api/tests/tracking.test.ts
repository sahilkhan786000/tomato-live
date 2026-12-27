import "dotenv/config";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import request from "supertest";
import { provision } from "../src/actors.js";
import { sign } from "../src/auth.js";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { haversineKm, estimateEta } from "../src/eta.js";
import { RiderLocations } from "../src/locations.js";
import { TrackingHub } from "../src/tracking.js";
import { relayTracking } from "../src/tracking-events.js";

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
const another = redis.duplicate();
const locations = new RiderLocations(redis, 3);
const hubs = [
  new TrackingHub(db, redis, locations, config),
  new TrackingHub(db, another, new RiderLocations(another, 3), config, 150),
];
const app = createApp(config, db, redis, locations, hubs[0]);
const servers: Server[] = [];
const origins: string[] = [];
const controllers: AbortController[] = [];
const orders: string[] = [];
const offerIds: string[] = [];
let actors: Awaited<ReturnType<typeof provision>>;
let admin: { id: string; token: string };
const center = { lat: 29, lng: 77 };
const rider = () => actors.riders[0];
const owner = () => actors.customers[0];

beforeAll(async () => {
  await Promise.all([redis.connect(), another.connect()]);
  actors = await provision(
    db,
    {
      riders: 2,
      customers: 2,
      restaurants: 2,
      near: center,
      rider_capacity: 8,
    },
    config.JWT_SECRET,
  );
  const adminUser = await db.user.create({ data: { role: "ADMIN" } });
  admin = {
    id: adminUser.id,
    token: sign(adminUser.id, adminUser.role, config.JWT_SECRET),
  };
  await db.customer.update({
    where: { id: owner().id },
    data: { lat: 29.02, lng: 77 },
  });
  for (const api of [app, createApp(config, db, another, undefined, hubs[1])]) {
    const server = await new Promise<Server>((resolve) => {
      const listener = api.listen(0, "127.0.0.1", () => resolve(listener));
    });
    servers.push(server);
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test listener");
    origins.push("http://127.0.0.1:" + address.port);
  }
});
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await vi.waitFor(() =>
    expect(hubs.map((hub) => hub.activeStreams)).toEqual([0, 0]),
  );
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const hub of hubs) hub.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  try {
    const filter = { in: orders };
    await db.$transaction([
      ...orders.map((id) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["order_id"], equals: id } },
        }),
      ),
      ...offerIds.map((id) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["offer_id"], equals: id } },
        }),
      ),
      db.assignment.deleteMany({ where: { orderId: filter } }),
      db.dispatchOffer.deleteMany({ where: { orderId: filter } }),
      db.orderStatusHistory.deleteMany({ where: { orderId: filter } }),
      db.payment.deleteMany({ where: { orderId: filter } }),
      db.order.deleteMany({ where: { id: filter } }),
      db.user.deleteMany({
        where: {
          id: {
            in: [
              admin.id,
              ...Object.values(actors).flatMap((group) =>
                group.map((a) => a.id),
              ),
            ],
          },
        },
      }),
    ]);
    for (const actor of actors.riders) {
      await redis.del("tomato:riders:latest:" + actor.id);
      await redis.zrem("tomato:riders:last-seen", actor.id);
      await redis.zrem("tomato:riders:geo", actor.id);
    }
  } finally {
    redis.disconnect();
    another.disconnect();
    await db.$disconnect();
  }
});

async function order(status: "PLACED" | "READY" = "PLACED") {
  const row = await db.order.create({
    data: {
      status,
      total: 500,
      customerId: owner().id,
      restaurantId: actors.restaurants[0].id,
      payment: { create: { succeededAt: new Date() } },
    },
  });
  orders.push(row.id);
  return row.id;
}
async function change(
  id: string,
  status: string,
  token = actors.restaurants[0].token,
) {
  await request(app)
    .post("/api/orders/" + id + "/status")
    .auth(token, { type: "bearer" })
    .send({ status })
    .expect(200);
  await relayTracking(db, redis);
}
async function assign(id: string) {
  await locations.update(rider().id, { ...center, lat: 29.01 });
  const offer = await db.dispatchOffer.create({
    data: {
      orderId: id,
      riderId: rider().id,
      expiresAt: new Date(Date.now() + 30000),
    },
  });
  offerIds.push(offer.id);
  await request(app)
    .post(`/api/riders/${rider().id}/offers/${offer.id}/accept`)
    .auth(rider().token, { type: "bearer" })
    .expect(200);
  await relayTracking(db, redis);
}

async function stream(id: string, token = owner().token, index = 0) {
  const controller = new AbortController();
  controllers.push(controller);
  const response = await fetch(
    origins[index] + "/api/orders/" + id + "/track",
    {
      headers: {
        Authorization: "Bearer " + token,
        Accept: "text/event-stream",
      },
      signal: controller.signal,
    },
  );
  return { response, controller };
}

async function frames(id: string, token = owner().token, index = 0) {
  const { response, controller } = await stream(id, token, index);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  expect(response.headers.get("x-accel-buffering")).toBe("no");
  expect(response.headers.get("cache-control")).toContain("no-transform");
  if (!response.body) throw new Error("Missing stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function nextFrame(type: string) {
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      while (true) {
        const end = buffer.indexOf("\n\n");
        if (end >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (type === "heartbeat" && frame === ": heartbeat") return true;
          if (frame.startsWith("event: " + type + "\n")) {
            return JSON.parse(frame.split("\ndata: ")[1]);
          }
          continue;
        }
        const part = await reader.read();
        if (part.done) throw new Error("Stream ended before " + type);
        buffer += decoder.decode(part.value, { stream: true });
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  return { nextFrame, controller, reader };
}

it("authenticates owners and authorized participants without accepting URL tokens", async () => {
  const id = await order();
  const base = "/api/orders/" + id + "/track";
  await request(app).get(base).query({ token: owner().token }).expect(401);
  for (const actor of [actors.customers[1], actors.restaurants[1], rider()]) {
    const { response } = await stream(id, actor.token);
    expect(response.status).toBe(403);
    await response.body?.cancel();
  }
  await request(app)
    .get("/api/orders/" + randomUUID() + "/track")
    .auth(owner().token, { type: "bearer" })
    .expect(404);
  for (const token of [
    owner().token,
    actors.restaurants[0].token,
    admin.token,
  ]) {
    const client = await frames(id, token);
    expect(await client.nextFrame("snapshot")).toMatchObject({
      id,
      status: "PLACED",
      rider_id: null,
      rider_location: null,
      eta: { state: "unavailable", seconds: null },
    });
  }
});

it("relays status across API instances, then reconnects with current state and cleans up streams", async () => {
  const id = await order();
  const first = await frames(id);
  const second = await frames(id, owner().token, 1);
  await first.nextFrame("snapshot");
  await second.nextFrame("snapshot");
  await change(id, "ACCEPTED");
  const a = await first.nextFrame("status"),
    b = await second.nextFrame("status");
  expect(a).toMatchObject({ status: "ACCEPTED", id });
  expect(b.version).toEqual(a.version);
  first.controller.abort();
  second.controller.abort();
  await vi.waitFor(() =>
    expect(hubs.map((h) => h.activeStreams)).toEqual([0, 0]),
  );
  // No subscriber watches the order during this change.
  await change(id, "READY");
  const resumed = await frames(id);
  expect(await resumed.nextFrame("snapshot")).toMatchObject({
    id,
    status: "READY",
    rider_location: null,
  });
});

it("streams assignment, matching rider locations and stage-dependent ETA across instances", async () => {
  const id = await order("READY");
  const client = await frames(id, owner().token, 1);
  await client.nextFrame("snapshot");
  await assign(id);
  const assigned = await client.nextFrame("assignment");
  expect(assigned).toMatchObject({
    id,
    status: "READY",
    rider_id: rider().id,
    eta: { state: "estimated" },
  });
  const participant = await frames(id, rider().token);
  expect(await participant.nextFrame("snapshot")).toMatchObject({
    rider_id: rider().id,
  });
  await locations.update(actors.riders[1].id, { lat: 10, lng: 20 });
  const position = { ...center, lat: 29.001 };
  await locations.update(rider().id, position);
  const location = await client.nextFrame("location");
  expect(location.rider_location).toMatchObject(position);
  expect(location.eta.seconds).toBeLessThan(assigned.eta.seconds);
  await change(id, "PICKED_UP", rider().token);
  const picked = await client.nextFrame("status");
  expect(picked.status).toBe("PICKED_UP");
  expect(picked.eta.seconds).toBeLessThan(location.eta.seconds);
  await change(id, "DELIVERED", rider().token);
  expect(await client.nextFrame("status")).toMatchObject({
    status: "DELIVERED",
    rider_id: null,
    rider_location: null,
    eta: { state: "delivered", seconds: 0 },
  });
  await vi.waitFor(() => expect(hubs[0].activeStreams).toBe(0));
});

it("catches an order invalidation while an initial snapshot is in flight", async () => {
  const id = await order("READY");
  await assign(id);
  const latest = locations.latest.bind(locations);
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const delayed = vi
    .spyOn(locations, "latest")
    .mockImplementationOnce(async (riderId) => {
      const value = await latest(riderId);
      await gate;
      return value;
    });
  const connecting = frames(id);
  try {
    await vi.waitFor(() => expect(delayed).toHaveBeenCalled());
    await change(id, "PICKED_UP", rider().token);
    // Give the real subscriber a turn to receive the published invalidation.
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    release();
  }
  const client = await connecting;
  expect(await client.nextFrame("snapshot")).toMatchObject({
    id,
    status: "PICKED_UP",
  });
});

it("calculates deterministic stage distances and suppresses estimates for missing or stale fixes", () => {
  const pickup = { lat: 0, lng: 0 },
    destination = { lat: 0, lng: 0.02 };
  const now = 1_800_000_000_000;
  const point = { lat: 0, lng: 0.01, last_seen_ms: now };
  expect(haversineKm(pickup, destination)).toBeCloseTo(2.224, 3);
  const before = estimateEta(
    "READY",
    point,
    pickup,
    destination,
    20,
    1.25,
    now,
  );
  const after = estimateEta(
    "PICKED_UP",
    point,
    pickup,
    destination,
    20,
    1.25,
    now,
  );
  expect(before.seconds).toBe(751);
  expect(after.seconds).toBe(251);
  expect(
    estimateEta("READY", null, pickup, destination, 20, 1, now).state,
  ).toBe("unavailable");
  expect(
    estimateEta("READY", point, pickup, destination, 20, 1, now + 60_000),
  ).toMatchObject({ state: "stale", seconds: null });
});

it("sends heartbeat comments and clears a stale ETA without a new ping", async () => {
  const id = await order("READY");
  await assign(id);
  const [seconds, micros] = await redis.time();
  const nearExpiry =
    Number(seconds) * 1000 + Math.floor(Number(micros) / 1000) - 59_000;
  await redis.hset(
    "tomato:riders:latest:" + rider().id,
    "last_seen_ms",
    nearExpiry,
  );
  const client = await frames(id, owner().token, 1);
  expect(await client.nextFrame("snapshot")).toMatchObject({
    eta: { state: "estimated" },
  });
  expect(await client.nextFrame("heartbeat")).toBe(true);
  expect(await client.nextFrame("eta")).toMatchObject({
    rider_location: null,
    eta: { state: "stale", seconds: null },
  });
});
