import { z } from "zod";
import { labInput, actionInput } from "./simulation/lab.js";
import { actorInput } from "./actors.js";
import { locationInput } from "./locations.js";
import { orderInput, orderOutput, statusInput, keySchema } from "./orders.js";
import { eventSchema } from "./payments.js";
import { demoSupportDetails, supportInput } from "./support.js";
import { delayResult } from "./delay.js";
import {
  accountLogin,
  accountRegistration,
  adminRegistration,
  adminInviteInput,
  removeAdminInput,
} from "./accounts.js";
const actor = z.object({ id: z.string().uuid(), token: z.string() });
const actors = z.object({
  customers: z.array(actor),
  restaurants: z.array(actor),
  riders: z.array(actor.extend({ capacity: z.number() })),
});
function json(schema: z.ZodType, example?: unknown) {
  return { "application/json": { schema: z.toJSONSchema(schema), example } };
}
function responses(schema: z.ZodType) {
  return {
    200: { description: "Success", content: json(schema) },
    default: {
      description: "Request failed",
      content: json(
        z.object({
          error: z.object({ code: z.string(), requestId: z.string() }),
        }),
      ),
    },
  };
}
const status = z.object({ status: z.string() });
const security = [{ bearer: [] }, { accountCookie: [] }];
const accountIdentity = z.object({
  id: z.string().uuid(),
  role: z.enum(["CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"]),
  displayName: z.string(),
});
const accountResponse = responses(accountIdentity);
const pathId = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid" },
};
const exampleId = "7a237280-e316-4c08-8549-ceeaa05c10f0";
const failure = responses(status).default;
const orderResponses = {
  ...responses(orderOutput),
  403: { ...failure, description: "Role or ownership denied" },
  409: { ...failure, description: "Invalid transition or payment required" },
};
export function spec(enabled: boolean) {
  return {
    openapi: "3.1.0",
    info: { title: "Tomato Live", version: "0.5.0" },
    components: {
      securitySchemes: {
        bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        accountCookie: { type: "apiKey", in: "cookie", name: "tomato_account" },
      },
    },
    paths: {
      "/api/admin/registration": {
        get: {
          summary: "Check whether the owner still needs to register",
          responses: responses(z.object({ setup: z.boolean() })),
        },
      },
      "/api/admin/invitations/{id}/remove": {
        post: {
          summary:
            "Owner only. Revoke invitation with null adminId or delete matching invited login.",
          security,
          parameters: [pathId],
          requestBody: { required: true, content: json(removeAdminInput) },
          responses: {
            204: { description: "Access removed" },
            default: failure,
          },
        },
      },
      "/api/admin/invitations": {
        get: {
          summary: "Owner's invited admins and outstanding invitations",
          security,
          responses: responses(
            z.object({
              members: z.array(
                z.object({
                  id: z.string(),
                  adminId: z.string().nullable(),
                  email: z.string(),
                  name: z.string().nullable(),
                  state: z.string(),
                  at: z.string(),
                }),
              ),
            }),
          ),
        },
        post: {
          summary:
            "Owner only. Confirm password and issue a one-use 30-minute admin invitation.",
          security: [{ accountCookie: [] }],
          requestBody: { required: true, content: json(adminInviteInput) },
          responses: {
            201: responses(
              z.object({
                email: z.string(),
                code: z.string(),
                expires_at: z.string().datetime(),
              }),
            )[200],
            default: failure,
          },
        },
      },
      "/api/admin/register": {
        post: {
          summary:
            "Register the owner with the private setup code, or an invited admin with an email-bound code",
          requestBody: { required: true, content: json(adminRegistration) },
          responses: {
            201: accountResponse[200],
            403: failure,
            409: failure,
            default: failure,
          },
        },
      },
      "/api/auth/register": {
        post: {
          summary:
            "Register a customer, restaurant or rider and set a same-origin session cookie",
          requestBody: { required: true, content: json(accountRegistration) },
          responses: {
            201: { ...accountResponse[200], description: "Account created" },
            409: failure,
            default: failure,
          },
        },
      },
      "/api/auth/login": {
        post: {
          summary: "Sign in to an account for the specified role",
          requestBody: { required: true, content: json(accountLogin) },
          responses: { ...accountResponse, 401: failure },
        },
      },
      "/api/auth/session": {
        get: {
          summary: "Read the current persistent account session",
          security: [{ accountCookie: [] }],
          responses: accountResponse,
        },
      },
      "/api/auth/logout": {
        post: {
          summary: "Clear the persistent account session cookie",
          responses: { 204: { description: "Cookie cleared" } },
        },
      },
      "/api/evaluation/identity": {
        get: {
          summary: "Resolve an evaluation workspace access key",
          security: [{ bearer: [] }],
          responses: responses(
            z.object({ id: z.string().uuid(), role: z.string() }),
          ),
        },
      },
      "/api/account/orders/{id}/pay": {
        post: {
          summary:
            "Simulate signed payment for the authenticated customer's account order when enabled",
          security: [{ accountCookie: [] }],
          parameters: [pathId],
          responses: responses(z.object({ paid: z.literal(true) })),
        },
      },
      "/api/workspace": {
        get: {
          summary:
            "Read orders and controls scoped to the current customer, restaurant, or rider",
          security,
          responses: responses(
            z.object({
              orders: z.array(
                orderOutput
                  .pick({ id: true, status: true, total: true })
                  .loose(),
              ),
              restaurants: z.array(
                z.object({
                  id: z.string().uuid(),
                  lat: z.number(),
                  lng: z.number(),
                  displayName: z.string().nullable().optional(),
                }),
              ),
              rider: z
                .object({
                  capacity: z.number(),
                  activeLoad: z.number(),
                  presence: z.string(),
                })
                .loose()
                .nullable(),
              offers: z.array(
                z.object({
                  offer_id: z.string().uuid(),
                  order_id: z.string().uuid(),
                  expires_at: z.iso.datetime(),
                }),
              ),
              mock_payment: z.boolean().optional(),
              server_time_ms: z.number().optional(),
            }),
          ),
        },
      },
      "/api/operations/activity": {
        get: {
          summary:
            "Ten orders by latest activity in the current operations scope. Pass next as before.",
          security,
          parameters: ["prefix", "status", "before"].map((name) => ({
            name,
            in: "query",
            schema: { type: "string" },
          })),
          responses: responses(
            z.object({
              orders: z.array(
                z.object({
                  id: z.string(),
                  restaurant: z.string(),
                  status: z.string(),
                  at: z.string(),
                  events: z.array(
                    z.object({
                      event: z.string(),
                      at: z.string(),
                      rider: z.string().optional(),
                    }),
                  ),
                }),
              ),
              next: z.string().nullable(),
            }),
          ),
        },
      },
      "/api/operations": {
        get: {
          summary:
            "Read operational metrics for a live admin or the caller's evaluation session",
          security,
          responses: responses(
            z.object({
              scope: z.enum(["live", "demo"]),
              canInviteAdmins: z.boolean(),
              observed_at_ms: z.number(),
              statuses: z.array(
                z.object({ status: z.string(), count: z.number() }),
              ),
              offers: z.array(
                z.object({ status: z.string(), count: z.number() }),
              ),
              orders: z.array(
                orderOutput
                  .pick({ id: true, status: true, total: true })
                  .loose(),
              ),
              fleet: z.array(
                z
                  .object({ id: z.string().uuid(), presence: z.string() })
                  .loose(),
              ),
              events: z.array(
                z.object({
                  order_id: z.string().uuid(),
                  event: z.string(),
                  at: z.iso.datetime(),
                }),
              ),
              dispatch: z.object({
                pending: z.number(),
                unassigned: z.number(),
                assignments: z.number(),
                average_seconds: z.number().nullable(),
                sample_count: z.number(),
              }),
              services: z.object({
                database: z.string(),
                redis: z.string(),
                dispatch_worker: z
                  .object({
                    at: z.number(),
                    counts: z.record(z.string(), z.number()),
                  })
                  .nullable(),
              }),
            }),
          ),
        },
      },
      "/api/orders/{id}/support": {
        get: {
          summary:
            "Read up to 30 saved support exchanges in chronological order for your order",
          security,
          parameters: [
            pathId,
            {
              name: "before",
              in: "query",
              required: false,
              schema: { type: "string", pattern: "^[1-9][0-9]{0,18}$" },
            },
          ],
          responses: responses(
            z.object({
              messages: z.array(
                z.object({
                  question: z.string(),
                  reply: z.object({
                    message_id: z.string(),
                    created_at: z.string().datetime(),
                    order_id: z.string().uuid(),
                    answer: z.string(),
                    mode: z.enum(["native", "fallback"]),
                    source: z.literal("gemini").optional(),
                    demo_details: demoSupportDetails
                      .optional()
                      .describe(
                        "Scoped demo only. Unique completed reads for this answer and server processing time before saving.",
                      ),
                    fallback_detail: z.string().optional(),
                  }),
                }),
              ),
              next_before: z.string().nullable(),
            }),
          ),
        },
      },
      "/api/support/ask": {
        post: {
          summary: "Ask about an order owned by the authenticated customer",
          description:
            "Shared by account and evaluation customers. Uses current authorized order facts and up to three prior question and answer pairs for this customer and order. Native tool calling takes priority. Fallback uses the same read-only tools.",
          security,
          requestBody: {
            required: true,
            content: json(supportInput, {
              order_id: exampleId,
              question: "Where is my order?",
            }),
          },
          responses: responses(
            z.object({
              order_id: z.string().uuid(),
              message_id: z.string(),
              created_at: z.string().datetime(),
              intent: z.string(),
              mode: z.enum(["native", "fallback"]),
              source: z.literal("gemini").optional(),
              demo_details: demoSupportDetails
                .optional()
                .describe(
                  "Scoped demo only. Unique completed reads for this answer and server processing time before saving.",
                ),
              fallback_detail: z
                .enum([
                  "timeout",
                  "rate_limited",
                  "unavailable",
                  "validation",
                  "order_changed",
                ])
                .optional(),
              fallback_reason: z
                .enum(["provider_disabled", "provider_failed"])
                .optional(),
              answer: z.string(),
              evidence: z.record(z.string(), z.unknown()),
            }),
          ),
        },
      },
      "/api/admin/orders/{id}/delay": {
        get: {
          summary: "Read an order delay classification and evidence",
          security,
          parameters: [pathId],
          responses: responses(
            delayResult.extend({ order_id: z.string().uuid() }),
          ),
        },
      },
      "/api/orders/{id}/track": {
        get: {
          summary: "Stream an authorized order's live tracking and ETA",
          description:
            "Use Bearer-authenticated streaming fetch. Events carry a full JSON view and are named snapshot, status, assignment, location or eta. Heartbeat comments keep the connection active. Reconnect for a fresh snapshot.",
          parameters: [pathId],
          security,
          responses: {
            200: {
              description: "SSE stream",
              headers: {
                "X-Accel-Buffering": {
                  schema: { type: "string", const: "no" },
                },
              },
              content: {
                "text/event-stream": {
                  schema: { type: "string" },
                  example:
                    'event: snapshot\ndata: {"id":"7a237280-e316-4c08-8549-ceeaa05c10f0","status":"PLACED","total":500,"rider_id":null,"rider_location":null,"eta":{"state":"unavailable","seconds":null,"estimated_at_ms":null},"observed_at_ms":1798196400000,"status_at_ms":1798196400000,"version":{"history_id":null,"assignment_id":null,"location_at_ms":null}}\n\n',
                },
              },
            },
            401: failure,
            403: failure,
            404: failure,
            503: failure,
          },
        },
      },
      "/api/riders/{id}/offers": {
        get: {
          summary: "List actionable offers for the authenticated rider",
          security,
          parameters: [pathId],
          responses: responses(
            z.object({
              offers: z.array(
                z.object({
                  offer_id: z.string().uuid(),
                  order_id: z.string().uuid(),
                }),
              ),
            }),
          ),
        },
      },
      "/api/riders/{id}/offers/{offerId}/accept": {
        post: {
          summary: "Accept an offer before its 30-second deadline",
          description:
            "Successful retries return the same assignment. The order stays READY until pickup.",
          security,
          parameters: [pathId, { ...pathId, name: "offerId" }],
          responses: {
            ...responses(
              z.object({
                assignment_id: z.string().uuid(),
                batch_anchor_order_id: z.string().uuid().optional(),
                order_id: z.string().uuid(),
                offer_id: z.string().uuid(),
              }),
            ),
            404: failure,
            409: {
              ...failure,
              description:
                "Offer expired or closed, order unavailable, or rider offline or at capacity",
            },
            503: failure,
          },
        },
      },
      "/api/riders/{id}/offers/{offerId}/decline": {
        post: {
          summary: "Decline a pending offer",
          security,
          parameters: [pathId, { ...pathId, name: "offerId" }],
          responses: {
            ...responses(z.object({ declined: z.literal(true) })),
            404: failure,
            409: failure,
          },
        },
      },
      "/api/riders/{id}/location": {
        post: {
          summary: "Report the authenticated rider's position",
          description:
            "Send every five seconds. An optional increasing sequence suppresses replays during the current presence window. Stale updates return accepted=false.",
          security,
          parameters: [pathId],
          requestBody: {
            required: true,
            content: json(locationInput, {
              lat: 28.6139,
              lng: 77.209,
              sequence: 1,
            }),
          },
          responses: {
            ...responses(z.object({ accepted: z.boolean() })),
            403: failure,
            503: { ...failure, description: "Location store unavailable" },
          },
        },
      },
      "/api/orders": {
        post: {
          summary: "Create a customer order in integer paise",
          description:
            "Totals are computed from supplied mock line prices. Repeat the same key and normalized body to recover the original 201 response.",
          security,
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: true,
              schema: z.toJSONSchema(keySchema),
              example: "checkout-001",
            },
          ],
          requestBody: {
            required: true,
            content: json(orderInput, {
              restaurant_id: exampleId,
              items: [{ name: "Rice", quantity: 2, unit_price: 250 }],
            }),
          },
          responses: {
            201: {
              description: "Created or replayed",
              content: json(orderOutput),
            },
            409: { ...failure, description: "Key reused with different data" },
            default: failure,
          },
        },
      },
      "/api/orders/{id}": {
        get: {
          summary: "Read order as owner, active rider or admin",
          security,
          parameters: [pathId],
          responses: responses(orderOutput.extend(orderInput.shape)),
        },
      },
      "/api/orders/{id}/status": {
        post: {
          summary: "Change order status",
          security,
          parameters: [pathId],
          description:
            "Restaurant accepts paid PLACED orders and marks ACCEPTED orders READY. Active rider advances READY to PICKED_UP to DELIVERED. Customer may cancel PLACED. Restaurant may cancel PLACED or ACCEPTED. Admin may also cancel READY, closing any offer and releasing an assignment.",
          requestBody: {
            required: true,
            content: json(statusInput, { status: "ACCEPTED" }),
          },
          responses: orderResponses,
        },
      },
      "/api/payments/webhook": {
        post: {
          summary: "Receive signed payment in integer paise",
          description:
            "Sign timestamp + dot + exact JSON bytes with HMAC-SHA256. Accept up to 300 seconds old or 30 seconds ahead. Treat EVENT_REPLAY as final. The evaluation webhook accepts evaluation orders. Account mock checkout uses the authenticated account route.",
          parameters: [
            {
              name: "X-Signature",
              in: "header",
              required: true,
              schema: { type: "string" },
              description: "t=<unix seconds>,v1=<64 hex digits>",
            },
          ],
          requestBody: {
            required: true,
            content: json(eventSchema, {
              id: "evt_1",
              type: "payment.succeeded",
              data: { order_id: exampleId, amount: 500 },
            }),
          },
          responses: {
            ...responses(z.object({ received: z.literal(true) })),
            401: { ...failure, description: "Bad signature or timestamp" },
            409: {
              ...failure,
              description:
                "Replay, conflict, amount mismatch or order not payable",
            },
          },
        },
      },
      "/health": { get: { responses: responses(status) } },
      "/ready": { get: { responses: responses(status) } },
      "/api/me": {
        get: {
          security: [{ bearer: [] }],
          responses: responses(
            z.object({
              id: z.string().uuid(),
              role: z.enum(["CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"]),
            }),
          ),
        },
      },
      ...(enabled
        ? {
            "/api/demo/session": {
              post: {
                summary:
                  "Create an isolated evaluation customer, kitchens and rider",
                parameters: [
                  {
                    name: "guided",
                    in: "query",
                    schema: { type: "string", enum: ["1"] },
                    description:
                      "Provision three riders for the guided scenario",
                  },
                ],
                responses: {
                  201: {
                    description: "Scoped demo actors",
                    content: json(
                      actors.extend({
                        workspaceKey: z
                          .string()
                          .optional()
                          .describe(
                            "Private eight-hour key for a manually launched workspace",
                          ),
                        near: z.object({ lat: z.number(), lng: z.number() }),
                      }),
                    ),
                  },
                  default: failure,
                },
              },
            },
            "/api/demo/lab": {
              get: {
                summary: "Current workspace simulation and worker availability",
                security: [{ bearer: [] }],
                responses: responses(
                  z.object({
                    online: z.boolean(),
                    busy: z.boolean(),
                    run: z.object({}).passthrough().nullable(),
                  }),
                ),
              },
              post: {
                summary: "Start a bounded simulation in the demo worker",
                security: [{ bearer: [] }],
                requestBody: { required: true, content: json(labInput) },
                responses: {
                  202: { description: "Run queued" },
                  default: failure,
                },
              },
            },
            "/api/demo/lab/control": {
              post: {
                summary: "Control the current workspace simulation",
                security: [{ bearer: [] }],
                requestBody: { required: true, content: json(actionInput) },
                responses: {
                  204: { description: "Command received" },
                  default: failure,
                },
              },
            },
            "/api/demo/lab/stream": {
              get: {
                summary: "Follow full snapshots of an active simulation",
                security: [{ bearer: [] }],
                responses: {
                  200: {
                    description: "SSE lab frames",
                    content: {
                      "text/event-stream": { schema: { type: "string" } },
                    },
                  },
                  default: failure,
                },
              },
            },
            "/api/demo/resume": {
              post: {
                summary:
                  "Restore the original demo actors using the workspace key as a Bearer credential",
                security: [{ bearer: [] }],
                responses: {
                  ...responses(
                    actors.extend({
                      near: z.object({ lat: z.number(), lng: z.number() }),
                    }),
                  ),
                  401: failure,
                },
              },
            },
            "/api/demo/orders/{id}/pay": {
              post: {
                summary:
                  "Simulate a signed payment for the caller's demo order",
                security,
                parameters: [pathId],
                responses: responses(z.object({ paid: z.literal(true) })),
              },
            },
            "/api/demo/orders/{id}/delay": {
              get: {
                summary:
                  "Inspect delay evidence for a demo order owned by the caller",
                security,
                parameters: [pathId],
                responses: responses(
                  delayResult.extend({ order_id: z.string().uuid() }),
                ),
              },
            },
            "/api/eval/actors": {
              post: {
                summary:
                  "Issue evaluation credentials in a new isolated scope (8 hours)",
                requestBody: {
                  required: true,
                  content: json(actorInput, {
                    riders: 100,
                    restaurants: 10,
                    customers: 200,
                    near: { lat: 28.6139, lng: 77.209 },
                    rider_capacity: 2,
                  }),
                },
                responses: responses(actors),
              },
            },
          }
        : {}),
    },
  };
}
