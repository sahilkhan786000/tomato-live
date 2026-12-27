import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { arch, cpus, platform, release, totalmem } from "node:os";

import { auditSimulation } from "./simulator-audit.js";
import {
  SimClient,
  center,
  randomSource,
  until,
  type Actor,
  type Actors,
  type Offer,
} from "./simulator-client.js";

export type Tuning = {
  mode: "load" | "adversarial";
  orders: number;
  riders: number;
  restaurants: number;
  customers: number;
  concurrency: number;
  seed: number;
  arrivalSeconds: number;
  drainSeconds: number;
  pingSeconds: number;
  offerPollSeconds: number;
};
export async function runSimulation(
  tuning: Tuning,
  target: URL,
  secret: string,
  databaseUrl: string,
  hooks?: {
    signal: AbortSignal;
    initialized: (actors: Actors, client: SimClient) => Promise<void>;
  },
) {
  const mode = tuning.mode;
  const wait = async (ms: number) => {
    await sleep(ms, undefined, { signal: hooks?.signal });
  };
  const client = new SimClient(
    target,
    tuning.concurrency,
    secret,
    hooks?.signal,
  );
  const runId = randomUUID();
  const random = randomSource(tuning.seed);
  const generated = new Map<
    string,
    { index: number; at: number; ready?: number; finished?: number }
  >();
  const flowErrors: string[] = [];
  const adversarialChecks: Record<string, unknown> = {};
  const expirations = { 409: ["OFFER_EXPIRED", "OFFER_CLOSED"] };
  type Delivery = { id: string; due: number; after?: string };
  const offerConflicts = { 409: [...expirations[409], "BATCH_ROUTE_CHANGED"] };
  const stop = new AbortController();
  let started = 0,
    fleet: Actors | undefined,
    runError: string | undefined;
  let generationFinished = 0;

  const lunches = [
    { name: "Rice bowl", price: 24900 },
    { name: "Veg wrap", price: 18900 },
    { name: "Dal and rice", price: 22900 },
    { name: "Thali", price: 31900 },
  ];
  function describeError(error: unknown) {
    return error instanceof Error ? error.message : "Unknown simulator failure";
  }

  async function submit(
    index: number,
    customer: Actor,
    restaurant: Actor,
    meal: number,
    quantity: number,
    prepareMs: number,
    beforeReady?: (id: string) => Promise<void>,
  ) {
    const item = lunches[meal];
    const order = await client.create(
      customer,
      restaurant,
      `sim-${runId}-${index}`,
      { name: item.name, quantity, unit_price: item.price },
    );
    generated.set(order.id, { index, at: performance.now() - started });
    await client.pay(order.id, order.total);
    if (beforeReady) await beforeReady(order.id);
    else await client.transition(order.id, restaurant, "ACCEPTED");
    await wait(prepareMs);
    await client.transition(order.id, restaurant, "READY");
    generated.get(order.id)!.ready = performance.now() - started;
    return order.id;
  }

  function startPings(actors: Actors, active: Map<string, Delivery[]>) {
    const locations = actors.riders.map((rider) => ({
      rider,
      phase: random() * 2 * Math.PI,
      radius: 0.003 + random() * 0.013,
      step: 0.2 + random() * 0.3,
    }));
    let tick = 0;
    async function beat() {
      await Promise.all(
        locations.map(async ({ rider, phase, radius, step }) => {
          const progress = active.get(rider.id)?.length ? 0.45 : 1;
          const lat =
            center.lat + Math.sin(phase + tick * step) * radius * progress;
          const lng =
            center.lng + Math.cos(phase + tick * step) * radius * progress;
          try {
            await client.ping(rider, lat, lng);
          } catch (error) {
            flowErrors.push(describeError(error));
          }
        }),
      );
      tick++;
    }
    return {
      beat,
      run: async () => {
        const interval = tuning.pingSeconds * 1000;
        let next = performance.now() + interval;
        while (!stop.signal.aborted && !hooks?.signal.aborted) {
          await sleep(Math.max(0, next - performance.now()), undefined, {
            signal: stop.signal,
          }).catch(() => undefined);
          if (!stop.signal.aborted) await beat();
          next += interval;
          if (next < performance.now()) next = performance.now() + interval;
        }
      },
    };
  }

  async function load(actors: Actors) {
    const active = new Map<string, Delivery[]>();
    const pings = startPings(actors, active);
    await pings.beat();
    const schedule = Array.from({ length: tuning.orders }, (_, index) => ({
      customer:
        actors.customers[Math.floor(random() * actors.customers.length)],
      restaurant:
        actors.restaurants[Math.floor(random() * actors.restaurants.length)],
      meal: Math.floor(random() * lunches.length),
      quantity: 1 + Math.floor(random() * 3),
      prepareMs: 2500 + Math.floor(random() * 6500),
      driveMs: 14000 + Math.floor(random() * 14000),
      at:
        (index * tuning.arrivalSeconds * 1000) / Math.max(1, tuning.orders - 1),
    }));
    started = performance.now();
    const deliveries = actors.riders.map(async (rider, index) => {
      const carrying: Delivery[] = [];
      active.set(rider.id, carrying);
      await sleep(
        (index * tuning.offerPollSeconds * 1000) / actors.riders.length,
      );
      while (!stop.signal.aborted && !hooks?.signal.aborted) {
        const loopStart = performance.now();
        for (const delivery of carrying.filter(
          (item) =>
            item.due <= loopStart &&
            !carrying.some((held) => held.id === item.after),
        )) {
          try {
            await client.transition(delivery.id, rider, "DELIVERED");
            const order = generated.get(delivery.id);
            if (order) order.finished = performance.now() - started;
          } catch (error) {
            flowErrors.push(describeError(error));
          }
          carrying.splice(carrying.indexOf(delivery), 1);
        }
        try {
          const offers = await client.offers(rider);
          for (const offer of offers) {
            const entry = generated.get(offer.order_id);
            if (!entry || carrying.length >= rider.capacity) continue;
            const acceptance = await client.accept(
              rider,
              offer,
              offerConflicts,
            );
            if (acceptance.status !== 200) continue;
            await client.transition(offer.order_id, rider, "PICKED_UP");
            carrying.push({
              id: offer.order_id,
              due: performance.now() + schedule[entry.index].driveMs,
              after: acceptance.assignment?.batch_anchor_order_id,
            });
          }
        } catch (error) {
          flowErrors.push(describeError(error));
        }
        await sleep(
          Math.max(
            0,
            tuning.offerPollSeconds * 1000 - (performance.now() - loopStart),
          ),
          undefined,
          { signal: stop.signal },
        ).catch(() => undefined);
      }
    });
    const keepPinging = pings.run();
    try {
      await Promise.all(
        schedule.map(async (spec, index) => {
          await wait(Math.max(0, started + spec.at - performance.now()));
          try {
            await submit(
              index,
              spec.customer,
              spec.restaurant,
              spec.meal,
              spec.quantity,
              spec.prepareMs,
            );
          } catch (error) {
            flowErrors.push(describeError(error));
          }
        }),
      );
      generationFinished = performance.now() - started;
      const deadline = performance.now() + tuning.drainSeconds * 1000;
      while (
        !hooks?.signal.aborted &&
        performance.now() < deadline &&
        [...generated.values()].filter((row) => row.finished !== undefined)
          .length < tuning.orders
      )
        await sleep(250);
    } finally {
      stop.abort();
      await Promise.all([...deliveries, keepPinging]);
    }
  }

  async function adversarial(actors: Actors) {
    const [rider] = actors.riders;
    const [kitchen] = actors.restaurants;
    const pings = startPings(actors, new Map());
    await pings.beat();
    const keepPinging = pings.run();
    started = performance.now();
    const findOffer = (id: string, exclude?: string) =>
      until(
        async () =>
          (await client.offers(rider)).find(
            (o) => o.order_id === id && o.offer_id !== exclude,
          ),
        45000,
        "offer for " + id,
      );
    async function finish(offer: Offer, race = false) {
      await client.transition(offer.order_id, rider, "PICKED_UP");
      if (race) {
        const responses = await Promise.all(
          Array.from({ length: 8 }, () =>
            client.transition(offer.order_id, rider, "DELIVERED", {
              403: ["FORBIDDEN"],
              409: ["INVALID_TRANSITION"],
            }),
          ),
        );
        if (
          responses.filter((response) => response.status === 200).length !== 1
        )
          throw new Error("Delivery race had an invalid number of winners");
        adversarialChecks.duplicateDelivery = {
          attempts: 8,
          successfulTransitions: 1,
        };
      } else await client.transition(offer.order_id, rider, "DELIVERED");
      generated.get(offer.order_id)!.finished = performance.now() - started;
    }
    try {
      const late = await submit(0, actors.customers[0], kitchen, 0, 1, 0);
      const expired = await findOffer(late);
      const actualDeadline = await client.deadline(rider, expired);
      if (!actualDeadline) throw new Error("No server offer deadline");
      await wait(Math.max(0, Date.parse(actualDeadline) - Date.now() + 250));
      const tooLate = await client.accept(rider, expired, expirations);
      if (tooLate.status !== 409)
        throw new Error("Late acceptance unexpectedly succeeded");
      adversarialChecks.lateAcceptance = {
        status: tooLate.status,
        code: tooLate.code,
        millisecondsAfterDeadline: Date.now() - Date.parse(actualDeadline),
      };
      const replacement = await findOffer(late, expired.offer_id);
      const first = await client.accept(rider, replacement);
      if (!first.assignment)
        throw new Error("Replacement offer did not assign");
      const contenders = await Promise.all(
        [1, 2, 3].map((index) =>
          submit(
            index,
            actors.customers[index % actors.customers.length],
            kitchen,
            index,
            1,
            0,
            index === 1
              ? async (id) => {
                  const results = await Promise.all(
                    Array.from({ length: 8 }, () =>
                      client.transition(id, kitchen, "ACCEPTED", {
                        409: ["INVALID_TRANSITION"],
                      }),
                    ),
                  );
                  if (
                    results.filter((result) => result.status === 200).length !==
                    1
                  )
                    throw new Error(
                      "Acceptance state race had an invalid number of winners",
                    );
                  adversarialChecks.conflictingRestaurantTransitions = {
                    attempts: 8,
                    successfulTransitions: 1,
                  };
                }
              : undefined,
          ),
        ),
      );
      generationFinished = performance.now() - started;
      const second = await until(
        async () =>
          (await client.offers(rider)).find((o) =>
            contenders.includes(o.order_id),
          ),
        45000,
        "second assignment opportunity",
      );
      const duplicate = await Promise.all(
        Array.from({ length: 12 }, () => client.accept(rider, second)),
      );
      const distinct = new Set(
        duplicate.map((response) => response.assignment?.assignment_id),
      );
      if (distinct.size !== 1 || distinct.has(undefined))
        throw new Error(
          "Duplicate acceptance created inconsistent assignments",
        );
      adversarialChecks.duplicateOfferAcceptance = {
        attempts: 12,
        distinctAssignments: distinct.size,
      };
      let checks = 0;
      // Drive contention by preparing three eligible orders while one slot is occupied.
      // Once both slots are confirmed, no further actionable offer can be obtained.
      for (let i = 0; i < 8; i++) {
        const listed = await client.offers(rider);
        if (listed.length)
          throw new Error("Rider at confirmed capacity received another offer");
        checks++;
        await wait(500);
      }
      const replay = await client.accept(rider, second);
      if (
        replay.assignment?.assignment_id !==
        duplicate[0].assignment?.assignment_id
      )
        throw new Error("Full rider replay changed assignment");
      adversarialChecks.capacityContention = {
        readyContenders: 3,
        actionableExtraOffers: 0,
        fullRiderPolls: checks,
        replayPreservedAssignment: true,
      };
      if (duplicate[0].assignment?.batch_anchor_order_id === late) {
        await finish(replacement, true);
        await finish(second);
      } else await Promise.all([finish(replacement, true), finish(second)]);
      // The worker may offer either remaining order first. A pending offer
      // reserves the only available route, so never wait on submission order.
      const remaining = new Set(
        contenders.filter((id) => id !== second.order_id),
      );
      while (remaining.size) {
        const offer = await until(
          async () =>
            (await client.offers(rider)).find((f) => remaining.has(f.order_id)),
          45000,
          "remaining contender",
        );
        await client.accept(rider, offer);
        await finish(offer);
        remaining.delete(offer.order_id);
      }
    } finally {
      stop.abort();
      await keepPinging;
    }
  }

  const beganAt = new Date().toISOString();
  const eventLoopGaps: { observedAt: string; intervalMs: number }[] = [];
  let previousTick = performance.now();
  const monitor = setInterval(() => {
    const tick = performance.now();
    if (tick - previousTick > 5000) {
      eventLoopGaps.push({
        observedAt: new Date().toISOString(),
        intervalMs: Math.round(tick - previousTick),
      });
    }
    previousTick = tick;
  }, 1000);
  monitor.unref();
  try {
    fleet = await client.initialize(
      tuning.riders,
      tuning.restaurants,
      tuning.customers,
    );
    await hooks?.initialized(fleet, client);
    if (mode === "adversarial") await adversarial(fleet);
    else await load(fleet);
  } catch (error) {
    runError = describeError(error);
    stop.abort();
  } finally {
    clearInterval(monitor);
  }
  const ids = [...generated.keys()];
  let audit: Awaited<ReturnType<typeof auditSimulation>> | null = null;
  let auditError: string | undefined;
  try {
    audit = await auditSimulation(
      databaseUrl,
      ids,
      fleet?.riders.map((r) => r.id) ?? [],
    );
  } catch (error) {
    auditError = error instanceof Error ? error.name : "Unknown audit error";
  }
  const api = client.metrics();
  const report = {
    beganAt,
    endedAt: new Date().toISOString(),
    environment: {
      os: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      logicalProcessors: cpus().length,
      totalMemoryBytes: totalmem(),
      node: process.version,
    },
    target: target.origin,
    configuration: tuning,
    eventLoopGaps,
    api,
    runError,
    flowErrors: flowErrors.slice(0, 20),
    flowErrorCount: flowErrors.length,
    lifecycle: {
      creationWindowSeconds: ids.length
        ? Number(
            (
              Math.max(...[...generated.values()].map((row) => row.at)) / 1000
            ).toFixed(3),
          )
        : null,
      readyPipelineSeconds: generationFinished
        ? Number((generationFinished / 1000).toFixed(3))
        : null,
      generated: ids.length,
      ready: [...generated.values()].filter((row) => row.ready !== undefined)
        .length,
      generatedWithin120Seconds: [...generated.values()].filter(
        (row) => row.at <= 120000,
      ).length,
      deliveredWithin120Seconds: [...generated.values()].filter(
        (row) => row.finished !== undefined && row.finished <= 120000,
      ).length,
      deliveredByClient: [...generated.values()].filter(
        (row) => row.finished !== undefined,
      ).length,
      lastDeliverySeconds: [...generated.values()].some(
        (row) => row.finished !== undefined,
      )
        ? Number(
            (
              Math.max(
                ...[...generated.values()].flatMap((row) =>
                  row.finished === undefined ? [] : [row.finished],
                ),
              ) / 1000
            ).toFixed(3),
          )
        : null,
      assignmentSuccessPercent:
        audit && ids.length
          ? Number(((audit.assigned / ids.length) * 100).toFixed(2))
          : null,
    },
    adversarialChecks,
    audit,
    auditError,
  };
  const failed = Boolean(
    runError ||
    eventLoopGaps.length ||
    flowErrors.length ||
    api.unexpectedFailures ||
    !audit ||
    audit.found !== ids.length ||
    audit.paid !== ids.length ||
    audit.historical.checkedRiders !== tuning.riders ||
    audit.duplicateAssignmentOrders ||
    audit.invalidBatchLinks ||
    Object.values(audit.global).some(Boolean) ||
    audit.historical.overCapacityRiders ||
    audit.historical.negativeIntervalRiders ||
    audit.historical.invalidIntervals ||
    audit.negativeDispatchSamples ||
    report.lifecycle.generated !== tuning.orders ||
    audit.delivered !== tuning.orders ||
    (mode === "load" &&
      tuning.orders === 300 &&
      report.lifecycle.generatedWithin120Seconds !== 300),
  );
  return { report, failed };
}
