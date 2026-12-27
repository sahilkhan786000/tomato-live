import { resolve } from "node:path";
import express, { type ErrorRequestHandler } from "express";
import { randomUUID } from "node:crypto";
import { labRoutes, scopedPolicy } from "./simulation/lab.js";
import helmet from "helmet";
import swagger from "swagger-ui-express";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type { Config } from "./config.js";
import { Failure, authenticate, authorize } from "./auth.js";
import { RiderLocations, locationInput } from "./locations.js";
import { z } from "zod";
import { acceptOffer, declineOffer, listOffers } from "./dispatch.js";
import { actorInput, provision } from "./actors.js";
import { orderRoutes } from "./routes.js";
import { spec } from "./docs.js";
import { TrackingHub } from "./tracking.js";
import {
  askSupport,
  supportInput,
  historyQuery,
  supportHistory,
} from "./support.js";
import { authorizedFacts, classifyDelay } from "./delay.js";
import { workspaceRoutes } from "./workspaces.js";
import { RateLimiter } from "./rate-limit.js";
import { accountRoutes } from "./accounts.js";

import { HttpMetrics, log } from "./observability.js";
import { restrictOrigins } from "./cors.js";
import { dispatchHealth, dispatchHealthKey } from "./dispatch-queue.js";

export function createApp(
  config: Config,
  db: PrismaClient,
  redis: Redis,
  locations = new RiderLocations(redis, config.RIDER_SEARCH_RADIUS_KM),
  tracking = new TrackingHub(db, redis, locations, config),
) {
  const app = express();
  app.locals.publicOrigin = config.RENDER_EXTERNAL_URL;
  app.set("trust proxy", config.TRUST_PROXY_CIDRS);
  const metrics = new HttpMetrics();
  const limits = new RateLimiter(redis);

  const riderAuth = authenticate(db, config.JWT_SECRET, (req, res) =>
    limits.invalidAuth(req, res),
  );
  app.use((req, res, next) => {
    res.set("X-Request-ID", randomUUID()).set("Cache-Control", "no-store");
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          upgradeInsecureRequests: null,
          ...(config.SERVE_WEB
            ? {
                imgSrc: [
                  "'self'",
                  "data:",
                  "blob:",
                  "https://tile.openstreetmap.org",
                ],
              }
            : {}),
        },
      },
      ...(config.SERVE_WEB
        ? {
            referrerPolicy: {
              policy: "strict-origin-when-cross-origin" as const,
            },
          }
        : {}),
    }),
  );
  app.use(metrics.collect(config.HTTP_LOG_REQUESTS));
  app.use(restrictOrigins(config.CORS_ORIGINS));
  app.use("/api", orderRoutes(db, config, riderAuth, limits));
  app.use("/api", accountRoutes(db, redis, config, riderAuth, limits));
  app.use(
    "/api",
    workspaceRoutes(db, redis, locations, config, riderAuth, limits),
  );
  app.post(
    "/api/riders/:id/location",
    riderAuth,
    limits.actor("location", 60),
    express.json({ limit: "2kb" }),
    async (req, res) => {
      const id = z.string().uuid().toLowerCase().safeParse(req.params.id);
      const ping = locationInput.safeParse(req.body);
      if (!id.success || !ping.success) throw new Failure(400, "INVALID_INPUT");
      authorize(res.locals.user, ["RIDER"], id.data);
      res.json(
        await locations
          .scoped(res.locals.user.demoScope)
          .update(id.data, ping.data),
      );
    },
  );
  const document = spec(config.ENABLE_EVAL_HOOKS);
  const uuid = z.string().uuid().toLowerCase();
  app.get("/api/orders/:id/support", riderAuth, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    const query = historyQuery.safeParse(req.query);
    if (!id.success || !query.success) throw new Failure(400, "INVALID_INPUT");
    res.json(
      await supportHistory(db, res.locals.user, id.data, query.data.before),
    );
  });
  app.post(
    "/api/support/ask",
    riderAuth,
    limits.actor("support", 15),
    express.json({ limit: "4kb" }),
    async (req, res) => {
      const input = supportInput.safeParse(req.body);
      if (!input.success) throw new Failure(400, "INVALID_INPUT");
      res.json(
        await askSupport(db, locations, config, res.locals.user, input.data),
      );
    },
  );
  app.get("/api/admin/orders/:id/delay", riderAuth, async (req, res) => {
    authorize(res.locals.user, ["ADMIN"]);
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw new Failure(400, "INVALID_INPUT");
    const data = await authorizedFacts(db, res.locals.user, id.data);
    res.json({
      order_id: id.data,
      ...(await classifyDelay(db, locations, config, data)),
    });
  });
  app.get("/api/admin/metrics", riderAuth, async (_, res) => {
    authorize(res.locals.user, ["ADMIN"]);
    let worker = null;
    try {
      const snapshot = await redis.get(dispatchHealthKey);
      if (snapshot) worker = dispatchHealth.parse(JSON.parse(snapshot));
    } catch {
      log("error", "metrics_queue_unavailable");
    }
    res.json({
      http: metrics.snapshot(),
      sse_active: tracking.activeStreams,
      redis: redis.status,
      worker,
    });
  });
  app.get("/api/orders/:id/track", riderAuth, async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) throw new Failure(400, "INVALID_INPUT");
    await tracking.open(
      id.data,
      res,
      res.locals.user,
      res.locals.tokenExpiresAt,
    );
  });
  function riderPath(user: Parameters<typeof authorize>[0], value: unknown) {
    const id = uuid.safeParse(value);
    if (!id.success) throw new Failure(400, "INVALID_INPUT");
    authorize(user, ["RIDER"], id.data);
    return id.data;
  }
  app.get("/api/riders/:id/offers", riderAuth, async (req, res) => {
    res.json(
      await listOffers(
        db,
        locations.scoped(res.locals.user.demoScope),
        riderPath(res.locals.user, req.params.id),
      ),
    );
  });
  for (const action of ["accept", "decline"] as const) {
    app.post(
      "/api/riders/:id/offers/:offerId/" + action,
      riderAuth,
      limits.actor("offer", 60),
      async (req, res) => {
        const riderId = riderPath(res.locals.user, req.params.id);
        const offer = uuid.safeParse(req.params.offerId);
        if (!offer.success) throw new Failure(400, "INVALID_INPUT");
        res.json(
          action === "accept"
            ? await acceptOffer(
                db,
                locations.scoped(res.locals.user.demoScope),
                riderId,
                offer.data,
                (await scopedPolicy(config, redis, res.locals.user.demoScope))
                  .batch,
              )
            : await declineOffer(db, riderId, offer.data),
        );
      },
    );
  }
  app.get("/openapi.json", (_, res) => {
    res.json(document);
  });
  app.use("/docs", swagger.serve, swagger.setup(document));
  app.get("/health", (_, res) => {
    res.json({ status: "ok" });
  });
  app.get("/ready", async (_, res) => {
    try {
      await Promise.all([
        db.$queryRaw`SELECT operation FROM "IdempotencyRecord" LIMIT 1`,
        db.$queryRaw`SELECT "batchAnchorId" FROM "Assignment" LIMIT 1`,
        redis.ping(),
      ]);
    } catch {
      throw new Failure(503, "UNAVAILABLE");
    }
    res.json({ status: "ready" });
  });
  app.get("/api/me", riderAuth, (_, res) => {
    const { id, role } = res.locals.user;
    res.json({ id, role });
  });
  if (config.ENABLE_EVAL_HOOKS) {
    app.use("/api/demo/lab", labRoutes(config, redis, riderAuth, limits));
    app.post(
      "/api/eval/actors",
      limits.publicProvision("eval"),
      express.json({ limit: "16kb" }),
      async (req, res) => {
        const parsed = actorInput.safeParse(req.body);
        if (!parsed.success) throw new Failure(400, "INVALID_INPUT");
        res.json(
          await provision(db, parsed.data, config.JWT_SECRET, randomUUID()),
        );
      },
    );
  }
  if (config.SERVE_WEB) {
    const web = resolve("apps/web/dist");
    app.use(express.static(web, { index: false, redirect: false }));
    // React Router deep links only. API errors and missing assets must stay 404s.
    app.get(
      /^\/(?!api(?:\/|$)|docs(?:\/|$)|assets(?:\/|$)|health(?:\/|$)|ready(?:\/|$))[^.]*$/i,
      (req, res, next) => {
        if (!req.accepts("html")) return next();
        res.sendFile(resolve(web, "index.html"));
      },
    );
  }
  app.use(() => {
    throw new Failure(404, "NOT_FOUND");
  });
  const errors: ErrorRequestHandler = (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const requestId = res.get("X-Request-ID");
    let failure = new Failure(500, "INTERNAL_ERROR");
    if (err instanceof Failure) failure = err;
    else if ([400, 413, 415].includes(err?.status))
      failure = new Failure(err.status, "INVALID_INPUT");
    else log("error", "unexpected_request_error", { request_id: requestId });
    res
      .status(failure.status)
      .json({ error: { code: failure.code, requestId } });
  };
  app.use(errors);
  return app;
}
