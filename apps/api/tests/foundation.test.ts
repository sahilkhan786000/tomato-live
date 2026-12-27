import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient, Role } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, beforeAll, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { sign, authorize } from "../src/auth.js";
import { environment } from "../src/config.js";
const key = randomUUID();
const config = environment.parse({
  ...process.env,
  JWT_SECRET: key,
  PAYMENT_WEBHOOK_SECRET: randomUUID(),
  ENABLE_EVAL_HOOKS: "true",
});
const db = new PrismaClient();
const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  retryStrategy: () => null,
});
const app = createApp(config, db, redis);
const path = "/api/eval/actors";
const input = {
  riders: 100,
  customers: 200,
  restaurants: 10,
  rider_capacity: 2,
  near: { lat: 28.6139, lng: 77.209 },
};
const ids: string[] = [];
beforeAll(async () => {
  await redis.connect();
});
afterAll(async () => {
  redis.disconnect();
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.$disconnect();
});
it("checks dependencies and serves actual docs", async () => {
  await request(app).get("/health").expect(200, { status: "ok" });
  await request(app).get("/ready").expect(200, { status: "ready" });
  await request(app)
    .get("/docs/")
    .expect(200, /Swagger UI/);
  expect(
    (await request(app).get("/openapi.json")).body.paths[path],
  ).toBeDefined();
});
it("pins HTTPS account requests behind Render TLS and preserves API errors", async () => {
  const origin = "https://tomato-test.onrender.com";
  const hosted = createApp(
    { ...config, RENDER_EXTERNAL_URL: origin, SERVE_WEB: true },
    db,
    redis,
  );
  await request(hosted)
    .post("/api/auth/logout")
    .set("Origin", origin)
    .expect(204);
  await request(hosted)
    .post("/api/auth/logout")
    .set("Origin", "https://bad.example")
    .set("X-Forwarded-Proto", "https")
    .set("Host", "bad.example")
    .expect(403);
  for (const missing of [
    "/api/unknown",
    "/assets/missing.js",
    "/missing.css",
  ]) {
    await request(hosted)
      .get(missing)
      .set("Accept", "text/html")
      .expect("Content-Type", /json/)
      .expect(404);
  }
});
it("defaults to disabled and rejects invalid configuration", async () => {
  const disabled = environment.parse({
    ...process.env,
    JWT_SECRET: key,
    PAYMENT_WEBHOOK_SECRET: config.PAYMENT_WEBHOOK_SECRET,
    ENABLE_EVAL_HOOKS: undefined,
  });
  await request(createApp(disabled, db, redis))
    .post(path)
    .send(input)
    .expect(404);
  expect(
    environment.safeParse({
      ...config,
      JWT_SECRET: "short",
      ENABLE_EVAL_HOOKS: "yes",
    }).success,
  ).toBe(false);
});
it("returns correlated errors for invalid JSON and invalid fields", async () => {
  for (const body of [
    "{",
    { ...input, riders: -1 },
    { ...input, rider_capacity: 0 },
    { ...input, near: { lat: 91, lng: 1 } },
  ]) {
    const res = await request(app)
      .post(path)
      .type("json")
      .send(body)
      .expect(400);
    expect(res.body).toEqual({
      error: { code: "INVALID_INPUT", requestId: res.headers["x-request-id"] },
    });
  }
});
it("provisions the evaluator batch and authenticates each role", async () => {
  const { body } = await request(app).post(path).send(input).expect(200);
  for (const group of ["riders", "customers", "restaurants"] as const) {
    ids.push(...body[group].map((u: { id: string }) => u.id));
    expect(body[group]).toHaveLength(input[group]);
    const { id, token } = body[group][0];
    const role = group.slice(0, -1).toUpperCase();
    await request(app)
      .get("/api/me")
      .auth(token, { type: "bearer" })
      .expect(200, { id, role });
  }
  expect(new Set(ids).size).toBe(310);
  expect(body.riders[0].capacity).toBe(2);
  expect(
    await db.rider.count({
      where: { id: { in: ids }, capacity: 2 },
    }),
  ).toBe(100);
  const seeded = [
    ...(await db.rider.findMany({ where: { id: { in: ids } } })),
    ...(await db.restaurant.findMany({ where: { id: { in: ids } } })),
  ];
  for (const actor of seeded) {
    expect(Math.abs(actor.lat - input.near.lat)).toBeLessThan(0.001);
    expect(Math.abs(actor.lng - input.near.lng)).toBeLessThan(0.001);
  }
  expect(
    new Set(seeded.map(({ lat, lng }) => `${lat},${lng}`)).size,
  ).toBeGreaterThan(1);
  const admin = await db.user.create({ data: { role: Role.ADMIN } });
  ids.push(admin.id);
  await request(app)
    .get("/api/me")
    .auth(sign(admin.id, Role.ADMIN, key), { type: "bearer" })
    .expect(200, { id: admin.id, role: "ADMIN" });
  for (const token of [
    "invalid",
    sign(admin.id, Role.RIDER, key),
    sign(admin.id, Role.ADMIN, randomUUID()),
    sign(randomUUID(), Role.ADMIN, key),
  ]) {
    await request(app)
      .get("/api/me")
      .auth(token, { type: "bearer" })
      .expect(401);
  }
  await request(app).get("/api/me").expect(401);
});
it("checks role and ownership independently", () => {
  const user = { id: "a", role: Role.RIDER };
  authorize(user, [Role.RIDER], "a");
  expect(() => authorize(user, [Role.ADMIN])).toThrow("FORBIDDEN");
  expect(() => authorize(user, [Role.RIDER], "b")).toThrow("FORBIDDEN");
});
it.each(["order", "slot", "overflow", "capacity"])(
  "rejects conflicting assignment by %s",
  async (conflict) => {
    const customerId = randomUUID(),
      restaurantId = randomUUID(),
      riderId = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await tx.user.create({
          data: {
            id: customerId,
            role: "CUSTOMER",
            customer: { create: input.near },
          },
        });
        await tx.user.create({
          data: {
            id: restaurantId,
            role: "RESTAURANT",
            restaurant: { create: input.near },
          },
        });
        await tx.user.create({
          data: {
            id: riderId,
            role: "RIDER",
            rider: { create: { ...input.near, capacity: 2 } },
          },
        });
        const order = () =>
          tx.order.create({ data: { customerId, restaurantId, total: 500 } });
        const first = await order(),
          second = await order();
        await tx.assignment.create({
          data: { orderId: first.id, riderId, slot: 1, capacity: 2 },
        });
        await tx.assignment.create({
          data: {
            orderId: conflict === "order" ? first.id : second.id,
            riderId,
            slot: conflict === "slot" ? 1 : conflict === "overflow" ? 3 : 2,
            capacity: conflict === "capacity" ? 3 : 2,
          },
        });
      }),
    ).rejects.toMatchObject(
      conflict === "overflow"
        ? { message: expect.stringContaining("Assignment_check") }
        : { code: conflict === "capacity" ? "P2003" : "P2002" },
    );
  },
);
