import { createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

export const actorSchema = z.object({
  id: z.string().uuid(),
  token: z.string().min(1),
});
export const actorsSchema = z.object({
  riders: z.array(actorSchema.extend({ capacity: z.number() })),
  customers: z.array(actorSchema),
  restaurants: z.array(actorSchema),
});
export type Actor = z.infer<typeof actorSchema>;
export type Actors = z.infer<typeof actorsSchema>;
export const offersSchema = z.object({
  offers: z.array(
    z.object({ offer_id: z.string().uuid(), order_id: z.string().uuid() }),
  ),
});
export type Offer = z.infer<typeof offersSchema>["offers"][number];
const receipt = z.object({
  assignment_id: z.string().uuid(),
  order_id: z.string().uuid(),
  offer_id: z.string().uuid(),
  batch_anchor_order_id: z.string().uuid().optional(),
});
const jsonObject = z.record(z.string(), z.unknown());
export const center = { lat: 28.6139, lng: 77.209 };

export function percentiles(samples: number[]) {
  if (!samples.length) return null;
  const ordered = [...samples].sort((a, b) => a - b);
  const at = (fraction: number) =>
    Math.round(ordered[Math.ceil(ordered.length * fraction) - 1] * 100) / 100;
  return {
    samples: ordered.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
  };
}

export function randomSource(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

type Sample = {
  at: number;
  route: string;
  kind: "success" | "expected" | "unexpected";
  status: number;
  code: string;
  ms: number;
  queuedMs: number;
};
type Reply = {
  status: number;
  body: unknown;
  code: string;
  retry: string | null;
};
type RequestOptions = {
  actor?: Actor;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  success?: number;
  reject?: Record<number, string[]>;
};

export class SimClient {
  readonly samples: Sample[] = [];
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  private first = 0;
  private last = 0;
  constructor(
    private base: URL,
    private concurrency: number,
    private secret: string,
    private signal?: AbortSignal,
  ) {}
  private async acquire() {
    if (this.active < this.concurrency) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiters.push(resolve));
  }
  private release() {
    const next = this.waiters.shift();
    if (next) next();
    else this.active--;
  }
  async request(
    route: string,
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<Reply> {
    const enqueued = performance.now();
    await this.acquire();
    const began = performance.now();
    if (!this.first) this.first = began;
    let status = 0,
      code = "TRANSPORT_ERROR",
      kind: Sample["kind"] = "unexpected";
    try {
      const headers = new Headers(options.headers);
      if (options.actor)
        headers.set("Authorization", "Bearer " + options.actor.token);
      const raw =
        options.raw ??
        (options.body === undefined ? undefined : JSON.stringify(options.body));
      if (raw !== undefined) headers.set("Content-Type", "application/json");
      const res = await fetch(new URL(path, this.base), {
        method,
        headers,
        body: raw,
        redirect: "error",
        signal: this.signal
          ? AbortSignal.any([this.signal, AbortSignal.timeout(12000)])
          : AbortSignal.timeout(12000),
      });
      status = res.status;
      code = "INVALID_RESPONSE";
      const body: unknown = await res.json();
      const parsed = jsonObject.safeParse(body);
      const error = jsonObject.safeParse(
        parsed.success ? parsed.data.error : undefined,
      );
      code =
        error.success && typeof error.data.code === "string"
          ? error.data.code
          : "HTTP_" + status;
      if (status === (options.success ?? 200)) kind = "success";
      else if (options.reject?.[status]?.includes(code)) kind = "expected";
      if (kind === "unexpected")
        throw new Error(route + " " + status + " " + code);
      return { status, body, code, retry: res.headers.get("Retry-After") };
    } finally {
      this.last = performance.now();
      this.samples.push({
        route,
        kind,
        at: Date.now(),
        status,
        code,
        ms: this.last - began,
        queuedMs: began - enqueued,
      });
      this.release();
    }
  }

  async initialize(riders: number, restaurants: number, customers: number) {
    const response = await this.request(
      "eval.actors",
      "POST",
      "/api/eval/actors",
      {
        success: 200,
        body: {
          riders,
          restaurants,
          customers,
          near: center,
          rider_capacity: 2,
        },
      },
    );
    const actors = actorsSchema.parse(response.body);
    if (
      actors.riders.length !== riders ||
      actors.customers.length !== customers ||
      actors.restaurants.length !== restaurants ||
      actors.riders.some((r) => r.capacity !== 2)
    )
      throw new Error("Actor hook returned unexpected counts or capacity");
    return actors;
  }

  async create(
    customer: Actor,
    restaurant: Actor,
    key: string,
    item: { name: string; quantity: number; unit_price: number },
  ) {
    const response = await this.request(
      "orders.create",
      "POST",
      "/api/orders",
      {
        actor: customer,
        success: 201,
        headers: { "Idempotency-Key": key },
        body: { restaurant_id: restaurant.id, items: [item] },
      },
    );
    return z
      .object({
        id: z.string().uuid(),
        status: z.literal("PLACED"),
        total: z.number(),
      })
      .parse(response.body);
  }

  pay(id: string, total: number) {
    const timestamp = Math.floor(Date.now() / 1000);
    const raw = JSON.stringify({
      id: "sim-" + id,
      type: "payment.succeeded",
      data: { order_id: id, amount: total },
    });
    const hash = createHmac("sha256", this.secret)
      .update(timestamp + "." + raw)
      .digest("hex");
    return this.request("payments.webhook", "POST", "/api/payments/webhook", {
      raw,
      headers: { "X-Signature": `t=${timestamp},v1=${hash}` },
    });
  }

  transition(
    id: string,
    actor: Actor,
    status: string,
    reject?: Record<number, string[]>,
  ) {
    return this.request(
      "orders." + status.toLowerCase(),
      "POST",
      "/api/orders/" + id + "/status",
      { actor, body: { status }, reject },
    );
  }
  ping(rider: Actor, lat: number, lng: number) {
    return this.request(
      "riders.location",
      "POST",
      "/api/riders/" + rider.id + "/location",
      { actor: rider, body: { lat, lng } },
    );
  }
  async offers(rider: Actor) {
    const reply = await this.request(
      "riders.offers",
      "GET",
      "/api/riders/" + rider.id + "/offers",
      { actor: rider },
    );
    return offersSchema.parse(reply.body).offers;
  }
  async accept(rider: Actor, offer: Offer, reject?: Record<number, string[]>) {
    const reply = await this.request(
      "riders.accept",
      "POST",
      "/api/riders/" + rider.id + "/offers/" + offer.offer_id + "/accept",
      { actor: rider, reject },
    );
    return {
      ...reply,
      assignment: reply.status === 200 ? receipt.parse(reply.body) : undefined,
    };
  }
  async deadline(rider: Actor, offer: Offer) {
    const reply = await this.request(
      "workspace.offer_deadline",
      "GET",
      "/api/workspace",
      { actor: rider },
    );
    const data = z
      .object({
        offers: z.array(
          z.object({
            offer_id: z.string().uuid(),
            expires_at: z.iso.datetime(),
          }),
        ),
      })
      .parse(reply.body);
    return data.offers.find((item) => item.offer_id === offer.offer_id)
      ?.expires_at;
  }

  metrics() {
    const elapsed = (this.last - this.first) / 1000;
    const failures = (kind: Sample["kind"]) =>
      Object.fromEntries(
        [
          ...new Set(
            this.samples
              .filter((s) => s.kind === kind)
              .map((s) => `${s.route} ${s.status} ${s.code}`),
          ),
        ]
          .sort()
          .map((key) => [
            key,
            this.samples.filter(
              (s) =>
                s.kind === kind && `${s.route} ${s.status} ${s.code}` === key,
            ).length,
          ]),
      );
    const routes = [...new Set(this.samples.map((s) => s.route))].sort();
    return {
      requests: this.samples.length,
      requestWindowSeconds: Number(elapsed.toFixed(3)),
      requestsPerSecond:
        elapsed > 0 ? Number((this.samples.length / elapsed).toFixed(2)) : 0,
      latencyMs: percentiles(this.samples.map((s) => s.ms)),
      clientQueueMs: percentiles(this.samples.map((s) => s.queuedMs)),
      unexpectedFailures: this.samples.filter((s) => s.kind === "unexpected")
        .length,
      expectedBusinessRejections: this.samples.filter(
        (s) => s.kind === "expected",
      ).length,
      paymentErrors: this.samples.filter(
        (s) => s.route === "payments.webhook" && s.kind !== "success",
      ).length,
      unexpectedByRoute: failures("unexpected"),
      expectedByRoute: failures("expected"),
      byRoute: Object.fromEntries(
        routes.map((route) => {
          const selected = this.samples.filter((s) => s.route === route);
          return [
            route,
            {
              requests: selected.length,
              latencyMs: percentiles(selected.map((s) => s.ms)),
            },
          ];
        }),
      ),
    };
  }
}

export async function until<T>(
  fn: () => Promise<T | undefined>,
  timeout: number,
  label: string,
) {
  const started = performance.now();
  do {
    const value = await fn();
    if (value !== undefined) return value;
    await sleep(250);
  } while (performance.now() - started < timeout);
  throw new Error("Timed out waiting for " + label);
}
