import "dotenv/config";
import { randomUUID, createHmac } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, beforeAll, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { sign } from "../src/auth.js";
import { provision } from "../src/actors.js";
import { transitionInTransaction } from "../src/orders.js";

const config = environment.parse({
  ...process.env,
  JWT_SECRET: randomUUID(),
  PAYMENT_WEBHOOK_SECRET: randomUUID(),
});
const db = new PrismaClient();
const redis = new Redis(config.REDIS_URL, { lazyConnect: true });
const app = createApp(config, db, redis);
let actors: Awaited<ReturnType<typeof provision>>;
let admin: string;
const ids: string[] = [];
beforeAll(async () => {
  actors = await provision(
    db,
    {
      riders: 2,
      customers: 2,
      restaurants: 2,
      near: { lat: 28, lng: 77 },
      rider_capacity: 2,
    },
    config.JWT_SECRET,
  );
  for (const group of Object.values(actors))
    ids.push(...group.map((u) => u.id));
  const user = await db.user.create({ data: { role: "ADMIN" } });
  ids.push(user.id);
  admin = sign(user.id, user.role, config.JWT_SECRET);
});
afterAll(async () => {
  redis.disconnect();
  const orders = await db.order.findMany({
    where: { customerId: { in: ids } },
    select: { id: true },
  });
  const orderId = { in: orders.map((o) => o.id) };
  await db.$transaction([
    ...orders.map((o) =>
      db.outboxEvent.deleteMany({
        where: { payload: { path: ["order_id"], equals: o.id } },
      }),
    ),
    db.paymentEvent.deleteMany({ where: { payment: { orderId } } }),
    db.payment.deleteMany({ where: { orderId } }),
    db.orderItem.deleteMany({ where: { orderId } }),
    db.orderStatusHistory.deleteMany({ where: { orderId } }),
    db.assignment.deleteMany({ where: { orderId } }),
    db.order.deleteMany({ where: { id: orderId } }),
    db.idempotencyRecord.deleteMany({ where: { userId: { in: ids } } }),
    db.user.deleteMany({ where: { id: { in: ids } } }),
  ]);
  await db.$disconnect();
});
const customer = () => actors.customers[0].token;
const restaurant = () => actors.restaurants[0].token;
const input = () => ({
  restaurant_id: actors.restaurants[0].id,
  items: [{ name: "Rice", quantity: 2, unit_price: 250 }],
});
function place(
  key: string = randomUUID(),
  body = input(),
  token = customer(),
  server = app,
) {
  return request(server)
    .post("/api/orders")
    .auth(token, { type: "bearer" })
    .set("Idempotency-Key", key)
    .send(body);
}
async function fresh(): Promise<string> {
  return (await place().expect(201)).body.id;
}
function read(id: string, token = customer()) {
  return request(app)
    .get("/api/orders/" + id)
    .auth(token, { type: "bearer" });
}
function change(id: string, status: string, token = restaurant()) {
  return request(app)
    .post("/api/orders/" + id + "/status")
    .auth(token, { type: "bearer" })
    .send({ status });
}
function event(order_id: string, id: string = randomUUID(), amount = 500) {
  return JSON.stringify(
    { id, type: "payment.succeeded", data: { order_id, amount } },
    null,
    2,
  );
}
function signature(raw: string, offset = 0) {
  const t = Math.floor(Date.now() / 1000) + offset;
  return (
    "t=" +
    t +
    ",v1=" +
    createHmac("sha256", config.PAYMENT_WEBHOOK_SECRET)
      .update(t + "." + raw)
      .digest("hex")
  );
}
function webhook(raw: string, header = signature(raw)) {
  return request(app)
    .post("/api/payments/webhook")
    .type("json")
    .set("X-Signature", header)
    .send(raw);
}
const events = (id: string, topic: string) =>
  db.outboxEvent.findMany({
    where: { topic, payload: { path: ["order_id"], equals: id } },
  });

it("requires a key, a customer and bounded integer prices", async () => {
  const { body } = await request(app).get("/openapi.json").expect(200);
  for (const path of [
    "/api/orders",
    "/api/orders/{id}",
    "/api/orders/{id}/status",
    "/api/payments/webhook",
  ]) {
    expect(body.paths[path]).toBeDefined();
  }
  await request(app)
    .post("/api/orders")
    .auth(customer(), { type: "bearer" })
    .send(input())
    .expect(400);
  await place(randomUUID(), input(), restaurant()).expect(403);
  for (const unit_price of [0, 1.5, 2147483647])
    await place(randomUUID(), {
      ...input(),
      items: [{ ...input().items[0], unit_price }],
    }).expect(400);
});
it("serializes concurrent creates, scopes keys and replays the original snapshot on another client", async () => {
  const key = randomUUID();
  const before = await db.order.count({
    where: { customerId: actors.customers[0].id },
  });
  const replies = await Promise.all(
    Array.from({ length: 12 }, () => place(key).expect(201)),
  );
  const original = replies[0].body;
  for (const reply of replies) expect(reply.body).toEqual(original);
  expect(original).toMatchObject({ status: "PLACED", total: 500, paid: false });
  expect(
    await db.order.count({ where: { customerId: actors.customers[0].id } }),
  ).toBe(before + 1);
  await webhook(event(original.id)).expect(200);
  await change(original.id, "ACCEPTED").expect(200);
  const other = new PrismaClient();
  try {
    await place(
      key,
      {
        items: [{ quantity: 2, unit_price: 250, name: " Rice " }],
        restaurant_id: input().restaurant_id.toUpperCase(),
      },
      customer(),
      createApp(config, other, redis),
    ).expect(201, original);
  } finally {
    await other.$disconnect();
  }
  await place(key, {
    ...input(),
    items: [{ ...input().items[0], quantity: 1 }],
  }).expect(409);
  expect(
    (await place(key, input(), actors.customers[1].token).expect(201)).body.id,
  ).not.toBe(original.id);
});
it("rolls back the reserved key if order creation fails", async () => {
  const key = randomUUID();
  await place(key, { ...input(), restaurant_id: randomUUID() }).expect(404);
  expect(await db.idempotencyRecord.count({ where: { key } })).toBe(0);
  await place(key).expect(201);
});
it("checks ownership, payment, assignment, ordered transitions, history and dispatch uniqueness", async () => {
  const id = await fresh();
  await read(id, admin).expect(200);
  await read(id, restaurant()).expect(200);
  await read(id, actors.customers[1].token).expect(403);
  await change(id, "ACCEPTED", actors.restaurants[1].token).expect(403);
  await change(id, "ACCEPTED", admin).expect(403);
  await change(id, "ACCEPTED", customer()).expect(403);
  await change(id, "READY").expect(409);
  expect((await change(id, "ACCEPTED").expect(409)).body.error.code).toBe(
    "PAYMENT_REQUIRED",
  );
  await webhook(event(id)).expect(200);
  await change(id, "ACCEPTED").expect(200);
  await change(id, "CANCELLED", customer()).expect(409);
  const race = await Promise.all([change(id, "READY"), change(id, "READY")]);
  expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(await events(id, "dispatch.requested")).toHaveLength(1);
  await change(id, "CANCELLED", restaurant()).expect(409);
  const rider = actors.riders[0];
  await change(id, "PICKED_UP", rider.token).expect(403);
  const assignment = await db.assignment.create({
    data: { orderId: id, riderId: rider.id, slot: 1, capacity: 2 },
  });
  await read(id, rider.token).expect(200);
  await change(id, "PICKED_UP", actors.riders[1].token).expect(403);
  await change(id, "DELIVERED", rider.token).expect(409);
  await change(id, "PICKED_UP", rider.token).expect(200);
  await change(id, "DELIVERED", rider.token).expect(200);
  expect(
    (await db.assignment.findUniqueOrThrow({ where: { id: assignment.id } }))
      .endedAt,
  ).toBeTruthy();
  await change(id, "READY").expect(409);
  await read(id, rider.token).expect(403);
  const history = await db.orderStatusHistory.findMany({
    where: { orderId: id },
  });
  expect(history.map((h) => h.status).sort()).toEqual([
    "ACCEPTED",
    "DELIVERED",
    "PICKED_UP",
    "PLACED",
    "READY",
  ]);
  expect(await events(id, "order.status_changed")).toHaveLength(5);
});
it("makes cancellation terminal and rejects late payments", async () => {
  const id = await fresh();
  await change(id, "CANCELLED", actors.customers[1].token).expect(403);
  await change(id, "CANCELLED", customer()).expect(200);
  await change(id, "ACCEPTED").expect(409);
  await webhook(event(id)).expect(409);
  for (const token of [admin, restaurant()]) {
    const paid = await fresh();
    await webhook(event(paid)).expect(200);
    await change(paid, "ACCEPTED").expect(200);
    await change(paid, "CANCELLED", token).expect(200);
    await change(paid, "READY").expect(409);
  }
});
it("verifies raw bytes, signature grammar, clock bounds, type and amount before committing", async () => {
  const id = await fresh(),
    eid = randomUUID(),
    raw = event(id, eid);
  for (const header of [
    "bad",
    signature(raw) + "0",
    signature(raw + " "),
    signature(raw, -310),
    signature(raw, 60),
    signature(raw).replace(/v1=.*/, "v1=" + "0".repeat(64)),
  ]) {
    await webhook(raw, header).expect(401);
  }
  await webhook(raw.replace("succeeded", "failed")).expect(400);
  await webhook(event(id, eid, 501)).expect(409);
  expect(await db.paymentEvent.findUnique({ where: { id: eid } })).toBeNull();
  expect((await read(id)).body.paid).toBe(false);
  await webhook(raw).expect(200);
});
it("commits one payment on concurrent deliveries and detects conflicting event IDs", async () => {
  const id = await fresh(),
    eid = randomUUID(),
    raw = event(id, eid);
  const race = await Promise.all(
    Array.from({ length: 10 }, () => webhook(raw)),
  );
  expect(race.filter((r) => r.status === 200)).toHaveLength(1);
  expect(
    race.filter(
      (r) => r.status === 409 && r.body.error.code === "EVENT_REPLAY",
    ),
  ).toHaveLength(9);
  expect((await webhook(event(id, eid, 501)).expect(409)).body.error.code).toBe(
    "EVENT_CONFLICT",
  );
  const other = await fresh();
  await webhook(event(other, eid)).expect(409);
  expect((await read(other)).body.paid).toBe(false);
  await webhook(event(id)).expect(409);
  expect(
    await db.paymentEvent.count({ where: { payment: { orderId: id } } }),
  ).toBe(1);
});
it("rolls back READY, history and both outbox writes on a late failure", async () => {
  const id = await fresh();
  await webhook(event(id)).expect(200);
  await change(id, "ACCEPTED").expect(200);
  const owner = await db.user.findUniqueOrThrow({
    where: { id: actors.restaurants[0].id },
  });
  await expect(
    db.$transaction(async (tx) => {
      await transitionInTransaction(tx, owner, id, "READY");
      expect(
        await tx.outboxEvent.count({
          where: {
            topic: "dispatch.requested",
            payload: { path: ["order_id"], equals: id },
          },
        }),
      ).toBe(1);
      throw new Error("abort before commit");
    }),
  ).rejects.toThrow("abort before commit");
  expect((await read(id)).body.status).toBe("ACCEPTED");
  expect(await db.orderStatusHistory.count({ where: { orderId: id } })).toBe(2);
  expect(await events(id, "dispatch.requested")).toHaveLength(0);
  expect(await events(id, "order.status_changed")).toHaveLength(2);
  await change(id, "READY").expect(200);
});
it("serializes competing event claims across different orders", async () => {
  const a = await fresh(),
    b = await fresh(),
    eid = randomUUID();
  const results = await Promise.all([
    webhook(event(a, eid)),
    webhook(event(b, eid)),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(results.find((r) => r.status === 409)?.body.error.code).toBe(
    "EVENT_CONFLICT",
  );
  expect(
    await db.payment.count({
      where: { orderId: { in: [a, b] }, succeededAt: { not: null } },
    }),
  ).toBe(1);
});
