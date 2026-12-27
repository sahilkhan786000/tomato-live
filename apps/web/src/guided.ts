import {
  api,
  ApiError,
  followOrder,
  type Actor,
  type Demo,
  type Order,
  type Operations,
  type Point,
  type SupportReply,
  type Tracking,
  type Workspace,
} from "./api.js";

export const demoItem = { name: "Lunch bowl", quantity: 1, unit_price: 25000 };

export const scenes = [
  {
    role: "customer",
    focus: "new-order",
    id: "initialize",
    title: "Prepare the workspace",
    before: [
      "Hey, glad you’re here! Shall we order some lunch?",
      "I’ll handle the clicks. You can pause me whenever you like.",
    ],
    after: [
      "Three simulated riders have just shared their locations.",
      "We’ll see who gets the delivery once the food is ready.",
    ],
  },
  {
    role: "customer",
    focus: "new-order",
    id: "checkout",
    title: "Place the order",
    before: [
      "A lunch bowl sounds good. See the total below the form?",
      "Ever hit Place order twice because the page seemed stuck? Let’s try it.",
    ],
    after: [
      "Just one order. See that number? We got it back both times.",
      "The kitchen will only make one bowl, even if we retry.",
    ],
  },
  {
    role: "customer",
    focus: "order-tracking",
    id: "payment",
    title: "Verify payment",
    before: [
      "What’s missing? Look under the map. We still need to pay.",
      "I’ll use a test payment here. Keep an eye on that label.",
    ],
    after: [
      "Now the order says Paid. The server checked the payment signature and amount.",
      "The restaurant can accept this order now.",
    ],
  },
  {
    role: "restaurant",
    focus: "kitchen-orders",
    id: "acceptOrder",
    title: "Accept the paid order",
    before: [
      "Let’s peek into the kitchen. Recognize our order number?",
      "Let’s accept it and see what changes.",
    ],
    after: [
      "There we go. Accepted means the kitchen’s working on our lunch.",
      "The rider will get an offer once the food is ready.",
    ],
  },
  {
    role: "restaurant",
    focus: "kitchen-orders",
    id: "ready",
    title: "Prepare the food",
    before: [
      "Let’s skip ahead a bit. Our lunch is packed and ready to go.",
      "We’ll mark it ready so the system can look for a rider.",
    ],
    after: ["So, who’s picking it up?"],
  },
  {
    role: "operations",
    focus: "fleet-map",
    id: "dispatch",
    title: "Dispatch an eligible rider",
    before: ["Here’s Operations. See those three riders on the map?"],
    after: ["The closest rider with a free slot gets the first offer."],
  },
  {
    role: "rider",
    focus: "rider-offers",
    id: "acceptOffer",
    title: "Accept the rider offer",
    before: ["See that timer? Each rider gets thirty seconds to say yes."],
    after: [
      "We’ve got a rider! See how the load went up to one out of two?",
      "The server reserves that slot and prevents a second rider from taking this order.",
    ],
  },
  {
    role: "rider",
    focus: "rider-map",
    id: "pickup",
    title: "Arrive and pick up",
    before: [
      "Let’s ride along to the kitchen.",
      "When the kitchen hands over the bag, the rider confirms pickup.",
    ],
    after: [
      "The order is now marked Picked Up.",
      "From here, the delivery estimate uses the distance left to the customer.",
    ],
  },
  {
    role: "customer",
    focus: "order-tracking",
    id: "track",
    title: "Follow the rider live",
    before: [
      "Now imagine you’re waiting at home. Where’s lunch?",
      "Watch the travel time above the map as the rider moves closer.",
    ],
    after: [
      "Did you see the estimate change? Each new position lets us calculate it again.",
      "The updates arrive automatically, so the customer can keep this page open.",
    ],
  },
  {
    role: "customer",
    focus: "order-support",
    id: "support",
    title: "Ask about the order",
    before: [
      "Suppose you’re waiting for lunch. You might ask, “Where is my order?”",
      "Let’s send that question to order support.",
    ],
    after: [
      "Here’s the reply. I’ll give you a moment to read it.",
      "Support checks this customer’s order records before answering. The label shows how it answered.",
    ],
  },
  {
    role: "rider",
    focus: "rider-assignments",
    id: "deliver",
    title: "Complete the delivery",
    before: [
      "We’re back on the rider’s screen for the last stop.",
      "Let’s bring the rider to the door and confirm the handoff.",
    ],
    after: [
      "The delivery is complete. The rider’s load has dropped back to zero.",
      "That frees up space for the next order.",
    ],
  },
  {
    role: "customer",
    focus: "order-timeline",
    id: "summary",
    title: "Follow the timeline",
    before: [
      "Let’s finish on the customer’s timeline.",
      "Read it from the top to see when the kitchen accepted the order and when the rider picked it up.",
    ],
    after: [
      "And there it is. Delivered! That was quite a trip for one lunch bowl.",
      "You can now explore the dashboards at your own pace.",
    ],
  },
] as const;
const resultTargets = {
  initialize: "total",
  checkout: "order",
  payment: "paid",
  acceptOrder: "kitchenStatus",
  ready: "kitchenStatus",
  dispatch: "fleet-map",
  acceptOffer: "load",
  pickup: "assignmentStatus",
  track: "eta",
  support: "reply",
  deliver: "load",
  summary: "delivered",
} satisfies Record<(typeof scenes)[number]["id"], string>;

export type DemoEvidence = {
  orderId?: string;
  note?: string;
  support?: SupportReply;
  asking?: boolean;
  complete?: boolean;
};
export type DemoDriver = {
  signal: AbortSignal;
  gate: () => Promise<void>;
  pauseFor: (ms: number) => Promise<void>;
  point?: (target: string, click?: boolean) => Promise<void>;
  show: (index: number) => Promise<void>;
  narrate: (lines: readonly string[]) => Promise<void>;
  setWorkspace: (demo: Demo) => void;
  refresh: () => Promise<unknown>;
  evidence: (data: DemoEvidence) => void;
};

const offerRetryCodes = [
  "OFFER_NOT_FOUND",
  "OFFER_EXPIRED",
  "OFFER_CLOSED",
  "ORDER_UNAVAILABLE",
  "RIDER_OFFLINE",
  "BATCH_ROUTE_CHANGED",
];
function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timeout);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function runGuided(driver: DemoDriver) {
  const { signal } = driver;
  const request = <T>(
    path: string,
    options: NonNullable<Parameters<typeof api>[1]>,
  ) =>
    api<T>(path, {
      ...options,
      signal: AbortSignal.any([
        options.signal ?? signal,
        AbortSignal.timeout(25_000),
      ]),
    });
  const workspace = (actor: Actor) =>
    request<Workspace>("/workspace", { token: actor.token, signal });
  const positions = new Map<string, Point>();
  const pulse = (actor: Actor, point: Point) =>
    request<{ accepted: boolean }>("/riders/" + actor.id + "/location", {
      token: actor.token,
      method: "POST",
      body: { lat: point.lat, lng: point.lng },
      signal,
    });
  let recentEta: number | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let pendingBeat = false;
  let heartbeatError: unknown;
  let stream: AbortController | undefined;
  let fix: Tracking | undefined;
  let lastTrackError: unknown;
  let streamTask: Promise<void> | undefined;
  async function poll<T>(
    read: () => Promise<T | undefined>,
    label: string,
    ms = 45_000,
  ) {
    let budget = ms;
    while (budget > 0) {
      await driver.gate();
      const began = performance.now();
      const result = await read();
      if (result !== undefined) return result;
      // Count active sampling time only. The server remains on wall-clock time.
      budget -= Math.max(500, performance.now() - began);
      await driver.pauseFor(500);
    }
    throw new Error(label);
  }
  try {
    const demo = await request<Demo>("/demo/session?guided=1", {
      method: "POST",
      signal,
    });
    demo.restaurants.sort((a, b) => a.id.localeCompare(b.id));
    driver.setWorkspace(demo);
    const [customer] = demo.customers,
      [kitchen] = demo.restaurants;
    const setNote = (note: string) => driver.evidence({ note });
    const find = (data: Workspace, id: string) =>
      data.orders.find((o) => o.id === id);
    let orderId = "";
    let currentRider = demo.riders[0];
    let order: Order | undefined;
    const postStatus = async (actor: Actor, status: string) => {
      await driver.gate();
      await request("/orders/" + orderId + "/status", {
        method: "POST",
        token: actor.token,
        body: { status },
        signal,
      });
      await driver.refresh();
    };
    async function arrive(point: Point) {
      await driver.gate();
      positions.set(currentRider.id, point);
      const result = await pulse(currentRider, point);
      if (!result.accepted)
        throw new Error("The rider position was not accepted.");
    }
    async function currentOffer() {
      return poll(
        async () => {
          const boards = await Promise.all(
            demo.riders.map(async (actor) => ({
              actor,
              board: await workspace(actor),
            })),
          );
          for (const { actor, board } of boards) {
            const offer = board.offers.find(
              (o) =>
                o.order_id === orderId &&
                Date.parse(o.expires_at) -
                  (board.server_time_ms ?? Date.now()) >
                  1000,
            );
            if (offer) return { actor, offer };
          }
        },
        "No actionable offer arrived. Check that the dispatch worker is running.",
        60_000,
      );
    }
    function selectRider(actor: Actor) {
      currentRider = actor;
      driver.setWorkspace({
        ...demo,
        riders: [actor, ...demo.riders.filter((r) => r.id !== actor.id)],
      });
    }
    const actions = {
      initialize: async () => {
        await Promise.all(
          demo.riders.map(async (r, i) => {
            const p = {
              lat: demo.near.lat + (i + 1) * 0.005,
              lng: demo.near.lng + (i + 1) * 0.002,
            };
            positions.set(r.id, p);
            await pulse(r, p);
          }),
        );
        heartbeat = setInterval(() => {
          if (pendingBeat || signal.aborted) return;
          pendingBeat = true;
          void Promise.all(
            demo.riders.map((r) => pulse(r, positions.get(r.id)!)),
          )
            .then(() => {
              heartbeatError = undefined;
            })
            .catch((error) => {
              heartbeatError = error;
            })
            .finally(() => {
              pendingBeat = false;
            });
        }, 5000);
        setNote(demo.riders.length + " test riders are online.");
      },
      checkout: async () => {
        const key = crypto.randomUUID();
        const body = { restaurant_id: kitchen.id, items: [demoItem] };
        const submit = () =>
          request<{ id: string; status: string }>("/orders", {
            token: customer.token,
            method: "POST",
            body,
            key,
            signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          });
        let placed;
        await driver.point?.("checkout", true);
        try {
          placed = await submit();
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof ApiError && error.status < 500)
          )
            throw error;
          await driver.gate();
          placed = await submit();
        }
        orderId = placed.id;
        await driver.gate();
        await driver.point?.("checkout", true);
        const repeat = await submit();
        if (repeat.id !== orderId || placed.status !== "PLACED")
          throw new Error("The order or checkout retry could not be verified.");
        driver.evidence({
          orderId,
          note:
            "Order " +
            orderId.slice(0, 8) +
            " placed. Checkout retry returned the same ID.",
        });
      },
      payment: async () => {
        await driver.point?.("payment", true);
        await request("/demo/orders/" + orderId + "/pay", {
          method: "POST",
          token: customer.token,
          signal,
        });
        const paid = await poll(
          async () => {
            const row = find(await workspace(customer), orderId);
            if (row?.payment?.succeededAt) return row;
          },
          "Mock payment did not confirm.",
          12000,
        );
        order = paid;
        setNote("Verified mock payment confirmed.");
      },
      acceptOrder: async () => {
        await driver.point?.("acceptOrder", true);
        await postStatus(kitchen, "ACCEPTED");
        setNote("Kitchen accepted the paid order.");
      },
      ready: async () => {
        await driver.point?.("ready", true);
        await postStatus(kitchen, "READY");
        setNote("Order READY. Waiting for the worker.");
      },
      dispatch: async () => {
        const selected = await currentOffer();
        selectRider(selected.actor);
        setNote(
          "Offer " +
            selected.offer.offer_id.slice(0, 8) +
            " sent to rider " +
            selected.actor.id.slice(0, 8) +
            ".",
        );
      },
      acceptOffer: async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const selected = await currentOffer();
          selectRider(selected.actor);
          await driver.refresh();
          await driver.point?.("acceptOffer", true);
          try {
            await request(
              "/riders/" +
                currentRider.id +
                "/offers/" +
                selected.offer.offer_id +
                "/accept",
              { token: currentRider.token, method: "POST", signal },
            );
          } catch (error) {
            if (
              error instanceof ApiError &&
              offerRetryCodes.includes(error.code)
            )
              continue;
            throw error;
          }
          const rider = await workspace(currentRider);
          if (!find(rider, orderId) || !rider.rider?.activeLoad)
            throw new Error("The assignment was not confirmed.");
          setNote(
            "Assignment confirmed. Rider load " +
              rider.rider.activeLoad +
              " / " +
              rider.rider.capacity +
              ".",
          );
          return;
        }
        throw new Error(
          "The rider offers expired repeatedly. Restart to try a fresh scenario.",
        );
      },
      pickup: async () => {
        if (!order) throw new Error("Pickup coordinates are unavailable.");
        const initial = positions.get(currentRider.id)!;
        await arrive({
          lat: (initial.lat + order.restaurant.lat) / 2,
          lng: (initial.lng + order.restaurant.lng) / 2,
        });
        await driver.pauseFor(2400);
        await arrive(order.restaurant);
        await driver.point?.("pickup", true);
        await postStatus(currentRider, "PICKED_UP");
        setNote("Pickup confirmed at the restaurant.");
      },
      track: async () => {
        if (!order) throw new Error("Delivery coordinates are unavailable.");
        stream = new AbortController();
        streamTask = followOrder(
          orderId,
          customer.token,
          AbortSignal.any([signal, stream.signal]),
          (_event, data) => {
            fix = data;
          },
        ).catch((error) => {
          lastTrackError = error;
        });
        const initial = await poll(
          async () =>
            fix?.status === "PICKED_UP" && typeof fix.eta.seconds === "number"
              ? fix
              : undefined,
          "The tracking stream did not report pickup with an ETA.",
          10000,
        );
        recentEta = initial.eta.seconds ?? undefined;
        const pickup = order.restaurant,
          destination = order.customer;
        for (const progress of [0.25, 0.55, 0.8]) {
          const previous = fix?.rider_location?.last_seen_ms ?? 0;
          const point = {
            lat: pickup.lat + (destination.lat - pickup.lat) * progress,
            lng: pickup.lng + (destination.lng - pickup.lng) * progress,
          };
          await arrive(point);
          const live = await poll(
            async () => {
              if (lastTrackError) throw lastTrackError;
              if (
                fix?.rider_location &&
                fix.rider_location.last_seen_ms > previous &&
                Math.abs(fix.rider_location.lat - point.lat) < 1e-6 &&
                Math.abs(fix.rider_location.lng - point.lng) < 1e-6 &&
                typeof fix.eta.seconds === "number" &&
                fix.eta.seconds !== recentEta
              )
                return fix;
            },
            "The tracking stream did not receive the new rider position.",
            10000,
          );
          recentEta = live.eta.seconds ?? undefined;
          setNote(
            "Live position received. Estimated travel time " +
              recentEta +
              " seconds.",
          );
          await driver.pauseFor(2800);
        }
      },
      support: async () => {
        driver.evidence({ asking: true });
        await driver.point?.("question");
        await driver.point?.("support", true);
        const answer = await request<SupportReply>("/support/ask", {
          method: "POST",
          token: customer.token,
          body: { order_id: orderId, question: "Where is my order?" },
          signal,
        });
        driver.evidence({
          support: answer,
          asking: false,
          note:
            answer.mode === "native"
              ? "Grounded answer returned by AI support."
              : "Grounded answer returned from order records.",
        });
      },
      deliver: async () => {
        if (!order) throw new Error("Delivery coordinates are unavailable.");
        await arrive(order.customer);
        await driver.point?.("deliver", true);
        await postStatus(currentRider, "DELIVERED");
        const rider = await workspace(currentRider);
        if (find(rider, orderId) || rider.rider?.activeLoad !== 0)
          throw new Error("Delivery capacity has not been released.");
        setNote("Delivery confirmed. Rider load is zero.");
      },
      summary: async () => {
        const final = find(await workspace(customer), orderId);
        const states = final?.history.map((row) => row.status) ?? [];
        if (
          final?.status !== "DELIVERED" ||
          !final.payment?.succeededAt ||
          !["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"].every(
            (status) => states.some((state) => state === status),
          )
        )
          throw new Error(
            "The completed order timeline could not be verified.",
          );
        const ops = await request<Operations>("/operations", {
          token: customer.token,
          signal,
        });
        if (
          ops.dispatch.assignments !== 0 ||
          !ops.statuses.some(
            (row) => row.status === "DELIVERED" && row.count > 0,
          )
        )
          throw new Error(
            "Operations has not recorded the completed delivery.",
          );
        driver.evidence({ complete: true });
      },
    } satisfies Record<(typeof scenes)[number]["id"], () => Promise<void>>;
    for (const [index, scene] of scenes.entries()) {
      await driver.gate();
      if (heartbeatError) throw heartbeatError;
      await driver.show(index);
      await driver.narrate(scene.before);
      await driver.gate();
      await actions[scene.id]();
      await driver.refresh();
      await driver.gate();
      await driver.point?.(resultTargets[scene.id]);
      await driver.narrate(scene.after);
      await driver.pauseFor(950);
    }
  } finally {
    clearInterval(heartbeat);
    stream?.abort();
    await streamTask;
  }
}

export function demoDelay(ms: number, signal: AbortSignal) {
  return wait(ms, signal);
}
