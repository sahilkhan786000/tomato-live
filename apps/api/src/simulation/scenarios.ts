import { createHmac, randomUUID } from "node:crypto";
import type { Lab } from "./runner.js";
import { center, until, type Actor, type Offer } from "./simulator-client.js";
import { scoreBatch } from "../batching.js";
import { dispatchPolicy } from "../dispatch-policy.js";

function verify(condition: unknown): asserts condition {
  if (!condition) throw Error("Assertion failed");
}
const pass = (detail: string) => ({ status: "passed", detail });
const key = () => randomUUID();
const item = { name: "Garden bowl", quantity: 1, unit_price: 24900 };

async function track(l: Lab, id: string, token: string, signal: AbortSignal) {
  const res = await fetch(new URL("/api/orders/" + id + "/track", l.target), {
    headers: { authorization: "Bearer " + token },
    signal,
    redirect: "error",
  });
  verify(res.ok && res.body);
  let buffer = "";
  const frames: { event: string; status: string; eta?: number; at: number }[] =
    [];
  l.state.details.frames = frames;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const close = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) return;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop()!;
      for (const frame of parts) {
        const event = /^event: (.+)$/m.exec(frame)?.[1],
          data = /^data: (.+)$/m.exec(frame)?.[1];
        if (!event || !data) continue;
        const body = JSON.parse(data);
        verify(body.id === id);
        frames.unshift({
          event,
          status: body.status,
          eta: body.eta?.seconds,
          at: Date.now(),
        });
        frames.splice(30);
        if (body.status === "DELIVERED" || body.status === "CANCELLED") return;
      }
    }
  } finally {
    signal.removeEventListener("abort", close);
    close();
    reader.releaseLock();
  }
}

export async function experiment(l: Lab, stage: string) {
  const { options: o } = l.job,
    { details: d } = l.state;
  const manual = o.manual && o.scenario === stage;
  const radius = l.config.RIDER_SEARCH_RADIUS_KM;
  const policy = dispatchPolicy({
    ...l.config,
    ENABLE_ROUTE_BATCHING: true,
    ENABLE_SURGE_DISPATCH: true,
  });
  await l.setup(
    stage === "fleet"
      ? o.riders
      : stage === "dispatch" || stage === "expiry"
        ? 3
        : 1,
    stage === "batch" || stage === "surge",
  );
  const c = l.client,
    [customer, other] = l.actors.customers,
    [kitchen, second] = l.actors.restaurants,
    rs = l.actors.riders,
    r = rs[0];
  const create = (actor = customer, restaurant = kitchen) =>
    c.create(actor, restaurant, key(), item);
  const next = async (text: string, ms = 1300) => {
    l.note(text);
    await l.wait(o.scenario === "tour" ? Math.max(ms, 3500) : ms);
  };
  const ready = async (actor = customer, restaurant = kitchen) => {
    const order = await create(actor, restaurant);
    await c.pay(order.id, order.total);
    await c.transition(order.id, restaurant, "ACCEPTED");
    await c.transition(order.id, restaurant, "READY");
    return order.id;
  };
  const ping = (actor: Actor, index = 0) =>
    c.ping(actor, center.lat + (0.001 + index * 0.003), center.lng + 0.001);
  const find = (id: string, rider: Actor, timeout = 12000) =>
    until(
      async () => {
        l.signal.throwIfAborted();
        return (await c.offers(rider)).find((f) => f.order_id === id);
      },
      timeout,
      "dispatch",
    );
  if (stage === "limit") {
    const count = o.scenario === "limit" ? o.requests : 85;
    await next(
      "This rider has a fresh quota of 60 location requests per minute. Watch the server responses.",
    );
    const results = await Promise.all(
      Array.from({ length: count }, () =>
        c.request(
          "riders.location",
          "POST",
          "/api/riders/" + r.id + "/location",
          { actor: r, body: center, reject: { 429: ["RATE_LIMITED"] } },
        ),
      ),
    );
    const rejected = results.filter((a) => a.status === 429);
    d.burst = {
      sent: results.length,
      allowed: results.filter((a) => a.status === 200).length,
      blocked: rejected.length,
      retrySeconds: rejected[0] ? Number(rejected[0].retry) : null,
    };
    verify(
      rejected.length === Math.max(0, count - 60) &&
        rejected.every((a) => Number(a.retry) > 0),
    );
    d.resetAt = rejected.length
      ? Date.now() + Number(rejected[0].retry) * 1000
      : undefined;
    return pass(
      count -
        rejected.length +
        " accepted · " +
        rejected.length +
        " limited" +
        (rejected.length ? " with Retry-After" : " · quota not exceeded"),
    );
  }
  if (stage === "fleet") {
    const muted = new Set<number>();
    let tick = 0,
      last = 0;
    const moving = async () => {
      await Promise.all(
        rs.map((actor, i) => {
          if (muted.has(i)) return;
          const angle = i * 2.4 + tick * 0.09,
            km = 0.05 + (1.9 * i) / rs.length;
          return c.ping(
            actor,
            center.lat + (Math.sin(angle) * km) / 111,
            center.lng + (Math.cos(angle) * km) / 98,
          );
        }),
      );
      tick++;
      last = Date.now();
    };
    await moving();
    const initial = await l.places.nearest(center, {
      limit: null,
      radiusKm: o.radius,
    });
    verify(
      initial[0]?.riderId === r.id &&
        initial.every(
          (v, i) => !i || v.distanceKm >= initial[i - 1].distanceKm,
        ),
    );
    l.note(
      "Redis returned " +
        initial.length +
        " nearby riders in distance order. Rider 1 will stop sending pings.",
    );
    d.fleet = {
      rider: r.id,
      nearby: initial.length,
      nearestKm: initial[0].distanceKm,
    };
    muted.add(0);
    d.silentSince = Date.now();
    d.radius = o.radius;
    const start = Date.now();
    while (Date.now() - start < (manual ? 120000 : 61500)) {
      const cmd = manual ? await l.command() : null;
      if (cmd?.rider !== undefined && rs[cmd.rider]) {
        if (cmd.action === "disconnect") muted.add(cmd.rider);
        if (cmd.action === "reconnect") {
          muted.delete(cmd.rider);
          await ping(rs[cmd.rider], cmd.rider / 100);
        }
      }
      d.muted = [...muted];
      if (Date.now() - last >= 5000) await moving();
      if (Date.now() - start > 60500 && muted.has(0) && !d.offline) {
        verify(
          !(await l.places.isOnline(r.id)) &&
            !(await l.places.nearest(center, { limit: null })).some(
              (a) => a.riderId === r.id,
            ),
        );
        d.offline = true;
        d.excludedAfterMs = Date.now() - start;
        l.note("Rider 1 is offline and excluded from GEOSEARCH.");
      }
      await l.wait(300);
    }
    await ping(r);
    verify(await l.places.isOnline(r.id));
    d.reconnected = true;
    await next("Rider 1 has reconnected. Redis confirms presence again.");
    return d.offline
      ? pass(
          "GEOSEARCH sorted by distance · silent rider excluded · reconnected",
        )
      : {
          status: "skipped",
          detail:
            "Movement recorded. Silence test interrupted by manual controls.",
        };
  }
  if (stage === "surge") {
    const p = policy.surge!,
      expanded = Math.min(50, radius * p.multiplier);
    const count = Math.max(2, p.minReady);
    if (count > 12 || p.minWaitSeconds > 60 || expanded - radius < 0.12)
      return {
        status: "skipped",
        detail: "Configured surge thresholds exceed the lab limits",
      };
    const km = (radius + expanded) / 2;
    const send = () => c.ping(r, center.lat + km / 111.195, center.lng);
    await send();
    Object.assign(d, {
      radius,
      expanded,
      threshold: p.minWaitSeconds,
      demand: count,
    });
    verify((await l.places.nearest(center)).length === 0);
    await Promise.all(Array.from({ length: count }, () => ready()));
    l.note(
      "All kitchens are waiting. The only rider is outside the normal radius.",
    );
    const start = Date.now();
    let last = start;
    const offer = await until(
      async () => {
        l.signal.throwIfAborted();
        if (Date.now() - last >= 5000) {
          await send();
          last = Date.now();
        }
        return (await c.offers(r))[0];
      },
      (p.minWaitSeconds + 40) * 1000,
      "expanded radius",
    );
    const row = await l.db.dispatchOffer.findUniqueOrThrow({
      where: { id: offer.offer_id },
      include: {
        order: { include: { history: { where: { status: "READY" } } } },
      },
    });
    const age =
      (row.expiresAt.getTime() -
        30000 -
        row.order.history[0].createdAt.getTime()) /
      1000;
    d.surge = { distanceKm: km, waitSeconds: age };
    verify(age >= p.minWaitSeconds);
    await c.accept(r, offer);
    return pass(
      "Rider outside " +
        radius +
        " km assigned after " +
        age.toFixed(1) +
        " s · expanded radius " +
        expanded.toFixed(1) +
        " km",
    );
  }
  if (stage === "batch") {
    const a = { ...center, lat: center.lat + 0.0002 },
      b = { ...center, lat: center.lat + o.offset / 111 };
    const drop1 = { ...center, lng: center.lng + 0.009 },
      drop2 = { ...center, lng: center.lng + 0.013 };
    const pos = { lat: center.lat + 0.001, lng: center.lng + 0.001 };
    await l.db.$transaction([
      l.db.customer.update({ where: { id: customer.id }, data: drop1 }),
      l.db.customer.update({ where: { id: other.id }, data: drop2 }),
      l.db.restaurant.update({ where: { id: second.id }, data: b }),
    ]);
    const score = scoreBatch(
      pos,
      { restaurant: a, customer: drop1, status: "READY" },
      { restaurant: b, customer: drop2 },
      policy.batch!,
    );
    Object.assign(d, {
      score,
      stops: [a, b, drop1, drop2],
      policy: policy.batch,
    });
    await ping(r);
    const one = await ready();
    await c.accept(r, await find(one, r));
    await next(
      "One delivery is assigned. The second pickup must fit both distance and delay limits.",
    );
    const two = await ready(other, second);
    if (!score.compatible) {
      await until(
        async () => {
          l.signal.throwIfAborted();
          return (await l.db.order.findUniqueOrThrow({ where: { id: two } }))
            .dispatchCycle > 0
            ? true
            : undefined;
        },
        10000,
        "incompatible decision",
      );
      verify(!(await l.db.dispatchOffer.count({ where: { orderId: two } })));
      return pass(
        "Incompatible route · no second offer · " +
          score.anchorDelaySeconds +
          " s modeled delay",
      );
    }
    const added = await c.accept(r, await find(two, r));
    verify(added.assignment?.batch_anchor_order_id === one);
    await next(
      "Both orders share this rider. Pickups and drop-offs must follow the route.",
      2300,
    );
    for (const status of ["PICKED_UP", "DELIVERED"])
      for (const id of [one, two]) await c.transition(id, r, status);
    return pass(
      "Two orders delivered on one route · " +
        score.addedMeters +
        " m additional travel",
    );
  }
  if (stage === "dispatch" || stage === "expiry") {
    await Promise.all(rs.map(ping));
    const id = await ready();
    d.radius = radius;
    const origin = await l.db.restaurant.findUniqueOrThrow({
      where: { id: kitchen.id },
      select: { lat: true, lng: true },
    });
    const near = await l.places.nearest(origin);
    verify(near[0]?.riderId === r.id);
    d.ranking = near.map(({ riderId, distanceKm }) => ({
      riderId,
      distanceKm,
    }));
    const first = await find(id, r);
    let offer: Offer = first,
      actor = r;
    const deadline = Date.parse((await c.deadline(r, first))!);
    d.deadline = deadline;
    await next(
      "The closest rider has a 30-second offer. Only the server decides when it expires.",
    );
    let choice = stage === "expiry" ? "ignore" : "assign";
    if (manual)
      while (Date.now() < deadline) {
        const cmd = await l.command();
        if (
          cmd &&
          ["assign", "ignore", "decline", "disconnect"].includes(cmd.action)
        ) {
          choice = cmd.action;
          break;
        }
        await l.wait(200);
        choice = "ignore";
      }
    d.responded = true;
    if (choice === "decline")
      await c.request(
        "riders.decline",
        "POST",
        "/api/riders/" + r.id + "/offers/" + first.offer_id + "/decline",
        { actor: r },
      );
    else if (choice !== "assign") {
      await l.wait(Math.max(0, deadline - Date.now() + 250));
      const late = await c.accept(r, first, {
        409: ["OFFER_EXPIRED", "OFFER_CLOSED"],
      });
      d.late = { status: late.status, afterMs: Date.now() - deadline };
      verify(late.status === 409);
      l.note(
        "The original offer is closed. The late request received HTTP 409.",
      );
    }
    if (choice !== "assign") {
      actor = rs[1];
      offer = await find(id, actor);
      verify(offer.offer_id !== first.offer_id);
    }
    d.deadline = undefined;
    const accepts = await Promise.all(
      Array.from({ length: 12 }, () => c.accept(actor, offer)),
    );
    verify(
      accepts.every((a) => a.assignment?.assignment_id) &&
        new Set(accepts.map((a) => a.assignment?.assignment_id)).size === 1 &&
        (await l.db.assignment.count({ where: { orderId: id } })) === 1,
    );
    d.dispatch = {
      attempts: accepts.length,
      assignments: new Set(accepts.map((a) => a.assignment?.assignment_id))
        .size,
      rider: actor.id,
      choice,
    };
    await next(
      "The rider accepted 12 times at once. All replies point to the same assignment.",
    );
    await c.transition(id, actor, "PICKED_UP");
    await l.wait(1100);
    await c.transition(id, actor, "DELIVERED");
    return pass(
      (choice === "assign" ? "Nearest rider" : "Replacement rider") +
        " · 12 accepts · 1 database assignment",
    );
  }
  const idempotency = key();
  const n = stage === "engine" ? o.requests : 1;
  const attempts = await Promise.all(
    Array.from({ length: n }, () =>
      c.create(customer, kitchen, idempotency, item),
    ),
  );
  const { id, total } = attempts[0];
  verify(
    attempts.every((a) => a.id === id) &&
      (await l.db.order.count({ where: { customerId: customer.id } })) === 1,
  );
  d.checkout = {
    id,
    total,
    item: item.name,
    quantity: item.quantity,
    attempts: n,
  };
  if (stage === "payment") {
    const checks: { kind: string; status: number; code: string }[] = [];
    const payment = {
      checks,
      submitted: 0,
      accepted: 0,
      duplicates: 0,
      recorded: null as number | null,
    };
    d.payment = payment;
    const send = (kind: string) => {
      const timestamp =
        Math.floor(Date.now() / 1000) - (kind === "stale" ? 360 : 0);
      const raw = JSON.stringify({
        id: "lab-" + id,
        type: "payment.succeeded",
        data: { order_id: id, amount: kind === "amount" ? total + 1 : total },
      });
      const mac = createHmac("sha256", l.config.PAYMENT_WEBHOOK_SECRET)
        .update(timestamp + "." + raw)
        .digest("hex");
      return c.request("webhook." + kind, "POST", "/api/payments/webhook", {
        raw: raw + (kind === "modified" ? " " : ""),
        headers: {
          "X-Signature":
            "t=" +
            timestamp +
            ",v1=" +
            (kind === "forged" ? "0".repeat(64) : mac),
        },
        reject: {
          401: ["INVALID_SIGNATURE", "INVALID_TIMESTAMP"],
          409: ["AMOUNT_MISMATCH", "EVENT_REPLAY"],
        },
      });
    };
    for (const [kind, expected] of Object.entries({
      forged: "INVALID_SIGNATURE",
      modified: "INVALID_SIGNATURE",
      stale: "INVALID_TIMESTAMP",
      amount: "AMOUNT_MISMATCH",
    })) {
      const a = await send(kind);
      checks.push({ kind, status: a.status, code: a.code });
      verify(a.code === expected);
      await next(
        (
          {
            forged:
              "The server rejected a payment notice signed with a false signature.",
            modified:
              "One extra space changed the signed message. The server detected the change.",
            stale:
              "The notice was six minutes old, beyond the five-minute limit.",
            amount:
              "The notice claimed one paisa more than the order total. The server rejected it.",
          } as Record<string, string>
        )[kind],
      );
    }
    const race = await Promise.all(
      Array.from({ length: 8 }, () => send("replay")),
    );
    payment.submitted = race.length;
    payment.accepted = race.filter((a) => a.status === 200).length;
    payment.duplicates = race.filter((a) => a.code === "EVENT_REPLAY").length;
    payment.recorded = await l.db.paymentEvent.count({
      where: { payment: { orderId: id } },
    });
    verify(
      race.filter((a) => a.status === 200).length === 1 &&
        race.filter((a) => a.code === "EVENT_REPLAY").length === 7,
    );
    verify(payment.recorded === 1);
    return pass(
      "1 payment recorded. The server rejected all four invalid notices and ignored seven duplicate copies of the valid notice.",
    );
  }
  if (stage === "support") {
    const res = await c.request("support.ask", "POST", "/api/support/ask", {
      actor: customer,
      body: { order_id: id, question: o.question },
    });
    const body = res.body as {
      answer: string;
      mode: string;
      demo_details?: { tools: string[] };
      evidence: unknown;
    };
    d.support = {
      question: o.question,
      answer: body.answer,
      mode: body.mode,
      tools: body.demo_details,
      evidence: body.evidence,
    };
    verify(body.answer && body.evidence);
    return body.mode === "native" && body.demo_details?.tools.length
      ? pass("Native support tools returned order evidence")
      : {
          status: "skipped",
          detail:
            "Order records answered the question. Native tool calling was not verified.",
        };
  }
  return engine(l, id, total, idempotency);
}

async function engine(l: Lab, id: string, total: number, idempotency: string) {
  const c = l.client,
    [customer, other] = l.actors.customers,
    [kitchen] = l.actors.restaurants,
    [r] = l.actors.riders;
  const d = l.state.details,
    manual = l.job.options.manual && l.job.options.scenario === "engine";
  d.distinct = 1;
  l.note(
    l.job.options.requests +
      " requests with one key returned the same order. PostgreSQL contains one row.",
  );
  await l.wait(1600);
  const conflict = await c.request("orders.conflict", "POST", "/api/orders", {
    actor: customer,
    headers: { "Idempotency-Key": idempotency },
    body: { restaurant_id: kitchen.id, items: [{ ...item, quantity: 2 }] },
    reject: { 409: ["IDEMPOTENCY_CONFLICT"] },
  });
  const denied = await c.request("orders.private", "GET", "/api/orders/" + id, {
    actor: other,
    reject: { 403: ["FORBIDDEN"] },
  });
  verify(conflict.status === 409 && denied.status === 403);
  const unpaid = await c.transition(id, kitchen, "ACCEPTED", {
    409: ["PAYMENT_REQUIRED"],
  });
  d.guards = {
    conflict: conflict.status,
    denied: denied.status,
    unpaid: unpaid.status,
  };
  verify(unpaid.status === 409);
  l.note(
    "Changed payload rejected with 409. Another customer received 403. The kitchen cannot accept an unpaid order.",
  );
  await l.wait(1800);
  const stop = new AbortController(),
    signal = AbortSignal.any([stop.signal, l.signal]);
  let streamError = false;
  const tracking = track(l, id, customer.token, signal).catch(() => {
    if (!signal.aborted) streamError = true;
  });
  const actions = ["pay", "accept", "ready", "assign", "pickup", "deliver"];
  const started = Date.now();
  let last = 0;
  try {
    while (Date.now() - started < 180000) {
      if (Date.now() - last >= 5000) {
        await c.ping(r, center.lat + 0.005, center.lng);
        last = Date.now();
      }
      const action = manual ? (await l.command())?.action : actions.shift();
      if (!action) {
        await l.wait(300);
        continue;
      }
      if (action === "assign") {
        const offer = manual
          ? (await c.offers(r))[0]
          : await until(
              async () => {
                l.signal.throwIfAborted();
                return (await c.offers(r))[0];
              },
              10000,
              "offer",
            );
        if (!offer) {
          l.note("No open offer yet. Check that the order is READY.");
          continue;
        }
        await c.accept(r, offer);
        l.note("Rider accepted the offer.");
        await l.wait(900);
        await c.ping(r, center.lat + 0.002, center.lng);
      } else if (action === "pay") {
        const order = await l.db.order.findUniqueOrThrow({
          where: { id },
          include: { payment: true },
        });
        if (order.payment?.succeededAt || order.status !== "PLACED") {
          l.note("Payment unavailable for this order.");
          continue;
        }
        await c.pay(id, total);
        l.note("The signed payment succeeded.");
      } else {
        const statuses: Record<string, string> = {
          accept: "ACCEPTED",
          ready: "READY",
          pickup: "PICKED_UP",
          deliver: "DELIVERED",
          cancel: "CANCELLED",
        };
        if (!statuses[action]) continue;
        const resp = await c.transition(
          id,
          ["accept", "ready", "cancel"].includes(action) ? kitchen : r,
          statuses[action],
          {
            403: ["FORBIDDEN"],
            409: ["INVALID_TRANSITION", "PAYMENT_REQUIRED"],
          },
        );
        if (!manual) verify(resp.status === 200);
        const label: Record<string, string> = {
          accept: "Restaurant acceptance",
          ready: "Kitchen ready",
          pickup: "Rider pickup",
          deliver: "Delivery",
          cancel: "Cancellation",
        };
        const reasons: Record<string, string> = {
          PAYMENT_REQUIRED: "The restaurant must wait for payment.",
          FORBIDDEN: "This rider does not have the order.",
          INVALID_TRANSITION:
            "The current order status does not allow that step.",
        };
        l.note(
          label[action] +
            (resp.status === 200
              ? " confirmed."
              : " blocked. " + (reasons[resp.code] ?? resp.code)),
        );
        if (resp.status === 200 && action === "cancel")
          return pass("Cancellation recorded. The order is terminal.");
      }
      await l.wait(
        manual ? 400 : l.job.options.scenario === "tour" ? 3500 : 1700,
      );
      const order = await l.db.order.findUniqueOrThrow({ where: { id } });
      if (order.status === "DELIVERED") {
        const frames = d.frames as {
          event: string;
          status: string;
          eta?: number;
        }[];
        // The outbox may relay the final event after the HTTP acknowledgement.
        await until(
          async () => {
            l.signal.throwIfAborted();
            return frames?.some((f) => f.status === "DELIVERED")
              ? true
              : undefined;
          },
          6000,
          "delivery SSE",
        );
        verify(
          !streamError &&
            frames.some((f) => f.event === "snapshot") &&
            frames.some((f) => f.status === "DELIVERED") &&
            frames.some((f) => f.event === "location") &&
            frames.some((f) => typeof f.eta === "number" && f.eta > 0),
        );
        return pass(
          "Ownership, checkout retry, payment gate, delivery and live SSE with ETA verified",
        );
      }
    }
    return {
      status: "skipped",
      detail: "Interactive session reached its three-minute limit.",
    };
  } finally {
    stop.abort();
    await tracking;
  }
}
