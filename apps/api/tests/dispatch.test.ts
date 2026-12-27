import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { environment } from "../src/config.js";
import { provision } from "../src/actors.js";
import { sign } from "../src/auth.js";
import { RiderLocations } from "../src/locations.js";
import { dispatchOrder, expireOffer } from "../src/dispatch.js";
import {
  createDispatchQueue,
  createDispatchWorker,
  relayDispatch,
  reconcileDispatch,
} from "../src/dispatch-queue.js";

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
const center = { lat: 43, lng: -79 };
let actors: Awaited<ReturnType<typeof provision>>;
let admin: { id: string; token: string };
const orders: string[] = [];

beforeAll(async () => {
  await redis.connect();
});
afterAll(async () => {
  redis.disconnect();
  await db.$disconnect();
});
beforeEach(async () => {
  actors = await provision(
    db,
    {
      riders: 2,
      restaurants: 1,
      customers: 1,
      near: center,
      rider_capacity: 1,
    },
    config.JWT_SECRET,
  );
  const user = await db.user.create({ data: { role: "ADMIN" } });
  admin = { id: user.id, token: sign(user.id, user.role, config.JWT_SECRET) };
  await locations.update(actors.riders[0].id, center);
  await locations.update(actors.riders[1].id, {
    ...center,
    lng: center.lng + 0.01,
  });
});
afterEach(async () => {
  const riders = actors.riders.map((r) => r.id);
  try {
    const [violations] = await db.$queryRaw<
      { badOrders: number; badLoads: number }[]
    >`
   SELECT (SELECT count(*)::int FROM (SELECT "orderId" FROM "Assignment"
    WHERE "endedAt" IS NULL GROUP BY "orderId" HAVING count(*)>1) a) AS "badOrders",
    (SELECT count(*)::int FROM "Rider" r WHERE "activeLoad"<0 OR "activeLoad">capacity
    OR "activeLoad"<>(SELECT count(*) FROM "Assignment"
     WHERE "riderId"=r.id AND "endedAt" IS NULL)) AS "badLoads"`;
    expect(violations).toEqual({ badOrders: 0, badLoads: 0 });
  } finally {
    const filter = { in: [...orders] };
    const offers = await db.dispatchOffer.findMany({
      where: { orderId: filter },
    });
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
      db.assignment.deleteMany({ where: { orderId: filter } }),
      db.dispatchOffer.deleteMany({ where: { orderId: filter } }),
      db.orderStatusHistory.deleteMany({ where: { orderId: filter } }),
      db.payment.deleteMany({ where: { orderId: filter } }),
      db.order.deleteMany({ where: { id: filter } }),
      db.user.deleteMany({
        where: {
          id: {
            in: [
              ...riders,
              actors.customers[0].id,
              actors.restaurants[0].id,
              admin.id,
            ],
          },
        },
      }),
    ]);
    orders.length = 0;
    await redis.zrem("tomato:riders:geo", ...riders);
    await redis.zrem("tomato:riders:last-seen", ...riders);
    await redis.del(...riders.map((id) => "tomato:riders:latest:" + id));
  }
});

async function order(status: "READY" | "ACCEPTED" = "READY") {
  const { id } = await db.order.create({
    data: {
      status,
      total: 500,
      customerId: actors.customers[0].id,
      restaurantId: actors.restaurants[0].id,
      payment: { create: { succeededAt: new Date() } },
    },
  });
  orders.push(id);
  return id;
}

async function offer(orderId: string, rider = 0, offset = 30_000) {
  return db.dispatchOffer.create({
    data: {
      orderId,
      riderId: actors.riders[rider].id,
      expiresAt: new Date(Date.now() + offset),
    },
  });
}
function accept(id: string, rider = 0) {
  const { id: riderId, token } = actors.riders[rider];
  return request(app)
    .post(`/api/riders/${riderId}/offers/${id}/accept`)
    .auth(token, { type: "bearer" });
}
function change(id: string, status: string, token: string) {
  return request(app)
    .post("/api/orders/" + id + "/status")
    .auth(token, { type: "bearer" })
    .send({ status });
}
const load = (rider = 0) =>
  db.rider
    .findUniqueOrThrow({ where: { id: actors.riders[rider].id } })
    .then((r) => r.activeLoad);
const active = (orderId: string) =>
  db.assignment.count({ where: { orderId, endedAt: null } });

it("multiple real BullMQ workers and duplicate jobs produce one offer and a durable delayed expiry", async () => {
  const queue = createDispatchQueue(config.REDIS_URL);
  const workers = [
    createDispatchWorker(db, locations, config.REDIS_URL),
    createDispatchWorker(db, locations, config.REDIS_URL),
  ];
  try {
    await Promise.all([
      queue.waitUntilReady(),
      ...workers.map((w) => w.waitUntilReady()),
    ]);
    const id = await order("ACCEPTED");
    await change(id, "READY", actors.restaurants[0].token).expect(200);
    expect(await db.dispatchOffer.count({ where: { orderId: id } })).toBe(0);
    await relayDispatch(db, queue);
    const duplicates = await Promise.all(
      Array.from({ length: 8 }, () =>
        queue.add("dispatch.requested", { id }, { jobId: randomUUID() }),
      ),
    );
    await vi.waitFor(
      async () => {
        expect(
          await Promise.all(duplicates.map((job) => job.getState())),
        ).toEqual(Array(8).fill("completed"));
      },
      { timeout: 5000 },
    );
    const offers = await db.dispatchOffer.findMany({ where: { orderId: id } });
    expect(offers).toHaveLength(1);
    expect(offers[0].riderId).toBe(actors.riders[0].id);
    await relayDispatch(db, queue);
    expect(
      (await queue.getDelayed()).some((j) => j.data.id === offers[0].id),
    ).toBe(true);
    const rider = actors.riders[0];
    await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .auth(rider.token, { type: "bearer" })
      .expect(200, { offers: [{ offer_id: offers[0].id, order_id: id }] });
    await request(app)
      .get(`/api/riders/${rider.id}/offers`)
      .auth(actors.riders[1].token, { type: "bearer" })
      .expect(403);
  } finally {
    await Promise.all(workers.map((w) => w.close()));
    await queue.close();
  }
}, 15000);

it("replays successful acceptance without increasing load and keeps the order READY", async () => {
  const id = await order(),
    pending = await offer(id);
  await accept(pending.id, 1).expect(404);
  const replies = await Promise.all(
    Array.from({ length: 12 }, () => accept(pending.id).expect(200)),
  );
  expect(new Set(replies.map((r) => r.body.assignment_id)).size).toBe(1);
  expect(await active(id)).toBe(1);
  expect(await load()).toBe(1);
  expect((await db.order.findUniqueOrThrow({ where: { id } })).status).toBe(
    "READY",
  );
});

it("two riders racing old and current offers can only assign the order once", async () => {
  const id = await order(),
    old = await offer(id, 0, -1000);
  await expireOffer(db, old.id);
  const current = await offer(id, 1);
  const results = await Promise.all([accept(old.id), accept(current.id, 1)]);
  expect(results.map((r) => r.status)).toEqual([409, 200]);
  expect(await active(id)).toBe(1);
});

it("serializes distinct order accepts even with deliberately oversubscribed reservations", async () => {
  const offers = await Promise.all(
    Array.from({ length: 5 }, async () => offer(await order())),
  );
  const replies = await Promise.all(offers.map((o) => accept(o.id)));
  expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
  expect(
    replies.filter((r) => r.body.error?.code === "RIDER_AT_CAPACITY"),
  ).toHaveLength(4);
  expect(await load()).toBe(1);
});

it("rejects late acceptance while still pending and expires idempotently under a race", async () => {
  const pending = await offer(await order(), 0, -100);
  const response = await accept(pending.id).expect(409);
  expect(response.body.error.code).toBe("OFFER_EXPIRED");
  expect(
    (await db.dispatchOffer.findUniqueOrThrow({ where: { id: pending.id } }))
      .status,
  ).toBe("PENDING");
  const [late, ...expired] = await Promise.all([
    accept(pending.id),
    expireOffer(db, pending.id),
    expireOffer(db, pending.id),
  ]);
  expect(late.status).toBe(409);
  expect(expired.filter(Boolean)).toHaveLength(1);
  expect(await load()).toBe(0);
});

it("treats expiry racing fixture cleanup as a no-op and respects the job scope", async () => {
  const id = await order(),
    pending = await offer(id, 0, -100);
  expect(await expireOffer(db, pending.id, randomUUID())).toBe(false);
  expect(
    (await db.dispatchOffer.findUniqueOrThrow({ where: { id: pending.id } }))
      .status,
  ).toBe("PENDING");
  let expiry: Promise<boolean> | undefined;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id=${id}::uuid FOR UPDATE`;
    expiry = expireOffer(db, pending.id);
    await tx.$queryRaw`SELECT 1 AS waited FROM pg_sleep(0.2)`;
    await tx.dispatchOffer.delete({ where: { id: pending.id } });
    await tx.payment.deleteMany({ where: { orderId: id } });
    await tx.order.delete({ where: { id } });
  });
  expect(await expiry).toBe(false);
  expect(await expireOffer(db, pending.id)).toBe(false);
});

it("uses the clock after lock waits and preserves an earlier successful acceptance", async () => {
  const pending = await offer(await order(), 0, 1200);
  let accepting: Promise<unknown> | undefined;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Rider" WHERE id=${pending.riderId}::uuid FOR UPDATE`;
    accepting = accept(pending.id)
      .expect(409)
      .then((r) => expect(r.body.error.code).toBe("OFFER_EXPIRED"));
    await tx.$queryRaw`SELECT 1 AS waited FROM pg_sleep(1.4)`;
  });
  await accepting;
  const next = await offer(await order());
  await accept(next.id).expect(200);
  await db.dispatchOffer.update({
    where: { id: next.id },
    data: { expiresAt: new Date(0) },
  });
  expect(await expireOffer(db, next.id)).toBe(false);
  expect(await active(next.orderId)).toBe(1);
});

it("serializes cancellation with acceptance and releases any acquired capacity once", async () => {
  const pending = await offer(await order());
  const [accepted, cancelled] = await Promise.all([
    accept(pending.id),
    change(pending.orderId, "CANCELLED", admin.token),
  ]);
  expect([200, 409]).toContain(accepted.status);
  expect(cancelled.status).toBe(200);
  await change(pending.orderId, "CANCELLED", admin.token).expect(409);
  expect(await active(pending.orderId)).toBe(0);
  expect(await load()).toBe(0);
});

it("records assignment start after acquiring a contended rider lock", async () => {
  const pending = await offer(await order());
  let accepting: Promise<Awaited<ReturnType<typeof accept>>> | undefined;
  const lockHeldAt = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Rider" WHERE id=${pending.riderId}::uuid FOR UPDATE`;
    accepting = Promise.resolve(accept(pending.id));
    await vi.waitFor(
      async () => {
        const [waiting] = await db.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query LIKE '%SELECT capacity,%FOR UPDATE%'`;
        expect(waiting.count).toBeGreaterThan(0);
      },
      { timeout: 2500 },
    );
    const [clock] = await tx.$queryRaw<
      { at: Date }[]
    >`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS at`;
    return clock.at;
  });
  expect((await accepting)?.status).toBe(200);
  const assignment = await db.assignment.findFirstOrThrow({
    where: { orderId: pending.orderId },
  });
  expect(assignment.startedAt.getTime()).toBeGreaterThanOrEqual(
    lockHeldAt.getTime(),
  );
});

it("excludes offline, fully assigned and fully reserved riders", async () => {
  const already = await offer(await order());
  await accept(already.id).expect(200);
  const next = await order();
  await dispatchOrder(db, locations, next);
  expect(
    (await db.dispatchOffer.findFirstOrThrow({ where: { orderId: next } }))
      .riderId,
  ).toBe(actors.riders[1].id);
  const waiting = await order();
  await dispatchOrder(db, locations, waiting);
  expect(await db.dispatchOffer.count({ where: { orderId: waiting } })).toBe(0);
  expect(
    (await db.order.findUniqueOrThrow({ where: { id: waiting } }))
      .dispatchCycle,
  ).toBe(1);
  await redis.del("tomato:riders:latest:" + actors.riders[1].id);
  const another = await order();
  await dispatchOrder(db, locations, another);
  expect(await db.dispatchOffer.count({ where: { orderId: another } })).toBe(0);
});

it("reconciles a lost initial job and expiry after a crash following committed offer creation", async () => {
  const queue = createDispatchQueue(config.REDIS_URL);
  let worker: ReturnType<typeof createDispatchWorker> | undefined;
  try {
    await queue.waitUntilReady();
    const id = await order("ACCEPTED");
    await change(id, "READY", actors.restaurants[0].token).expect(200);
    await relayDispatch(db, queue);
    for (const job of await queue.getWaiting())
      if (job.data.id === id) await job.remove();
    await reconcileDispatch(db, queue);
    worker = createDispatchWorker(db, locations, config.REDIS_URL);
    const where = { orderId: id };
    await vi.waitFor(
      async () => expect(await db.dispatchOffer.count({ where })).toBe(1),
      { timeout: 5000 },
    );
    await worker.close();
    worker = undefined;
    const first = await db.dispatchOffer.findFirstOrThrow({ where });
    await relayDispatch(db, queue);
    for (const job of await queue.getDelayed())
      if (job.data.id === first.id) await job.remove();
    await db.dispatchOffer.update({
      where: { id: first.id },
      data: { expiresAt: new Date(0) },
    });
    worker = createDispatchWorker(db, locations, config.REDIS_URL);
    await reconcileDispatch(db, queue);
    await vi.waitFor(
      async () =>
        expect(
          (
            await db.dispatchOffer.findUniqueOrThrow({
              where: { id: first.id },
            })
          ).status,
        ).toBe("EXPIRED"),
      { timeout: 5000 },
    );
    await relayDispatch(db, queue);
    await vi.waitFor(
      async () =>
        expect(
          await db.dispatchOffer.count({
            where: {
              ...where,
              riderId: actors.riders[1].id,
              status: "PENDING",
            },
          }),
        ).toBe(1),
      { timeout: 5000 },
    );
  } finally {
    await worker?.close();
    await queue.close();
  }
}, 20000);

it("declines an actionable offer and moves to the next rider", async () => {
  const id = await order();
  await dispatchOrder(db, locations, id);
  const pending = await db.dispatchOffer.findFirstOrThrow({
    where: { orderId: id },
  });
  const rider = actors.riders[0];
  const route = `/api/riders/${rider.id}/offers/${pending.id}/decline`;
  await request(app)
    .post(route)
    .auth(rider.token, { type: "bearer" })
    .expect(200, { declined: true });
  await request(app)
    .post(route)
    .auth(rider.token, { type: "bearer" })
    .expect(200, { declined: true });
  await dispatchOrder(db, locations, id);
  expect(
    (
      await db.dispatchOffer.findFirstOrThrow({
        where: { orderId: id, status: "PENDING" },
      })
    ).riderId,
  ).toBe(actors.riders[1].id);
});

it("concurrent delivery releases one slot and only once", async () => {
  const pending = await offer(await order());
  await accept(pending.id).expect(200);
  const token = actors.riders[0].token;
  await change(pending.orderId, "PICKED_UP", token).expect(200);
  const outcomes = await Promise.all(
    Array.from({ length: 8 }, () =>
      change(pending.orderId, "DELIVERED", token),
    ),
  );
  expect(outcomes.filter((r) => r.status === 200)).toHaveLength(1);
  expect(await active(pending.orderId)).toBe(0);
  expect(await load()).toBe(0);
  expect(
    await db.orderStatusHistory.count({
      where: { orderId: pending.orderId, status: "DELIVERED" },
    }),
  ).toBe(1);
});

it("leaves the outbox unpublished after a failed queue write and replays it", async () => {
  const id = await order("ACCEPTED");
  await change(id, "READY", actors.restaurants[0].token).expect(200);
  const event = await db.outboxEvent.findFirstOrThrow({
    where: {
      topic: "dispatch.requested",
      payload: { path: ["order_id"], equals: id },
    },
  });
  const unavailable = createDispatchQueue(config.REDIS_URL);
  await unavailable.waitUntilReady();
  await unavailable.close();
  await expect(relayDispatch(db, unavailable)).rejects.toThrow();
  expect(
    (await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }))
      .publishedAt,
  ).toBeNull();
  const queue = createDispatchQueue(config.REDIS_URL);
  try {
    await queue.waitUntilReady();
    await relayDispatch(db, queue);
    expect(
      (await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }))
        .publishedAt,
    ).toBeTruthy();
    expect((await queue.getJob("event-" + event.id))?.data).toEqual({ id });
  } finally {
    await queue.close();
  }
});

it("rejects a rider who goes offline between selection and acceptance", async () => {
  const pending = await offer(await order());
  await redis.del("tomato:riders:latest:" + pending.riderId);
  const response = await accept(pending.id).expect(409);
  expect(response.body.error.code).toBe("RIDER_OFFLINE");
  expect(await active(pending.orderId)).toBe(0);
  expect(await load()).toBe(0);
});
