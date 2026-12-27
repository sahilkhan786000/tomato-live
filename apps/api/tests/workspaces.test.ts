import "dotenv/config";
import { once } from "node:events";
import { createLabWorker } from "../src/simulation/runner.js";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { RiderLocations } from "../src/locations.js";
import {
  createDispatchQueue,
  createDispatchWorker,
  relayDispatch,
} from "../src/dispatch-queue.js";

const config = environment.parse({
  ...process.env,
  ENABLE_EVAL_HOOKS: "true",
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
const actors: string[] = [];
const orders: string[] = [];
const riders: string[] = [];
beforeAll(async () => {
  await redis.connect();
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
      db.orderItem.deleteMany({ where: { orderId } }),
      db.paymentEvent.deleteMany({ where: { payment: { orderId } } }),
      db.payment.deleteMany({ where: { orderId } }),
      db.order.deleteMany({ where: { id: orderId } }),
      db.idempotencyRecord.deleteMany({ where: { userId: { in: actors } } }),
      db.user.deleteMany({ where: { id: { in: actors } } }),
    ]);
    for (const id of riders) {
      await redis.del("tomato:riders:latest:" + id);
      await redis.zrem("tomato:riders:geo", id);
      await redis.zrem("tomato:riders:last-seen", id);
    }
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

type Actor = { id: string; token: string };
type Session = {
  workspaceKey: string;
  near: { lat: number; lng: number };
  customers: Actor[];
  restaurants: Actor[];
  riders: Actor[];
};
async function demo(): Promise<Session> {
  const { body } = await request(app).post("/api/demo/session").expect(201);
  const session: Session = body;
  for (const group of [session.customers, session.restaurants, session.riders])
    actors.push(...group.map((a) => a.id));
  riders.push(session.riders[0].id);
  return session;
}
const auth = (actor: Actor) => ({
  type: "bearer" as const,
  token: actor.token,
});
function post(path: string, actor: Actor, payload?: object) {
  const token = auth(actor);
  return request(app)
    .post(path)
    .auth(token.token, { type: token.type })
    .send(payload ?? {});
}
function get(path: string, actor: Actor) {
  return request(app).get(path).auth(actor.token, { type: "bearer" });
}

it("restores all demo actors with the original eight-hour deadline and rejects actor, altered and expired keys", async () => {
  const original = await demo();
  const resume = (key: string) =>
    request(app).post("/api/demo/resume").auth(key, { type: "bearer" });
  const key = original.workspaceKey;
  expect(key).toMatch(/^tlw_/);
  await resume(original.customers[0].token).expect(401);
  await resume(key + "a").expect(401);
  await request(app)
    .get("/api/workspace")
    .auth(key, { type: "bearer" })
    .expect(401);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now");
  try {
    clock.mockReturnValue(now + 3600_000);
    const { body } = await resume(key).expect(200);
    expect(body.workspaceKey).toBeUndefined();
    for (const group of ["customers", "restaurants", "riders"] as const) {
      const restored: Actor[] = body[group];
      expect(restored.map((a) => a.id).sort()).toEqual(
        original[group].map((a) => a.id).sort(),
      );
      for (const actor of restored) {
        await get("/api/workspace", actor).expect(200);
      }
    }
    await get("/api/operations", body.customers[0]).expect(200);
    clock.mockReturnValue(now + 8 * 3600_000 + 1000);
    await resume(key).expect(401);
    await get("/api/workspace", body.customers[0]).expect(401);
  } finally {
    clock.mockRestore();
  }
});

it("runs the guided demo through real payment, queue dispatch, rider movement and delivery without crossing scopes", async () => {
  const one = await demo(),
    two = await demo();
  const [customer] = one.customers,
    [kitchen] = one.restaurants,
    [rider] = one.riders;
  const [outside] = two.customers,
    [unrelatedRider] = two.riders;
  const body = {
    restaurant_id: kitchen.id,
    items: [{ name: "Lunch", quantity: 1, unit_price: 500 }],
  };
  await post("/api/orders", outside, body)
    .set("Idempotency-Key", randomUUID())
    .expect(404);
  const order = (
    await post("/api/orders", customer, body)
      .set("Idempotency-Key", randomUUID())
      .expect(201)
  ).body.id;
  orders.push(order);
  await post("/api/demo/orders/" + order + "/pay", outside).expect(404);
  await post("/api/demo/orders/" + order + "/pay", customer).expect(200, {
    paid: true,
  });
  await post("/api/demo/orders/" + order + "/pay", customer).expect(200, {
    paid: true,
  });
  expect(
    await db.paymentEvent.count({ where: { payment: { orderId: order } } }),
  ).toBe(1);
  const change = (actor: Actor, status: string) =>
    post("/api/orders/" + order + "/status", actor, { status });
  await change(kitchen, "ACCEPTED").expect(200);
  const v = await get("/api/workspace", kitchen).expect(200);
  expect(v.body.orders[0]).toMatchObject({
    id: order,
    status: "ACCEPTED",
    payment: { succeededAt: expect.any(String) },
  });
  const pickup = v.body.orders[0].restaurant;
  await post("/api/riders/" + unrelatedRider.id + "/location", unrelatedRider, {
    lat: pickup.lat,
    lng: pickup.lng,
  }).expect(200);
  await post("/api/riders/" + rider.id + "/location", rider, {
    ...one.near,
    lat: one.near.lat + 0.001,
  }).expect(200);
  const queue = createDispatchQueue(config.REDIS_URL),
    worker = createDispatchWorker(db, locations, config.REDIS_URL);
  try {
    await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
    await change(kitchen, "READY").expect(200);
    await relayDispatch(db, queue);
    const offer = await vi.waitFor(
      async () => {
        const response = await get("/api/workspace", rider).expect(200);
        expect(response.body.offers).toHaveLength(1);
        return response.body.offers[0];
      },
      { timeout: 5000 },
    );
    expect(offer).toMatchObject({
      order_id: order,
      expires_at: expect.any(String),
    });
    await get(
      "/api/riders/" + unrelatedRider.id + "/offers",
      unrelatedRider,
    ).expect(200, { offers: [] });
    await post(
      "/api/riders/" + rider.id + "/offers/" + offer.offer_id + "/accept",
      rider,
    ).expect(200);
    await change(rider, "PICKED_UP").expect(200);
    await post("/api/riders/" + rider.id + "/location", rider, {
      ...one.near,
      lat: one.near.lat + 0.004,
    }).expect(200);
    await get("/api/demo/orders/" + order + "/delay", customer).expect(200);
    await get("/api/admin/orders/" + order + "/delay", customer).expect(403);
    await change(rider, "DELIVERED").expect(200);
    const operations = await get("/api/operations", customer).expect(200);
    expect(operations.body).toMatchObject({
      scope: "demo",
      dispatch: { assignments: 0 },
    });
    expect(operations.body.fleet.map((row: Actor) => row.id)).toEqual([
      rider.id,
    ]);
    expect(
      operations.body.events.some(
        (event: { order_id: string; event: string }) =>
          event.order_id === order && event.event === "DELIVERED",
      ),
    ).toBe(true);
    const isolated = await get("/api/operations", outside).expect(200);
    expect(isolated.body.orders).toHaveLength(0);
  } finally {
    await worker.close();
    await queue.close();
  }
}, 15000);

it("restricts the lab to demo customers, validates bounds and verifies a real signed webhook race without touching workspace orders", async () => {
  const first = await demo(),
    second = await demo(),
    path = "/api/demo/lab";
  const customer = first.customers[0];
  await request(app).get(path).expect(401);
  await get(path, first.riders[0]).expect(403);
  await get(path, first.restaurants[0]).expect(403);
  await post(path, customer, { scenario: "load", orders: 301 }).expect(400);
  await post(path, customer, {
    scenario: "load",
    url: "https://untrusted.invalid",
  }).expect(400);
  const disabled = createApp(
    { ...config, ENABLE_EVAL_HOOKS: false },
    db,
    redis,
    locations,
  );
  await request(disabled)
    .get(path)
    .auth(customer.token, { type: "bearer" })
    .expect(404);
  const count = await db.user.count();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("Missing test endpoint");
  const worker = createLabWorker(db, redis, { ...config, PORT: address.port });
  try {
    await vi.waitFor(async () =>
      expect((await get(path, customer)).body.online).toBe(true),
    );
    const { body } = await post(path, customer, { scenario: "payment" }).expect(
      202,
    );
    await post(path, customer, { scenario: "limit" }).expect(409);
    expect((await get(path, second.customers[0])).body.run).toBeNull();
    await post(path + "/control", second.customers[0], {
      id: body.run.id,
      action: "stop",
    }).expect(409);
    await vi.waitFor(
      async () => {
        const run = (await get(path, customer).expect(200)).body.run;
        expect(run.status).toBe("passed");
        expect(run.checks[0].detail).toContain("1 payment recorded");
        expect(run.series.at(-1).paid).toBe(1);
        expect(run.details.checkout).toMatchObject({
          item: "Garden bowl",
          total: 24900,
          quantity: 1,
        });
        expect(run.details.payment).toEqual({
          checks: [
            { kind: "forged", status: 401, code: "INVALID_SIGNATURE" },
            { kind: "modified", status: 401, code: "INVALID_SIGNATURE" },
            { kind: "stale", status: 401, code: "INVALID_TIMESTAMP" },
            { kind: "amount", status: 409, code: "AMOUNT_MISMATCH" },
          ],
          submitted: 8,
          accepted: 1,
          duplicates: 7,
          recorded: 1,
        });
        expect(run.details.api).toMatchObject({
          requests: 13,
          expectedBusinessRejections: 11,
          unexpectedFailures: 0,
        });
        expect(JSON.stringify(run)).not.toContain(
          config.PAYMENT_WEBHOOK_SECRET,
        );
        expect(JSON.stringify(run)).not.toContain(customer.token);
        expect(await db.user.count()).toBe(count);
      },
      { timeout: 16000, interval: 300 },
    );
    const next = await post(path, customer, { scenario: "fleet" }).expect(202);
    await post(path + "/control", customer, {
      id: next.body.run.id,
      action: "stop",
    }).expect(204);
    await vi.waitFor(
      async () =>
        expect((await get(path, customer)).body.run.status).toBe("stopped"),
      { timeout: 6000 },
    );
    expect(await db.user.count()).toBe(count);
  } finally {
    await worker.close();
    server.close();
    server.closeAllConnections();
  }
}, 30000);
