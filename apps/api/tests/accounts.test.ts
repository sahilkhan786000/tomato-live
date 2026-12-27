import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
import { initializeOwnerSetup } from "../src/admin-access.js";
import { PrismaClient, type Role } from "@prisma/client";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { accountCookie, accountScope } from "../src/auth.js";
import { environment } from "../src/config.js";
import { dispatchOrder } from "../src/dispatch.js";
import { RiderLocations } from "../src/locations.js";

const config = environment.parse({
  ...process.env,
  SUPPORT_PROVIDER: "auto",
  GROQ_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  SUPPORT_LLM_URL: undefined,
  SUPPORT_LLM_KEY: undefined,
  SUPPORT_LLM_MODEL: undefined,
  JWT_SECRET: randomUUID(),
  PAYMENT_WEBHOOK_SECRET: randomUUID(),
  ENABLE_EVAL_HOOKS: "true",
  ENABLE_ACCOUNT_MOCK_PAYMENTS: "true",
  CORS_ORIGINS: "http://other.example.test",
});
const db = new PrismaClient();
const redis = new Redis(config.REDIS_URL, {
  lazyConnect: true,
  enableOfflineQueue: false,
});
const locations = new RiderLocations(redis, 3);
const app = createApp(config, db, redis, locations);
const actors: string[] = [];
const orders: string[] = [];
const point = { lat: 28.61, lng: 77.22 };
const credentials = { password: "Tomato sample phrase 892" };
const bearer = { type: "bearer" as const };

beforeAll(() => redis.connect());
afterAll(async () => {
  try {
    const orderId = { in: orders };
    const offers = await db.dispatchOffer.findMany({
      where: { orderId },
      select: { id: true },
    });
    await db.$transaction([
      ...orders.map((id) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["order_id"], equals: id } },
        }),
      ),
      ...offers.map(({ id }) =>
        db.outboxEvent.deleteMany({
          where: { payload: { path: ["offer_id"], equals: id } },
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
      db.adminOwner.deleteMany({ where: { userId: { in: actors } } }),
      db.user.deleteMany({ where: { id: { in: actors } } }),
    ]);
  } finally {
    redis.disconnect();
    await db.$disconnect();
  }
});

async function register(role: Role, target = app) {
  const agent = request.agent(target);
  const payload = {
    ...credentials,
    role,
    email: randomUUID() + "@example.test",
  };
  const response = await agent
    .post("/api/auth/register")
    .send({ ...payload, displayName: "Integration account", location: point })
    .expect(201);
  const id = response.body.id as string;
  actors.push(id);
  return {
    agent,
    id,
    payload,
    cookie: response.headers["set-cookie"][0] as string,
  };
}

it("registers all three account roles and logs them back in via a hardened session cookie", async () => {
  for (const role of ["CUSTOMER", "RIDER", "RESTAURANT"] as const) {
    const { agent, id, payload, cookie } = await register(role);
    expect(cookie).toMatch(new RegExp("^" + accountCookie + "="));
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(
      await db.user.findUnique({
        where: { id },
        select: { passwordHash: true, demoScope: true },
      }),
    ).toMatchObject({
      passwordHash: expect.stringMatching(/^\$2[aby]\$12\$/),
      demoScope: accountScope,
    });
    await agent
      .get("/api/auth/session")
      .expect(200, { id, role, displayName: "Integration account" });
    await agent.get("/api/evaluation/identity").expect(403);
    await agent.get("/api/operations").expect(403);
    await agent
      .post("/api/auth/logout")
      .set("Origin", "http://other.example.test")
      .expect(403);
    await agent.get("/api/auth/session").expect(200);
    await agent.post("/api/auth/logout").expect(204);
    await agent.get("/api/auth/session").expect(401);
    await agent
      .post("/api/auth/login")
      .send({ ...payload, role: role === "RIDER" ? "CUSTOMER" : "RIDER" })
      .expect(401);
    await agent
      .post("/api/auth/login")
      .send({ ...payload, password: "Incorrect sample phrase" })
      .expect(401);
    await agent
      .post("/api/auth/login")
      .send({ ...payload, email: payload.email.toUpperCase() })
      .expect(200);
    await agent.get("/api/workspace").expect(200);
  }
  await request(app)
    .post("/api/auth/register")
    .send({
      ...credentials,
      role: "ADMIN",
      email: "elevation@example.test",
      displayName: "Invalid",
      location: point,
    })
    .expect(400);
}, 15000);

type Actor = { id: string; token: string };
type Actors = { riders: Actor[]; customers: Actor[]; restaurants: Actor[] };

async function evaluator() {
  const { body } = await request(app)
    .post("/api/eval/actors")
    .send({
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: point,
      rider_capacity: 2,
    })
    .expect(200);
  const group: Actors = body;
  expect(Object.keys(group).sort()).toEqual([
    "customers",
    "restaurants",
    "riders",
  ]);
  actors.push(
    ...[...group.customers, ...group.restaurants, ...group.riders].map(
      ({ id }) => id,
    ),
  );
  return group;
}

it("only stores actual tool and timing details on scoped demo turns", async () => {
  const { body: group }: { body: Actors } = await request(app)
    .post("/api/demo/session")
    .send({})
    .expect(201);
  actors.push(
    ...[...group.customers, ...group.restaurants, ...group.riders].map(
      (a) => a.id,
    ),
  );
  const token = group.customers[0].token;
  const { body: order } = await request(app)
    .post("/api/orders")
    .auth(token, bearer)
    .set("Idempotency-Key", randomUUID())
    .send({
      restaurant_id: group.restaurants[0].id,
      items: [{ name: "Demo", quantity: 1, unit_price: 100 }],
    })
    .expect(201);
  orders.push(order.id);
  const { body: reply } = await request(app)
    .post("/api/support/ask")
    .auth(token, bearer)
    .send({ order_id: order.id, question: "Was payment confirmed?" })
    .expect(200);
  expect(reply.mode).toBe("fallback");
  expect(reply.demo_details).toEqual({
    provider: "Local order service",
    tools: ["get_order_status"],
    response_ms: expect.any(Number),
  });
  expect(reply.demo_details.response_ms).toBeGreaterThanOrEqual(0);
  const { body: history } = await request(app)
    .get("/api/orders/" + order.id + "/support")
    .auth(token, bearer)
    .expect(200);
  expect(history.messages[0].reply.demo_details).toEqual(reply.demo_details);
});

it.for(["groq", "gemini"])(
  "keeps support local when %s is selected without a key",
  (name) => {
    const local = environment.parse({
      ...process.env,
      SUPPORT_PROVIDER: name,
      GEMINI_API_KEY: " ",
      GROQ_API_KEY: " ",
      OPENAI_API_KEY: "unused-test-key",
    });
    expect(local.SUPPORT_LLM_URL).toBeUndefined();
    expect(local.SUPPORT_LLM_KEY).toBeUndefined();
  },
);

it.for(["gemini", "groq", "openai"])(
  "uses %s with isolated, bounded context for account and demo customers",
  { timeout: 20000 },
  async (providerName, { onTestFinished }) => {
    const groq = providerName === "groq";
    const gemini = providerName === "gemini";
    // Keep this scenario's account setup independent of other tests' IP limits.
    const isolated = redis.duplicate({
      keyPrefix: "support-test:" + randomUUID() + ":",
    });
    onTestFinished(() => {
      isolated.disconnect();
    });
    await isolated.connect();
    const signup = createApp(config, db, isolated);
    const customer = await register("CUSTOMER", signup);
    const kitchen = await register("RESTAURANT", signup);
    const group = await evaluator();
    const demo = group.customers[0];
    const provider = environment.parse({
      ...process.env,
      JWT_SECRET: config.JWT_SECRET,
      PAYMENT_WEBHOOK_SECRET: config.PAYMENT_WEBHOOK_SECRET,
      SUPPORT_PROVIDER: providerName,
      GEMINI_API_KEY: "gemini-test-key",
      GEMINI_MODEL: undefined,
      GROQ_API_KEY: "groq-test-key",
      GROQ_MODEL: undefined,
      OPENAI_API_KEY: "test-only-key",
      OPENAI_MODEL: undefined,
      SUPPORT_LLM_URL: "https://another.example.test/chat",
      SUPPORT_LLM_KEY: "other",
    });
    const native = createApp(provider, db, redis, locations);
    const contexts: {
      order_id: string;
      recent_replies: { topics: string[]; answer: string }[];
      order_snapshot: { status: string };
    }[] = [];
    const payloads: string[] = [];
    let inject = false;
    let rejectFirstDraft = false;
    let wrongOrder = false;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, options) => {
        expect(url).toBe(
          gemini
            ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
            : groq
              ? "https://api.groq.com/openai/v1/chat/completions"
              : "https://api.openai.com/v1/chat/completions",
        );
        expect(new Headers(options?.headers).get("authorization")).toBe(
          gemini
            ? "Bearer gemini-test-key"
            : groq
              ? "Bearer groq-test-key"
              : "Bearer test-only-key",
        );
        const json = String(options?.body);
        payloads.push(json);
        const body = JSON.parse(json);
        const social =
          gemini &&
          JSON.parse(body.messages[1].content).question === "That didn't help.";
        if (groq || gemini) {
          expect(body.model).toBe(
            gemini ? "gemini-3.1-flash-lite" : "openai/gpt-oss-120b",
          );
          if (body.messages.at(-1).role === "user") {
            expect(body.tool_choice).toBe("required");
            expect(body.tools[0].function.name).toBe("read_order_facts");
            expect(body.response_format).toBeUndefined();
          } else {
            expect(body.tools).toBeUndefined();
            if (gemini) {
              expect(
                body.messages.at(-2).tool_calls[0].extra_content.google
                  .thought_signature,
              ).toBe("opaque-signature");
              expect(body.response_format).toMatchObject({
                type: "json_schema",
                json_schema: { strict: true },
              });
            } else
              expect(body.response_format).toEqual({ type: "json_object" });
            if (gemini && !social) {
              const toolResult = JSON.parse(body.messages.at(-1).content);
              expect(toolResult).not.toHaveProperty("facts");
              expect(toolResult.get_order_status.payment).toMatch(
                /^(paid|pending)$/,
              );
            }
            if (social)
              expect(JSON.parse(body.messages.at(-1).content)).toEqual({
                facts: {},
              });
            else
              expect(JSON.parse(body.messages.at(-1).content)).toMatchObject({
                get_order_status: { status: "PLACED" },
                get_assignment_status: { assigned: false },
              });
          }
        } else
          expect(body).toMatchObject({
            model: "gpt-4.1-mini",
            store: false,
            response_format: {
              type: "json_schema",
              json_schema: { strict: true },
            },
          });
        const context = JSON.parse(body.messages[1].content);
        const first = body.messages.at(-1).role === "user";
        if (first) contexts.push(context);
        const message = first
          ? {
              content: null,
              tool_calls:
                groq || gemini
                  ? [
                      {
                        type: "function",
                        ...(gemini
                          ? {
                              extra_content: {
                                google: {
                                  thought_signature: "opaque-signature",
                                },
                              },
                            }
                          : {}),
                        id: randomUUID(),
                        function: {
                          name: "read_order_facts",
                          arguments: JSON.stringify({
                            order_id: wrongOrder
                              ? randomUUID()
                              : context.order_id,
                            topics: social
                              ? ["conversation"]
                              : ["payment", "assigned"],
                          }),
                        },
                      },
                    ]
                  : ["get_order_status", "get_assignment_status"].map(
                      (name) => ({
                        type: "function",
                        id: randomUUID(),
                        function: {
                          name,
                          arguments: JSON.stringify({
                            order_id: context.order_id,
                          }),
                        },
                      }),
                    ),
            }
          : {
              content: JSON.stringify(
                gemini
                  ? {
                      answer: social
                        ? "Sorry I missed the point. What would help most right now?"
                        : inject || rejectFirstDraft
                          ? "Delivered in 1 minute."
                          : JSON.parse(body.messages.at(-1).content)
                                .get_order_status.payment === "paid"
                            ? "Your payment was confirmed. No rider has been assigned yet."
                            : "Thanks for waiting. Payment is still pending. There is no active rider assignment.",
                    }
                  : {
                      intent:
                        context.question === "And now?" ? "status" : "payment",
                      additional: ["assigned"],
                      opening: inject
                        ? "Delivered in 1 minute."
                        : "Thanks for waiting.",
                    },
              ),
            };
        if (message.content) rejectFirstDraft = false;
        return Response.json({ choices: [{ message }] });
      });
    try {
      for (const isDemo of [false, true]) {
        const credentials = isDemo
          ? { Authorization: "Bearer " + demo.token }
          : { Cookie: customer.cookie.split(";")[0] };
        const create = async () => {
          const { body } = await request(app)
            .post("/api/orders")
            .set(credentials)
            .set("Idempotency-Key", randomUUID())
            .send({
              restaurant_id: isDemo ? group.restaurants[0].id : kitchen.id,
              items: [{ name: "Private lunch", quantity: 1, unit_price: 500 }],
            })
            .expect(201);
          orders.push(body.id);
          return body.id as string;
        };
        const id = await create();
        const history = (order: string) =>
          request(app)
            .get("/api/orders/" + order + "/support")
            .set(credentials)
            .expect(200);
        expect((await history(id)).body.messages).toEqual([]);
        const ask = (order_id: string, question: string) =>
          request(native)
            .post("/api/support/ask")
            .set(credentials)
            .send({ order_id, question })
            .expect(200);
        const result = await ask(
          id,
          "Did my payment go through and do I have a rider?",
        );
        expect(result.body).toMatchObject({
          mode: "native",
          intent: "payment",
          answer:
            "Thanks for waiting. Payment is still pending. There is no active rider assignment.",
        });
        if (isDemo)
          expect(result.body.demo_details).toEqual({
            provider: gemini ? "Gemini" : groq ? "Groq" : "OpenAI",
            tools: ["get_order_status", "get_assignment_status"],
            response_ms: expect.any(Number),
          });
        else expect(result.body).not.toHaveProperty("demo_details");
        if (gemini) expect(result.body.source).toBe("gemini");
        expect(contexts.at(-1)).toMatchObject({
          order_id: id,
          recent_replies: [],
          order_snapshot: { status: "PLACED" },
        });
        await db.payment.update({
          where: { orderId: id },
          data: { succeededAt: new Date() },
        });
        const next = await ask(id, "And now?");
        expect(next.body.mode).toBe("native");
        expect(next.body.answer).toContain("Your payment was confirmed.");
        expect(contexts.at(-1)).toMatchObject({
          recheck_topics: ["payment", "assigned"],
        });
        expect(contexts.at(-1)?.recent_replies).toEqual([
          expect.objectContaining({
            topics: ["payment", "assigned"],
            question: "Did my payment go through and do I have a rider?",
            answer: result.body.answer,
          }),
        ]);
        if (gemini) {
          const socialAnswer = await ask(id, "That didn't help.");
          expect(socialAnswer.body).toMatchObject({
            source: "gemini",
            mode: "native",
            intent: "conversation",
            answer: "Sorry I missed the point. What would help most right now?",
          });
          const afterSocial = await ask(id, "What about now?");
          expect(afterSocial.body.answer).toContain(
            "Your payment was confirmed.",
          );
          expect(contexts.at(-1)).toMatchObject({
            recheck_topics: ["payment", "assigned"],
          });
        }
        for (let i = 0; i < 3; i++) await ask(id, "Check again");
        expect(contexts.at(-1)?.recent_replies).toHaveLength(3);
        const saved = (await history(id)).body.messages;
        expect(saved).toHaveLength(gemini ? 7 : 5);
        expect(saved[0]).toMatchObject({
          question: "Did my payment go through and do I have a rider?",
          reply: {
            answer: result.body.answer,
            message_id: result.body.message_id,
            mode: "native",
          },
        });
        expect(saved[1].reply.answer).toBe(next.body.answer);
        if (isDemo)
          expect(saved[0].reply.demo_details).toEqual(result.body.demo_details);
        else expect(saved[0].reply).not.toHaveProperty("demo_details");
        expect(
          (await db.supportTurn.findFirstOrThrow({ where: { orderId: id } }))
            .demoDetails,
        ).toEqual(isDemo ? result.body.demo_details : null);
        expect(await db.supportTurn.count({ where: { orderId: id } })).toBe(
          saved.length,
        );
        const other = await create();
        await ask(other, "Check again");
        expect(contexts.at(-1)?.recent_replies).toEqual([]);
        if (gemini) {
          rejectFirstDraft = true;
          const start = payloads.length;
          const recovered = await ask(
            other,
            "why my order is not delivered yet",
          );
          expect(recovered.body).toMatchObject({
            mode: "native",
            source: "gemini",
            intent: "delay",
            evidence: { delay: { reason: expect.any(String) } },
          });
          expect(recovered.body.answer).toContain("Payment is still pending.");
          expect(payloads.length - start).toBe(3);
          const correction = JSON.parse(payloads[start + 2]);
          expect(correction.tools).toBeUndefined();
          expect(payloads[start + 2]).not.toContain("Delivered in 1 minute.");
          expect(JSON.parse(correction.messages.at(-1).content)).toHaveProperty(
            "classify_delay_reason",
          );
        }
        inject = true;
        const beforeRejected = payloads.length;
        const blocked = await ask(other, "Was my payment received?");
        expect(blocked.body).toMatchObject({
          mode: "fallback",
          fallback_reason: "provider_failed",
          answer: "Payment is still pending.",
        });
        if (gemini) {
          expect(payloads.length - beforeRejected).toBe(3);
          expect(blocked.body.fallback_detail).toBe("validation");
        }
        inject = false;
        if (groq || gemini) {
          wrongOrder = true;
          const previous = payloads.length;
          const denied = await ask(other, "Where is my order?");
          expect(denied.body.mode).toBe("fallback");
          expect(payloads.length).toBe(previous + 1);
          wrongOrder = false;
        }
      }
      for (const privateValue of [
        customer.id,
        customer.cookie,
        customer.payload.email,
        demo.id,
        demo.token,
        "Private lunch",
        "test-only-key",
        "gemini-test-key",
        "groq-test-key",
        '\\"lat\\":',
        '\\"lng\\":',
      ])
        expect(payloads.join("")).not.toContain(privateValue);
    } finally {
      fetchMock.mockRestore();
    }
  },
);

it("allows only one owner, rejects expired codes and consumes invitations atomically", async ({
  onTestFinished,
}) => {
  const separate = redis.duplicate({
    keyPrefix: "owner-race:" + randomUUID() + ":",
  });
  await separate.connect();
  const setup = randomUUID();
  expect(await db.ownerSetup.count()).toBe(0);
  await initializeOwnerSetup(db, setup);
  onTestFinished(async () => {
    await db.ownerSetup.deleteMany({ where: { slot: 1 } });
  });
  const server = createApp(config, db, separate);
  const addresses = Array.from(
    { length: 3 },
    () => randomUUID() + "@example.test",
  );
  onTestFinished(async () => {
    separate.disconnect();
    await db.adminOwner.deleteMany({
      where: { user: { email: { in: addresses } } },
    });
    await db.user.deleteMany({ where: { email: { in: addresses } } });
  });
  const signup = (email: string, invitation: string) =>
    request(server)
      .post("/api/admin/register")
      .send({
        email,
        invitation,
        ...credentials,
        displayName: "Test admin",
        role: "ADMIN",
      });
  const stored = await db.ownerSetup.findUniqueOrThrow({ where: { slot: 1 } });
  expect(stored.codeHash).toMatch(/^\$argon2id\$/);
  expect(stored.codeHash).not.toContain(setup);
  await initializeOwnerSetup(db, randomUUID());
  await signup(addresses[0], randomUUID()).expect(403);
  expect(await db.ownerSetup.findUnique({ where: { slot: 1 } })).toEqual(
    stored,
  );
  const results = await Promise.all(
    addresses.slice(0, 2).map((email) => signup(email, setup)),
  );
  expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  expect(results.filter((r) => [409, 403].includes(r.status))).toHaveLength(1);
  expect(await db.user.count({ where: { email: { in: addresses } } })).toBe(1);
  expect(await db.ownerSetup.findUnique({ where: { slot: 1 } })).toMatchObject({
    codeHash: null,
    usedAt: expect.any(Date),
  });
  const session = results
    .find((r) => r.status === 201)!
    .headers["set-cookie"][0].split(";")[0];
  const email = addresses[2];
  const invite = async () =>
    (
      await request(server)
        .post("/api/admin/invitations")
        .set("Cookie", session)
        .send({ ...credentials, email })
        .expect(201)
    ).body.code as string;
  const expired = await invite();
  await db.adminInvitation.update({
    where: { email },
    data: { expiresAt: new Date(0) },
  });
  await signup(email, expired).expect(403);
  const code = await invite();
  const claims = await Promise.all([signup(email, code), signup(email, code)]);
  expect(claims.map((r) => r.status).sort()).toEqual([201, 403]);
  expect(
    (await db.adminInvitation.findUniqueOrThrow({ where: { email } })).usedAt,
  ).not.toBeNull();
});

it("isolates orders, payments, support, location and dispatch between accounts and two evaluator workspaces", async ({
  onTestFinished,
}) => {
  const [customer, kitchen, rider] = await Promise.all([
    register("CUSTOMER"),
    register("RESTAURANT"),
    register("RIDER"),
  ]);
  const first = await evaluator(),
    second = await evaluator();
  const [evalCustomer] = first.customers,
    [evalKitchen] = first.restaurants,
    [evalRider] = first.riders;
  const [otherRider] = second.riders;
  await request(app)
    .get("/api/auth/session")
    .set("Cookie", accountCookie + "=" + evalCustomer.token)
    .expect(401);
  const list = (await customer.agent.get("/api/workspace").expect(200)).body
    .restaurants;
  expect(list.map((row: { id: string }) => row.id)).toContain(kitchen.id);
  expect(list.map((row: { id: string }) => row.id)).not.toContain(
    evalKitchen.id,
  );
  const checkout = (restaurant_id: string) => ({
    restaurant_id,
    items: [{ name: "Lunch", quantity: 1, unit_price: 500 }],
  });
  await customer.agent
    .post("/api/orders")
    .set("Idempotency-Key", randomUUID())
    .send(checkout(evalKitchen.id))
    .expect(404);
  await request(app)
    .post("/api/orders")
    .auth(evalCustomer.token, bearer)
    .set("Idempotency-Key", randomUUID())
    .send(checkout(kitchen.id))
    .expect(404);
  const accountOrder = (
    await customer.agent
      .post("/api/orders")
      .set("Idempotency-Key", randomUUID())
      .send(checkout(kitchen.id))
      .expect(201)
  ).body.id as string;
  orders.push(accountOrder);
  const evalOrder = (
    await request(app)
      .post("/api/orders")
      .auth(evalCustomer.token, bearer)
      .set("Idempotency-Key", randomUUID())
      .send(checkout(evalKitchen.id))
      .expect(201)
  ).body.id as string;
  orders.push(evalOrder);
  await customer.agent.get("/api/orders/" + evalOrder + "/track").expect(403);
  await request(app)
    .post("/api/support/ask")
    .auth(evalCustomer.token, bearer)
    .send({ order_id: accountOrder, question: "Where is my order?" })
    .expect(404);
  await customer.agent
    .post("/api/account/orders/" + evalOrder + "/pay")
    .expect(404);
  await customer.agent
    .post("/api/demo/orders/" + accountOrder + "/pay")
    .expect(403);

  const hook = (id: string) => {
    const body = JSON.stringify({
      id: randomUUID(),
      type: "payment.succeeded",
      data: { order_id: id, amount: 500 },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const mac = createHmac("sha256", config.PAYMENT_WEBHOOK_SECRET)
      .update(timestamp + "." + body)
      .digest("hex");
    return request(app)
      .post("/api/payments/webhook")
      .type("json")
      .set("X-Signature", "t=" + timestamp + ",v1=" + mac)
      .send(body);
  };
  await hook(accountOrder).expect(404);
  await customer.agent
    .post("/api/account/orders/" + accountOrder + "/pay")
    .expect(200, { paid: true });
  await hook(evalOrder).expect(200, { received: true });
  for (const status of ["ACCEPTED", "READY"]) {
    await kitchen.agent
      .post("/api/orders/" + accountOrder + "/status")
      .send({ status })
      .expect(200);
    await request(app)
      .post("/api/orders/" + evalOrder + "/status")
      .auth(evalKitchen.token, bearer)
      .send({ status })
      .expect(200);
  }

  const lat = point.lat,
    lng = point.lng;
  await rider.agent
    .post("/api/riders/" + rider.id + "/location")
    .send({ lat: lat + 0.012, lng })
    .expect(200);
  await request(app)
    .post("/api/riders/" + evalRider.id + "/location")
    .auth(evalRider.token, bearer)
    .send({ lat: lat + 0.01, lng })
    .expect(200);
  await request(app)
    .post("/api/riders/" + otherRider.id + "/location")
    .auth(otherRider.token, bearer)
    .send(point)
    .expect(200);
  await Promise.all([
    dispatchOrder(db, locations, accountOrder),
    dispatchOrder(db, locations, evalOrder),
  ]);
  const offers = await db.dispatchOffer.findMany({
    where: { orderId: { in: [accountOrder, evalOrder] } },
  });
  expect(offers.map(({ orderId, riderId }) => ({ orderId, riderId }))).toEqual(
    expect.arrayContaining([
      { orderId: accountOrder, riderId: rider.id },
      { orderId: evalOrder, riderId: evalRider.id },
    ]),
  );
  expect(offers).toHaveLength(2);
  const accountOffer = offers.find((o) => o.orderId === accountOrder)!;
  await request(app)
    .post(
      "/api/riders/" + evalRider.id + "/offers/" + accountOffer.id + "/accept",
    )
    .auth(evalRider.token, bearer)
    .expect(404);
  await rider.agent
    .post("/api/riders/" + rider.id + "/offers/" + accountOffer.id + "/accept")
    .expect(200);
  const admin = request.agent(app);
  const email = randomUUID() + "@example.test";
  const isolated = redis.duplicate({
    keyPrefix: "invites:" + randomUUID() + ":",
  });
  onTestFinished(() => {
    isolated.disconnect();
  });
  await isolated.connect();
  const setup = randomUUID();
  expect(await db.ownerSetup.count()).toBe(0);
  await initializeOwnerSetup(db, setup);
  onTestFinished(async () => {
    await db.ownerSetup.deleteMany({ where: { slot: 1 } });
  });
  const server = createApp(config, db, isolated);
  const owner = request.agent(server);
  const signup = {
    ...credentials,
    email: randomUUID() + "@example.test",
    role: "ADMIN",
    displayName: "Owner",
    invitation: setup,
  };
  await owner
    .post("/api/admin/register")
    .send({ ...signup, invitation: randomUUID() })
    .expect(403);
  const result = await owner
    .post("/api/admin/register")
    .send(signup)
    .expect(201);
  actors.push(result.body.id);
  await request(server)
    .post("/api/admin/register")
    .send({ ...signup, email })
    .expect(403);
  expect(
    (await owner.get("/api/operations").expect(200)).body.canInviteAdmins,
  ).toBe(true);
  const inviteInput = { email, ...credentials };
  await request(server)
    .post("/api/admin/invitations")
    .send(inviteInput)
    .expect(401);
  await owner
    .post("/api/admin/invitations")
    .send({ email, password: randomUUID() })
    .expect(403);
  const old = (
    await owner.post("/api/admin/invitations").send(inviteInput).expect(201)
  ).body.code;
  const invite = (
    await owner.post("/api/admin/invitations").send(inviteInput).expect(201)
  ).body.code;
  expect(invite).not.toBe(old);
  expect(
    (await db.adminInvitation.findUniqueOrThrow({ where: { email } })).digest,
  ).not.toBe(invite);
  await request(server)
    .post("/api/admin/register")
    .send({ ...signup, email, invitation: old })
    .expect(403);
  const profile = {
    ...credentials,
    email,
    role: "ADMIN",
    displayName: "Operations",
    invitation: invite,
  };
  await admin
    .post("/api/admin/register")
    .send({ ...profile, email: "uninvited@example.test" })
    .expect(403);
  await admin
    .post("/api/admin/register")
    .send({ ...profile, invitation: evalCustomer.token })
    .expect(403);
  const created = await admin
    .post("/api/admin/register")
    .send(profile)
    .expect(201);
  actors.push(created.body.id);
  await request(server).post("/api/admin/register").send(profile).expect(403);
  await request(server)
    .post("/api/admin/invitations")
    .set("Cookie", created.headers["set-cookie"][0].split(";")[0])
    .send(inviteInput)
    .expect(403);
  await admin.post("/api/auth/logout").expect(204);
  await admin
    .post("/api/auth/login")
    .send({ ...credentials, email, role: "ADMIN" })
    .expect(200);
  const report = (await admin.get("/api/operations").expect(200)).body;
  expect(report.scope).toBe("live");
  expect(report.canInviteAdmins).toBe(false);
  expect(report.restaurants).toContainEqual(
    expect.objectContaining({ id: kitchen.id }),
  );
  expect(report.fleet).toContainEqual(
    expect.objectContaining({
      id: rider.id,
      assignments: [expect.objectContaining({ orderId: accountOrder })],
    }),
  );
  expect(JSON.stringify(report)).not.toContain(evalOrder);
  expect(JSON.stringify(report)).not.toContain(evalRider.id);
  await admin.get("/api/admin/orders/" + accountOrder + "/delay").expect(200);
  await admin.get("/api/admin/orders/" + evalOrder + "/delay").expect(404);
  await admin.get("/api/orders/" + evalOrder).expect(403);
  await admin.get("/api/orders/" + evalOrder + "/track").expect(403);
  await admin
    .post("/api/orders/" + evalOrder + "/status")
    .send({ status: "CANCELLED" })
    .expect(403);
  const activity = "/api/operations/activity";
  const feed = (
    await admin
      .get(activity)
      .query({
        prefix: "#" + accountOrder.slice(0, 7).toUpperCase(),
        status: "READY",
      })
      .expect(200)
  ).body;
  expect(feed.orders).toHaveLength(1);
  expect(feed.orders[0].id).toBe(accountOrder);
  expect(feed.orders[0].events.map((e: { event: string }) => e.event)).toEqual([
    "RIDER_ASSIGNED",
    "READY",
    "ACCEPTED",
    "PAYMENT_CONFIRMED",
    "PLACED",
  ]);
  expect(
    (await admin.get(activity).query({ prefix: evalOrder }).expect(200)).body
      .orders,
  ).toEqual([]);
  await admin.get(activity).query({ before: "bad" }).expect(400);
  await customer.agent.get(activity).expect(403);
  await customer.agent.get("/api/demo/lab").expect(403);
  await admin.get("/api/demo/lab").expect(403);
  await request(app)
    .get("/api/demo/lab")
    .auth(evalCustomer.token, bearer)
    .expect(403);
  const path = "/api/admin/invitations";
  await request(server).get(path).expect(401);
  await admin.get(path).expect(403);
  const listInvites = async () =>
    (await owner.get(path).expect(200)).body.members;
  const members = await listInvites();
  expect(members).toEqual([
    {
      id: expect.any(String),
      email,
      adminId: created.body.id,
      name: "Operations",
      state: "Active",
      at: expect.any(String),
    },
  ]);
  const remove = path + "/" + members[0].id + "/remove";
  const body = { ...credentials, adminId: created.body.id };
  await request(server)
    .post(remove)
    .set("Cookie", created.headers["set-cookie"][0].split(";")[0])
    .send(body)
    .expect(403);
  await owner
    .post(remove)
    .send({ ...body, password: randomUUID() })
    .expect(403);
  await owner
    .post(remove)
    .send({ ...body, adminId: result.body.id })
    .expect(403);
  await owner
    .post(remove)
    .send({ ...body, adminId: null })
    .expect(409);
  await owner
    .post(remove)
    .send({ ...body, adminId: randomUUID() })
    .expect(409);
  await admin.get("/api/operations").expect(200);
  await owner.post(remove).send(body).expect(204);
  await admin.get("/api/operations").expect(401);
  expect(await listInvites()).toEqual([]);
  const pending = (await owner.post(path).send(inviteInput).expect(201)).body;
  const [entry] = await listInvites();
  expect(entry.state).toBe("Pending");
  expect(entry.id).not.toBe(members[0].id);
  await owner
    .post(path + "/" + entry.id + "/remove")
    .send({ ...body, adminId: null })
    .expect(204);
  await request(server)
    .post("/api/admin/register")
    .send({ ...profile, invitation: pending.code })
    .expect(403);
  expect(await listInvites()).toEqual([]);
  const accountScopeCandidates = await locations
    .scoped(accountScope)
    .nearest(point);
  expect(accountScopeCandidates.map((row) => row.riderId)).not.toContain(
    otherRider.id,
  );
}, 15000);
