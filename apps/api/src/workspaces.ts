import { randomUUID } from "node:crypto";
import { activityQuery, orderActivity } from "./operations-activity.js";
import { isOwner } from "./admin-access.js";
import express from "express";
import { OrderStatus, Prisma, type PrismaClient } from "@prisma/client";
import { membership } from "./simulation/lab.js";
import type { Redis } from "ioredis";
import { z } from "zod";
import {
  accountScope,
  authorize,
  issueWorkspaceKey,
  verifyWorkspaceKey,
  sign,
  Failure,
  type AuthenticatedUser,
} from "./auth.js";
import type { RequestHandler } from "express";
import type { RateLimiter } from "./rate-limit.js";
import type { Config } from "./config.js";
import { provision } from "./actors.js";
import { authorizedFacts, classifyDelay } from "./delay.js";
import { observedLocation } from "./delay.js";
import { listOffers } from "./dispatch.js";
import type { RiderLocations } from "./locations.js";
import { simulateOwnedPayment } from "./payments.js";
import { dispatchHealth, dispatchHealthKey } from "./dispatch-queue.js";

const orderDetails = {
  payment: { select: { succeededAt: true } },
  items: { select: { id: true, name: true, quantity: true, unitPrice: true } },
  history: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, createdAt: true, status: true },
  },
  restaurant: { select: { id: true, lat: true, lng: true } },
  customer: { select: { lat: true, lng: true } },
  assignments: {
    where: { endedAt: null },
    select: { id: true, riderId: true, startedAt: true },
  },
} satisfies Prisma.OrderInclude;

const uuid = z.string().uuid().toLowerCase();
function orderId(value: unknown) {
  const parsed = uuid.safeParse(value);
  if (!parsed.success) throw new Failure(400, "INVALID_INPUT");
  return parsed.data;
}

async function workspace(
  db: PrismaClient,
  locations: RiderLocations,
  user: AuthenticatedUser,
  config: Config,
) {
  authorize(user, ["CUSTOMER", "RESTAURANT", "RIDER"]);
  locations = locations.scoped(user.demoScope);
  const where: Prisma.OrderWhereInput =
    user.role === "CUSTOMER"
      ? { customerId: user.id }
      : user.role === "RESTAURANT"
        ? { restaurantId: user.id }
        : { assignments: { some: { riderId: user.id, endedAt: null } } };
  const [orders, restaurants] = await Promise.all([
    db.order.findMany({
      where,
      include: orderDetails,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 50,
    }),
    user.role === "CUSTOMER"
      ? db.restaurant.findMany({
          where: { user: { demoScope: user.demoScope } },
          select: {
            id: true,
            lat: true,
            lng: true,
            user: { select: { displayName: true } },
          },
          orderBy: { id: "asc" },
          take: 100,
        })
      : [],
  ]);
  if (user.role !== "RIDER")
    return {
      orders,
      restaurants: restaurants.map(({ user, ...restaurant }) => ({
        ...restaurant,
        displayName: user.displayName,
      })),
      rider: null,
      offers: [],
      mock_payment:
        user.role === "CUSTOMER" &&
        (user.demoScope === accountScope
          ? config.ENABLE_ACCOUNT_MOCK_PAYMENTS
          : Boolean(config.ENABLE_EVAL_HOOKS && user.demoScope)),
    };
  const rider = await db.rider.findUniqueOrThrow({
    where: { id: user.id },
    select: { capacity: true, activeLoad: true, lat: true, lng: true },
  });
  const presence = await observedLocation(locations, user.id);
  const actionable =
    presence.state === "online"
      ? await listOffers(db, locations, user.id)
      : { offers: [] };
  const rows = await db.dispatchOffer.findMany({
    where: { id: { in: actionable.offers.map((f) => f.offer_id) } },
    select: { id: true, orderId: true, expiresAt: true },
    orderBy: { expiresAt: "asc" },
  });
  const assignment_history = await db.assignment.findMany({
    where: { riderId: user.id, endedAt: { not: null } },
    orderBy: { endedAt: "desc" },
    select: {
      id: true,
      orderId: true,
      endedAt: true,
      order: { select: { status: true } },
    },
    take: 25,
  });
  const paired = orders.length
    ? await db.assignment.findMany({
        where: {
          riderId: user.id,
          endedAt: null,
          batchAnchorId: { not: null },
        },
        select: {
          orderId: true,
          batchAnchor: {
            select: {
              orderId: true,
              endedAt: true,
              order: { select: { status: true } },
            },
          },
        },
      })
    : [];
  return {
    orders,
    restaurants,
    rider: {
      ...rider,
      presence: presence.state,
      fix: presence.state === "online" ? presence.fix : null,
    },
    offers: rows.map((o) => ({
      offer_id: o.id,
      order_id: o.orderId,
      expires_at: o.expiresAt,
    })),
    assignment_history,
    route_batches: paired.flatMap(({ orderId, batchAnchor }) =>
      batchAnchor
        ? [
            {
              order_id: orderId,
              anchor_order_id: batchAnchor.orderId,
              pickup_blocked:
                !batchAnchor.endedAt &&
                batchAnchor.order.status !== "PICKED_UP",
              delivery_blocked: !batchAnchor.endedAt,
            },
          ]
        : [],
    ),
    server_time_ms: Date.now(),
  };
}

async function operations(
  db: PrismaClient,
  locations: RiderLocations,
  redis: Redis,
  scope: string | null,
) {
  locations = locations.scoped(scope);
  const filter = { customer: { user: { demoScope: scope } } };
  const [counts, offerCounts, orders, riders, queue, restaurants] =
    await Promise.all([
      db.order.groupBy({ by: ["status"], where: filter, _count: true }),
      db.dispatchOffer.groupBy({
        by: ["status"],
        where: { order: filter },
        _count: true,
      }),
      db.order.findMany({
        where: filter,
        select: {
          id: true,
          status: true,
          createdAt: true,
          total: true,
          restaurant: {
            select: { id: true, user: { select: { displayName: true } } },
          },
          payment: { select: { succeededAt: true } },
          history: {
            select: { status: true, createdAt: true },
            orderBy: { createdAt: "asc" },
          },
          assignments: {
            orderBy: { startedAt: "asc" },
            select: { startedAt: true, endedAt: true, riderId: true },
            take: 1,
          },
        },
        orderBy: { createdAt: "desc" },
        take: 60,
      }),
      db.rider.findMany({
        where: { user: { demoScope: scope } },
        select: {
          id: true,
          capacity: true,
          activeLoad: true,
          user: { select: { displayName: true, createdAt: true } },
          assignments: {
            where: { endedAt: null, order: filter },
            select: { orderId: true, order: { select: { status: true } } },
          },
        },
        orderBy: [
          { activeLoad: "desc" },
          { user: { createdAt: "desc" } },
          { id: "asc" },
        ],
        take: 1000,
      }),
      db.$queryRaw<
        { pending: number; unassigned: number; assignments: number }[]
      >`
   SELECT
    (SELECT count(*)::int FROM "OutboxEvent" e JOIN "Order" o ON o.id::text=e.payload->>'order_id'
    JOIN "User" u ON u.id=o."customerId" WHERE u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid
    AND e.topic='dispatch.requested' AND e."publishedAt" IS NULL) AS pending,
    (SELECT count(*)::int FROM "Order" o JOIN "User" u ON u.id=o."customerId"
    WHERE u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid AND o.status='READY'
    AND NOT EXISTS (SELECT 1 FROM "Assignment" a WHERE a."orderId"=o.id AND a."endedAt" IS NULL)) AS unassigned,
    (SELECT count(*)::int FROM "Assignment" a JOIN "Rider" r ON r.id=a."riderId"
    JOIN "User" u ON u.id=r.id WHERE u."demoScope" IS NOT DISTINCT FROM ${scope}::uuid
    AND a."endedAt" IS NULL) AS assignments`,
      scope === accountScope
        ? db.restaurant.findMany({
            where: { user: { demoScope: scope } },
            select: {
              id: true,
              lat: true,
              lng: true,
              user: { select: { displayName: true, createdAt: true } },
              _count: { select: { orders: true } },
            },
            orderBy: [{ user: { createdAt: "desc" } }, { id: "asc" }],
            take: 1000,
          })
        : [],
    ]);
  const fleet = await Promise.all(
    riders.map(async (rider) => {
      const observed = await observedLocation(locations, rider.id);
      return {
        ...rider,
        presence: observed.state,
        fix: observed.state === "online" ? observed.fix : null,
      };
    }),
  );
  const dispatchSamples = orders.flatMap((o) => {
    const ready = o.history.find((h) => h.status === "READY");
    const assignment = o.assignments[0];
    return ready && assignment && assignment.startedAt >= ready.createdAt
      ? [
          Math.round(
            (assignment.startedAt.getTime() - ready.createdAt.getTime()) / 1000,
          ),
        ]
      : [];
  });
  const recentEvents = orders
    .flatMap((o) => [
      ...o.history.map((h) => ({
        order_id: o.id,
        event: h.status,
        at: h.createdAt,
      })),
      ...o.assignments.map((a) => ({
        order_id: o.id,
        event: "RIDER_ASSIGNED",
        at: a.startedAt,
      })),
    ])
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 12);
  return {
    scope: scope && scope !== accountScope ? "demo" : "live",
    orders,
    restaurants,
    fleet,
    events: recentEvents,
    statuses: Object.values(OrderStatus).map((status) => ({
      status,
      count: counts.find((row) => row.status === status)?._count ?? 0,
    })),
    offers: offerCounts.map((row) => ({
      status: row.status,
      count: row._count,
    })),
    dispatch: {
      ...queue[0],
      average_seconds: dispatchSamples.length
        ? Math.round(
            dispatchSamples.reduce((sum, t) => sum + t, 0) /
              dispatchSamples.length,
          )
        : null,
      sample_count: dispatchSamples.length,
    },
    services: {
      database: "ready",
      redis: redis.status,
      dispatch_worker:
        scope && scope !== accountScope ? null : await queueHealth(redis),
    },
    observed_at_ms: Date.now(),
  };
}

async function queueHealth(redis: Redis) {
  try {
    const sample = await redis.get(dispatchHealthKey);
    return sample ? dispatchHealth.parse(JSON.parse(sample)) : null;
  } catch {
    return null;
  }
}

export function workspaceRoutes(
  db: PrismaClient,
  redis: Redis,
  locations: RiderLocations,
  config: Config,
  auth: RequestHandler,
  limits: RateLimiter,
) {
  const router = express.Router();
  router.get("/workspace", auth, async (_, res) => {
    res.json(await workspace(db, locations, res.locals.user, config));
  });
  router.get("/operations/activity", auth, async (req, res) => {
    const user: AuthenticatedUser = res.locals.user;
    if (user.role !== "ADMIN") requireDemo(config, user);
    const query = activityQuery.safeParse(req.query);
    if (!query.success) throw new Failure(400, "INVALID_INPUT");
    res.json(await orderActivity(db, user.demoScope, query.data));
  });
  router.get("/operations", auth, async (_, res) => {
    const user: AuthenticatedUser = res.locals.user;
    if (user.role !== "ADMIN") requireDemo(config, user);
    res.json({
      ...(await operations(db, locations, redis, user.demoScope)),
      canInviteAdmins: await isOwner(db, user),
    });
  });
  router.post("/account/orders/:id/pay", auth, async (req, res) => {
    const user: AuthenticatedUser = res.locals.user;
    if (
      !config.ENABLE_ACCOUNT_MOCK_PAYMENTS ||
      user.demoScope !== accountScope ||
      user.role !== "CUSTOMER"
    )
      throw new Failure(403, "FORBIDDEN");
    res.json(
      await simulateOwnedPayment(
        db,
        orderId(req.params.id),
        user.id,
        accountScope,
        config.PAYMENT_WEBHOOK_SECRET,
      ),
    );
  });
  if (config.ENABLE_EVAL_HOOKS) {
    const near = { lat: 28.6139, lng: 77.209 };
    router.post(
      "/demo/resume",
      limits.publicProvision("resume"),
      async (req, res) => {
        const key =
          req.get("Authorization")?.match(/^Bearer (\S{1,1024})$/i)?.[1] ?? "";
        const { scope, iat } = verifyWorkspaceKey(key, config.JWT_SECRET);
        const members = await db.user.findMany({
          where: {
            demoScope: scope,
            role: { in: ["CUSTOMER", "RESTAURANT", "RIDER"] },
          },
          select: {
            id: true,
            role: true,
            rider: { select: { capacity: true } },
          },
          orderBy: { id: "asc" },
        });
        const actors = members.map(({ id, role, rider }) => ({
          role,
          actor: { id, token: sign(id, role, config.JWT_SECRET, iat) },
          rider,
        }));
        const customers = actors
          .filter((a) => a.role === "CUSTOMER")
          .map((a) => a.actor);
        const restaurants = actors
          .filter((a) => a.role === "RESTAURANT")
          .map((a) => a.actor);
        const riders = actors.flatMap((a) =>
          a.role === "RIDER" && a.rider
            ? [{ ...a.actor, capacity: a.rider.capacity }]
            : [],
        );
        if (
          customers.length !== 1 ||
          restaurants.length !== 2 ||
          riders.length !== 1
        )
          throw new Failure(401, "INVALID_WORKSPACE_KEY");
        await redis
          .set(membership(scope), customers[0].id, "EX", 28800)
          .catch(() => undefined);
        res.json({ near, customers, restaurants, riders });
      },
    );
    router.post(
      "/demo/session",
      limits.publicProvision("demo"),
      async (req, res) => {
        const scope = randomUUID();
        const guided = req.query.guided === "1";
        const workspaceKey = guided
          ? undefined
          : issueWorkspaceKey(scope, config.JWT_SECRET);
        const actors = await provision(
          db,
          {
            riders: guided ? 3 : 1,
            restaurants: 2,
            customers: 1,
            near,
            rider_capacity: 2,
          },
          config.JWT_SECRET,
          scope,
        );
        await db.customer.update({
          where: { id: actors.customers[0].id },
          data: { lat: near.lat + 0.0095, lng: near.lng + 0.0132 },
        });
        await redis
          .set(membership(scope), actors.customers[0].id, "EX", 28800)
          .catch(() => undefined);
        res.status(201).json({ near, ...actors, workspaceKey });
      },
    );
    router.post("/demo/orders/:id/pay", auth, async (req, res) => {
      const user: AuthenticatedUser = res.locals.user;
      requireDemo(config, user);
      const id = orderId(req.params.id);
      res.json(
        await simulateOwnedPayment(
          db,
          id,
          user.id,
          user.demoScope!,
          config.PAYMENT_WEBHOOK_SECRET,
        ),
      );
    });
    router.get("/demo/orders/:id/delay", auth, async (req, res) => {
      const user: AuthenticatedUser = res.locals.user;
      requireDemo(config, user);
      const data = await authorizedFacts(db, user, orderId(req.params.id));
      res.json({
        order_id: data.id,
        ...(await classifyDelay(db, locations, config, data)),
      });
    });
  }
  return router;
}

function requireDemo(config: Config, user: AuthenticatedUser) {
  if (
    !config.ENABLE_EVAL_HOOKS ||
    !user.demoScope ||
    user.demoScope === accountScope ||
    user.role !== "CUSTOMER"
  )
    throw new Failure(403, "FORBIDDEN");
}
