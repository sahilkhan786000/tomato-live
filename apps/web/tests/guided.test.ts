import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../../api/src/app.js";
import { environment } from "../../api/src/config.js";
import { RiderLocations } from "../../api/src/locations.js";
import { TrackingHub } from "../../api/src/tracking.js";
import { relayTracking } from "../../api/src/tracking-events.js";
import { demoDelay, runGuided, scenes, type DemoEvidence } from "../src/guided";
import {
  createDispatchQueue,
  createDispatchWorker,
  relayDispatch,
} from "../../api/src/dispatch-queue.js";

const config = environment.parse({
  ...process.env,
  SUPPORT_PROVIDER: "auto",
  GROQ_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  SUPPORT_LLM_URL: undefined,
  SUPPORT_LLM_MODEL: undefined,
  SUPPORT_LLM_KEY: undefined,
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

it("runs the browser orchestration over HTTP with real SSE and no speech or playback UI", async () => {
  const queue = createDispatchQueue(config.REDIS_URL);
  const worker = createDispatchWorker(db, locations, config.REDIS_URL);
  const tracking = new TrackingHub(db, redis, locations, config);
  const server = createApp(config, db, redis, locations, tracking).listen(
    0,
    "127.0.0.1",
  );
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Test HTTP listener did not start");
  const origin = "http://127.0.0.1:" + address.port;
  const fetchHttp = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    fetchHttp(
      typeof url === "string" && url.startsWith("/api/") ? origin + url : url,
      init,
    ),
  );
  let pending: Promise<unknown> | undefined;
  let relayError: unknown;
  const timer = setInterval(() => {
    if (pending) return;
    pending = Promise.all([relayDispatch(db, queue), relayTracking(db, redis)])
      .catch((error) => {
        relayError = error;
      })
      .finally(() => {
        pending = undefined;
      });
  }, 50);
  const stages: number[] = [];
  const script: string[] = [];
  const notes: string[] = [];
  const clicks: string[] = [];
  const results: string[] = [];
  let evidence: DemoEvidence = {};
  let firstActor: string | undefined;
  try {
    await Promise.all([queue.waitUntilReady(), worker.waitUntilReady()]);
    const signal = AbortSignal.timeout(25_000);
    await runGuided({
      signal,
      gate: async () => signal.throwIfAborted(),
      point: async (target, click) => {
        (click ? clicks : results).push(target);
      },
      narrate: async (lines) => {
        script.push(...lines);
      },
      show: async (index) => {
        stages.push(index);
      },
      pauseFor: (ms) => demoDelay(Math.min(ms, 120), signal),
      setWorkspace: (demo) => {
        if (firstActor) return;
        firstActor = demo.customers[0].id;
        actors.push(
          ...[...demo.customers, ...demo.restaurants, ...demo.riders].map(
            (actor) => actor.id,
          ),
        );
        riders.push(...demo.riders.map((actor) => actor.id));
        expect(demo.riders).toHaveLength(3);
      },
      refresh: async () => {},
      evidence: (next) => {
        if (next.orderId) orders.push(next.orderId);
        if (next.note) notes.push(next.note);
        evidence = { ...evidence, ...next };
      },
    });
    expect(relayError).toBeUndefined();
    expect(clicks).toEqual([
      "checkout",
      "checkout",
      "payment",
      "acceptOrder",
      "ready",
      "acceptOffer",
      "pickup",
      "support",
      "deliver",
    ]);
    expect(results).toEqual([
      "total",
      "order",
      "paid",
      "kitchenStatus",
      "kitchenStatus",
      "fleet-map",
      "load",
      "assignmentStatus",
      "eta",
      "question",
      "reply",
      "load",
      "delivered",
    ]);
    expect(notes.join(" ")).not.toContain("READY to assignment");
    expect(script).toEqual(
      scenes.flatMap((scene) => [...scene.before, ...scene.after]),
    );
    expect(stages).toEqual(scenes.map((_, index) => index));
    expect(evidence).toMatchObject({
      complete: true,
      asking: false,
      support: { answer: expect.any(String) },
    });
    expect(
      notes.filter((note) => note.startsWith("Live position received.")),
    ).toHaveLength(3);
    expect(
      await db.order.findUnique({
        where: { id: evidence.orderId },
        select: { status: true },
      }),
    ).toEqual({ status: "DELIVERED" });
  } finally {
    vi.unstubAllGlobals();
    tracking.close();
    clearInterval(timer);
    await pending;
    await worker.close();
    await queue.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 30_000);

it("surfaces provisioning errors before creating an order", async () => {
  const failure = vi.fn(
    async () =>
      new Response(JSON.stringify({ error: { code: "FORBIDDEN" } }), {
        status: 403,
      }),
  );
  vi.stubGlobal("fetch", failure);
  try {
    const signal = AbortSignal.timeout(3000);
    await expect(
      runGuided({
        signal,
        gate: async () => {},
        pauseFor: async () => {},
        show: async () => {},
        narrate: vi.fn(),
        refresh: async () => {},
        setWorkspace: vi.fn(),
        evidence: vi.fn(),
      }),
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    expect(failure).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
