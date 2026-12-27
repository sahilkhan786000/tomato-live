import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "bullmq";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import type { Config } from "../config.js";
import { accountScope } from "../auth.js";
import { connection } from "../dispatch-queue.js";
import { provision } from "../actors.js";
import { RiderLocations } from "../locations.js";
import {
  SimClient,
  center,
  percentiles,
  type Actors,
} from "./simulator-client.js";
import { runSimulation } from "./run.js";
import {
  alive,
  controls,
  labQueue,
  membership,
  policyKey,
  slot,
  stateKey,
  type LabJob,
  type Command,
} from "./lab.js";
import { experiment } from "./scenarios.js";

type Frame = {
  at: number;
  created: number;
  paid: number;
  assigned: number;
  delivered: number;
  ready: number;
  expired: number;
  batched: number;
  load: number;
  potential: number;
  requests: number;
  blocked: number;
  errors: number;
  p95: number | null;
  rps: number;
  pings: number;
  dispatch: number | null;
  online: number;
};
type State = {
  id: string;
  started: number;
  status: string;
  options: LabJob["options"];
  stage: string;
  events: { at: number; text: string }[];
  checks: { name: string; status: string; detail: string }[];
  series: Frame[];
  points: {
    id: string;
    lat: number;
    lng: number;
    at: number;
    load: number;
    distance?: number;
  }[];
  details: Record<string, unknown>;
  reports: Record<string, unknown>;
  orders: unknown[];
  ended?: number;
};
const lease = 30;
const cleanKey = "tomato:lab:cleanup";
async function removeFixture(db: PrismaClient, redis: Redis, scope: string) {
  if (
    !scope ||
    scope === accountScope ||
    (await redis.exists(membership(scope)))
  )
    throw Error("Protected scope");
  await db.$transaction(
    async (tx) => {
      const users = await tx.user.findMany({
        where: { demoScope: scope },
        select: { id: true, email: true, role: true },
      });
      if (users.some((u) => u.email || u.role === "ADMIN"))
        throw Error("Protected user");
      const ids = users.map((u) => u.id);
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Order" WHERE "customerId"=ANY(${ids}::uuid[]) FOR UPDATE`;
      const orderId = { in: rows.map((o) => o.id) };
      await tx.outboxEvent.deleteMany({
        where: { payload: { path: ["scope"], equals: scope } },
      });
      await tx.assignment.deleteMany({ where: { orderId } });
      await tx.dispatchOffer.deleteMany({ where: { orderId } });
      await tx.orderStatusHistory.deleteMany({ where: { orderId } });
      await tx.paymentEvent.deleteMany({ where: { payment: { orderId } } });
      await tx.payment.deleteMany({ where: { orderId } });
      await tx.orderItem.deleteMany({ where: { orderId } });
      await tx.idempotencyRecord.deleteMany({ where: { userId: { in: ids } } });
      await tx.order.deleteMany({ where: { id: orderId } });
      await tx.user.deleteMany({
        where: { demoScope: scope, id: { in: ids } },
      });
    },
    { timeout: 15000 },
  );
  await redis.zrem(cleanKey, scope);
  await redis.del(policyKey(scope));
}
export class Lab {
  readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  readonly state: State;
  readonly target: URL;
  client!: SimClient;
  actors!: Actors;
  scope = "";
  places!: RiderLocations;
  previous = 0;
  last = 0;

  constructor(
    readonly job: LabJob,
    readonly db: PrismaClient,
    readonly redis: Redis,
    readonly config: Config,
  ) {
    this.target = new URL("http://127.0.0.1:" + config.PORT);
    this.state = {
      id: job.id,
      started: Date.now(),
      options: job.options,
      status: "running",
      stage: "",
      events: [],
      checks: [],
      series: [],
      points: [],
      details: {},
      orders: [],
      reports: {},
    };
  }
  note(text: string) {
    this.state.events.unshift({ text, at: Date.now() });
    this.state.events.length = Math.min(100, this.state.events.length);
  }
  async wait(ms: number) {
    await sleep(ms, undefined, { signal: this.signal });
  }
  async command() {
    const msg = await this.redis.lpop(controls(this.job.id));
    return msg ? (JSON.parse(msg) as Command) : null;
  }
  async save() {
    const ok = await this.redis.eval(
      "if redis.call('GET',KEYS[1])~=ARGV[1] then return 0 end redis.call('EXPIRE',KEYS[1],ARGV[2]);redis.call('SET',KEYS[2],ARGV[3],'EX',3600);return 1",
      2,
      slot,
      stateKey(this.job.workspace),
      this.job.id,
      lease,
      JSON.stringify(this.state),
    );
    if (!ok) this.abort.abort();
  }
  async attach(actors: Actors, client: SimClient, advanced: boolean) {
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: actors.customers[0].id },
      select: { demoScope: true },
    });
    const scope = user.demoScope;
    if (
      !scope ||
      scope === accountScope ||
      scope === this.job.workspace ||
      (await this.redis.exists(membership(scope)))
    )
      throw Error("Invalid scope");
    this.actors = actors;
    this.client = client;
    this.places = new RiderLocations(
      this.redis,
      this.config.RIDER_SEARCH_RADIUS_KM,
      scope,
    );
    await this.redis.zadd(cleanKey, Date.now() + 1200000, scope);
    await this.redis.set(
      policyKey(scope),
      advanced ? "advanced" : "standard",
      "EX",
      1200,
    );
    this.previous = 0;
    this.last = Date.now();

    this.scope = scope;
    this.note(
      "Created " +
        actors.riders.length +
        " riders and " +
        actors.restaurants.length +
        " kitchens in a private test group",
    );
  }
  async setup(riders: number, advanced = false) {
    const scope = randomUUID();
    const actors = await provision(
      this.db,
      { near: center, rider_capacity: 2, customers: 3, restaurants: 2, riders },
      this.config.JWT_SECRET,
      scope,
    );
    await this.attach(
      actors,
      new SimClient(
        this.target,
        this.job.options.concurrency,
        this.config.PAYMENT_WEBHOOK_SECRET,
        this.signal,
      ),
      advanced,
    );
  }
  async measure() {
    const scope = this.scope;
    if (!scope) return;
    const now = Date.now(),
      samples = this.client.samples;
    const [orders, riders, nearby, fixes] = await Promise.all([
      this.db.order.findMany({
        where: { customerId: { in: this.actors.customers.map((c) => c.id) } },
        orderBy: { activityAt: "desc" },
        select: {
          id: true,
          status: true,
          activityAt: true,
          payment: { select: { succeededAt: true } },
          history: { where: { status: "READY" }, select: { createdAt: true } },
          offers: { select: { status: true, riderId: true, expiresAt: true } },
          assignments: {
            select: { riderId: true, batchAnchorId: true, endedAt: true },
          },
        },
      }),
      this.db.rider.findMany({
        where: { id: { in: this.actors.riders.map((r) => r.id) } },
        select: { id: true, activeLoad: true },
      }),
      this.places.nearest(center, {
        radiusKm: this.state.stage === "fleet" ? this.job.options.radius : 50,
        limit: null,
      }),
      this.places.latestMany(this.actors.riders.map((r) => r.id)),
    ]);
    if (scope !== this.scope) return;
    const dist = new Map(nearby.map((n) => [n.riderId, n.distanceKm]));
    this.state.points = fixes.flatMap((f, i) => {
      const id = this.actors.riders[i].id;
      return f
        ? [
            {
              id,
              lat: f.lat,
              lng: f.lng,
              at: f.last_seen_ms,
              load: riders.find((r) => r.id === id)?.activeLoad ?? 0,
              distance: dist.get(id),
            },
          ]
        : [];
    });
    const offers = orders.flatMap((o) => o.offers);
    const times = orders.flatMap((o) =>
      o.history.length && o.offers.length
        ? [
            Math.min(...o.offers.map((f) => f.expiresAt.getTime())) -
              30000 -
              o.history[0].createdAt.getTime(),
          ]
        : [],
    );
    const frame: Frame = {
      at: now,
      created: orders.length,
      paid: orders.filter((o) => o.payment?.succeededAt).length,
      assigned: orders.filter((o) => o.assignments.length).length,
      delivered: orders.filter((o) => o.status === "DELIVERED").length,
      ready: orders.filter((o) => o.status === "READY" && !o.assignments.length)
        .length,
      expired: offers.filter((f) => f.status === "EXPIRED").length,
      batched: orders.filter((o) => o.assignments.some((a) => a.batchAnchorId))
        .length,
      load: riders.reduce((n, r) => n + r.activeLoad, 0),
      potential: riders.length * 2,
      requests: samples.length,
      blocked: samples.filter((s) => s.status === 429).length,
      errors: samples.filter((s) => s.kind === "unexpected").length,
      p95: percentiles(samples.slice(-500).map((s) => s.ms))?.p95 ?? null,
      rps: Math.round(
        ((samples.length - this.previous) * 1000) /
          Math.max(now - this.last, 1),
      ),
      pings: samples.filter(
        (s) => s.route === "riders.location" && s.status === 200,
      ).length,
      dispatch: percentiles(times)?.p95 ?? null,
      online: this.state.points.length,
    };
    const prev = this.state.series.at(-1);
    if (
      this.state.stage === "load" &&
      (!prev ||
        Math.floor(frame.created / 25) !== Math.floor(prev.created / 25) ||
        Math.floor(frame.delivered / 25) !== Math.floor(prev.delivered / 25))
    ) {
      this.note(
        frame.created +
          " checkouts · " +
          frame.assigned +
          " assigned · " +
          frame.delivered +
          " delivered",
      );
    }
    if (
      this.state.stage === "race" &&
      (!prev ||
        prev.assigned !== frame.assigned ||
        prev.expired !== frame.expired ||
        prev.delivered !== frame.delivered ||
        prev.ready !== frame.ready)
    ) {
      this.note(
        frame.expired +
          " expired · " +
          frame.ready +
          " waiting · " +
          frame.load +
          "/" +
          frame.potential +
          " slots occupied · " +
          frame.delivered +
          " delivered",
      );
    }
    this.state.orders = orders.slice(0, 10).map((o) => ({
      id: o.id,
      status: o.status,
      at: o.activityAt,
      paid: !!o.payment?.succeededAt,
      assigned: o.assignments[0]?.riderId,
      offer: o.offers.find((f) => f.status === "PENDING"),
    }));
    if (now - this.last >= 700 || !this.state.series.length) {
      this.state.series.push(frame);
      this.last = now;
      this.previous = samples.length;
    } else if (this.state.series.length)
      this.state.series[this.state.series.length - 1] = {
        ...frame,
        rps: this.state.series.at(-1)!.rps,
      };
    this.state.details.calls = samples
      .slice(-10)
      .reverse()
      .map((s) => ({
        route: s.route,
        code: s.code,
        at: s.at,
        ms: Math.round(s.ms),
      }));
  }
  async runStage(stage: string) {
    const { options } = this.job;
    this.state.stage = stage;
    this.state.points = [];
    this.state.orders = [];
    this.state.series = [];
    this.state.details = {};
    this.note("Starting " + stage);
    let status = "passed",
      detail = "";
    try {
      if (stage === "load" || stage === "race") {
        const race = stage === "race";
        const orders = race
          ? 4
          : options.scenario === "all"
            ? 200
            : options.orders;
        const riders = race
          ? 1
          : options.scenario === "all"
            ? 100
            : options.riders;
        const tuning = {
          mode: race ? ("adversarial" as const) : ("load" as const),
          orders,
          riders,
          customers: race ? 4 : Math.min(200, orders),
          restaurants: race ? 2 : Math.min(10, orders),
          seed: options.seed,
          concurrency: options.concurrency,
          arrivalSeconds: race
            ? 0
            : orders === 300
              ? 110
              : Math.min(90, Math.max(3, Math.ceil(orders * 0.25))),
          drainSeconds: 100,
          pingSeconds: 5,
          offerPollSeconds: 2,
        };
        this.state.details.tuning = tuning;
        this.note(
          race
            ? "Waiting for the actual offer deadline before trying a late acceptance."
            : "Riders ping every five seconds. Deliveries continue after checkout closes.",
        );
        const { report, failed } = await runSimulation(
          tuning,
          this.target,
          this.config.PAYMENT_WEBHOOK_SECRET,
          this.config.DATABASE_URL,
          {
            signal: this.signal,
            initialized: (a, c) => this.attach(a, c, options.bonuses),
          },
        );
        const { audit, lifecycle, api, adversarialChecks } = report;
        this.state.details.result = {
          lifecycle,
          eventLoopGaps: report.eventLoopGaps,
          flowErrorCount: report.flowErrorCount,
          auditUnavailable: !!report.auditError,
          api,
          adversarialChecks,
          audit: audit
            ? { ...audit, engine: undefined, global: undefined }
            : null,
        };
        detail =
          lifecycle.generated +
          " created · " +
          lifecycle.deliveredByClient +
          " delivered · " +
          (audit?.duplicateAssignmentOrders ?? "unknown") +
          " duplicate assignments · " +
          (audit?.historical.overCapacityRiders ?? "unknown") +
          " over capacity";
        if (failed) {
          status = "failed";
          detail +=
            " · " + api.unexpectedFailures + " unexpected HTTP failures";
          if (report.eventLoopGaps.length) detail += " · timing interrupted";
          if (!audit) detail += " · audit unavailable";
        }
      } else {
        const result = await experiment(this, stage);
        status = result.status;
        detail = result.detail;
      }
    } catch {
      status = this.signal.aborted ? "stopped" : "failed";
      detail = this.signal.aborted
        ? "Stopped by operator or time limit"
        : "Could not verify " +
          stage +
          ". Check the request log and worker connection.";
    } finally {
      if (this.scope) {
        await this.measure().catch(() => {
          status = "failed";
        });
        const scope = this.scope;
        this.scope = "";
        this.state.details.api = this.client.metrics();
        this.state.reports[stage] = {
          ...this.state.details,
          last: this.state.series.at(-1),
        };
        await removeFixture(this.db, this.redis, scope).catch(() =>
          this.note("Cleanup scheduled for retry"),
        );
      }
    }
    this.state.checks.push({ name: stage, status, detail });
    this.note(detail);
    await this.save();
  }
  async execute() {
    const { scenario } = this.job.options;
    const stages =
      scenario === "tour"
        ? ["engine", "payment", "dispatch", "batch", "limit"]
        : scenario === "all"
          ? [
              "engine",
              "payment",
              "fleet",
              "dispatch",
              "expiry",
              "race",
              "batch",
              "surge",
              "limit",
              "support",
              "load",
            ]
          : [scenario];
    let updating = false,
      lastSample = 0;
    const refresh = async () => {
      if (updating) return;
      updating = true;
      try {
        if (await this.redis.exists(controls(this.job.id) + ":stop"))
          this.abort.abort();
        if (Date.now() - this.state.started > 900000) this.abort.abort();
        if (this.state.stage !== "load" || Date.now() - lastSample >= 1800) {
          await this.measure();
          lastSample = Date.now();
        }
        await this.save();
      } catch {
        this.abort.abort();
      } finally {
        updating = false;
      }
    };
    await refresh();
    const timer = setInterval(() => void refresh(), 1000);
    try {
      for (const stage of stages) {
        if (this.signal.aborted) break;
        await this.runStage(stage);
      }
    } finally {
      clearInterval(timer);
      while (updating) await sleep(25);
      this.state.ended = Date.now();
      this.state.status = this.signal.aborted
        ? "stopped"
        : this.state.checks.some((c) => c.status === "failed")
          ? "failed"
          : this.state.checks.some((c) => c.status === "skipped")
            ? "partial"
            : "passed";
      await this.save();
      await this.redis.eval(
        "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end",
        1,
        slot,
        this.job.id,
      );
    }
  }
}
export function createLabWorker(
  db: PrismaClient,
  redis: Redis,
  config: Config,
) {
  let active: Lab | undefined;
  const worker = new Worker<LabJob>(
    labQueue,
    async (job) => {
      if ((await redis.get(slot)) !== job.data.id || job.attemptsStarted > 1)
        return;
      active = new Lab(job.data, db, redis, config);
      try {
        await active.execute();
      } finally {
        active = undefined;
      }
    },
    {
      connection: {
        ...connection(config.REDIS_URL),
        maxRetriesPerRequest: null,
      },
      concurrency: 1,
      maxStalledCount: 0,
    },
  );
  worker.on("error", () => console.error("Simulation worker unavailable"));
  const beat = async () => {
    await redis.set(alive, "1", "EX", 15);
    const [old] = await redis.zrangebyscore(
      cleanKey,
      0,
      Date.now(),
      "LIMIT",
      0,
      1,
    );
    if (old) await removeFixture(db, redis, old);
  };
  const tick = () =>
    void beat().catch(() =>
      console.error("Simulation maintenance unavailable"),
    );
  if (redis.status === "ready") tick();
  else redis.once("ready", tick);
  const timer = setInterval(tick, 5000);
  return {
    close: async () => {
      clearInterval(timer);
      active?.abort.abort();
      await worker.close();
    },
  };
}
