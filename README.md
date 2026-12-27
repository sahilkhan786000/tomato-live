# Tomato Live

Tomato Live is a dispatch-and-live-tracking system for 50,000 orders/day in one city. It provides role-based order APIs, payment verification, a PostgreSQL-authoritative dispatch worker, Redis rider presence, SSE tracking, grounded support answers and an optional React operations/demo UI.

## Quick start

Requirements:

- Node.js 22+
- npm 10+
- Docker with Docker Compose, or PostgreSQL 16+ and Redis 7+

```powershell
npm ci
docker compose up -d postgres redis
Copy-Item .env.example .env
npm run generate
npm run db
npm start
```

Set `JWT_SECRET` and `PAYMENT_WEBHOOK_SECRET` in `.env` before starting. `.env.example` contains local service URLs and every supported application setting.

For separate API and worker processes:

```powershell
npm run api
npm run worker
```

The combined local production-style host is:

```powershell
npm run build
npm start
```

The web UI is served only when `SERVE_WEB=true`. Local frontend development is also available through:

```powershell
npm run web
```

Vite proxies `/api` to `http://127.0.0.1:3000` unless `TOMATO_API_PROXY` is set.

## Environment

Copy [`.env.example`](.env.example). Important settings:

| Setting | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | Redis connection string |
| `JWT_SECRET` | HS256 signing and actor/workspace keys; use a random value of at least 32 characters |
| `PAYMENT_WEBHOOK_SECRET` | HMAC secret; isolated evaluation fixture defaults to `whsec_aiopen_r2_test` |
| `ENABLE_EVAL_HOOKS` | Enables `/api/eval/actors` and scoped `/api/demo/*` endpoints |
| `ENABLE_ACCOUNT_MOCK_PAYMENTS` | Enables the local mock checkout for persistent accounts |
| `ENABLE_ROUTE_BATCHING` | Enables compatible two-order route batching |
| `ENABLE_SURGE_DISPATCH` | Enables age/radius expansion under rider pressure |
| `SUPPORT_PROVIDER` | `auto`, `groq`, `gemini`, `openai` or provider-disabled configuration |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY` | Optional server-only support providers |
| `RENDER_EXTERNAL_URL` | Optional HTTPS public origin used for browser origin checks |
| `CORS_ORIGINS` | Optional comma-separated exact browser origins |
| `TRUST_PROXY_CIDRS` | Optional comma-separated trusted reverse-proxy CIDRs |

Never commit `.env` or provider secrets. `SUPPORT_LLM_*` can configure a compatible OpenAI-style provider, but URL, model and key must all be supplied and the URL must be HTTPS or loopback.

## URLs

- API health: `GET /health`
- Readiness: `GET /ready`
- OpenAPI JSON: `GET /openapi.json`
- Swagger UI: `GET /docs`
- Evaluation UI: `/evaluation`
- Persistent account entry paths: `/customer/login`, `/restaurant/login`, `/rider/login`
- Admin operations: `/workspace/operations`

## Login and test accounts

There are no repository-default usernames or passwords.

### Evaluation actors

For an isolated test deployment with `ENABLE_EVAL_HOOKS=true`, provision unwrapped actor credentials:

```powershell
curl.exe -X POST "http://127.0.0.1:3000/api/eval/actors" `
  -H "Content-Type: application/json" `
  -d '{\"riders\":2,\"restaurants\":1,\"customers\":1,\"near\":{\"lat\":28.6139,\"lng\":77.2090},\"rider_capacity\":2}'
```

The response contains `riders`, `restaurants` and `customers`, each with an `id` and Bearer `token`. These actors have no password and expire after eight hours. Their data is isolated by a demo scope.

Evaluation actors are never provisioned when `ENABLE_EVAL_HOOKS=false`, and the eval hook never creates admin accounts.

### Persistent account logins

Register a customer, restaurant or rider through the matching UI route or `POST /api/auth/register`. All account passwords must be at least 12 characters and fit 72 UTF-8 bytes. Registration requires a role-appropriate location.

Example customer registration:

```powershell
curl.exe -X POST "http://127.0.0.1:3000/api/auth/register" `
  -H "Content-Type: application/json" `
  -d '{\"role\":\"CUSTOMER\",\"email\":\"customer@example.test\",\"password\":\"test-password-123\",\"displayName\":\"Test Customer\",\"location\":{\"lat\":28.6139,\"lng\":77.2090}}'
```

The response sets an HttpOnly account cookie. It can also be used via:

```powershell
curl.exe -X POST "http://127.0.0.1:3000/api/auth/login" `
  -H "Content-Type: application/json" `
  -d '{\"role\":\"CUSTOMER\",\"email\":\"customer@example.test\",\"password\":\"test-password-123\"}'
```

Admin login and registration are invitation-based. On first startup set `ADMIN_SETUP_CODE` briefly, import its owner slot through the setup flow, remove the environment value, and then issue one-use 30-minute admin invitations bound to an email. The setup code is not a reusable test login.

## Core API

All mutating or order-specific routes require JWT Bearer credentials or the account cookie. Error responses use a consistent shape, including `code` and `request_id`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/orders` | Create an order; repeat with the same `Idempotency-Key` |
| `POST` | `/api/orders/:id/status` | Apply an allowed restaurant/rider/customer status transition |
| `GET` | `/api/orders/:id` | Read an owned order |
| `GET` | `/api/orders/:id/track` | Subscribe with SSE for status, rider location and ETA |
| `POST` | `/api/riders/:id/location` | Submit a rider position |
| `GET` | `/api/riders/:id/offers` | List actionable rider offers |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Atomically accept an offer |
| `POST` | `/api/riders/:id/offers/:offerId/decline` | Decline an offer |
| `POST` | `/api/payments/webhook` | Receive an exact-byte signed payment event |
| `POST` | `/api/support/ask` | Ask a grounded support question |

Order responses contain `id`, `status` and `total`. The total and amounts are integer minor units.

## Signed payment webhook

Use the secret from `PAYMENT_WEBHOOK_SECRET`. The signature is timestamp and raw-body based:

```text
X-Signature: t=<unix seconds>,v1=<64-char HMAC-SHA256 hex>
signed payload = t + "." + raw JSON request bytes
```

Example with the documented isolated fixture:

```powershell
$body = '{"id":"evt-1","type":"payment.succeeded","data":{"order_id":"<order-id>","amount":1234}}'
```

Webhook timestamp drift, forged signatures, duplicate provider IDs, replay races and amount mismatches are rejected by the server. Payment is accepted only after successful payment evidence.

## Dispatch and tracking

- Ready orders enter a BullMQ/outbox-backed dispatch flow outside the HTTP request.
- PostgreSQL transactions lock the order and rider capacity; Redis is used for GEO presence, polling and transient pub/sub.
- Offers last 30 seconds, then expire and retry the next eligible rider.
- A late accept after timeout is rejected with `409 OFFER_CLOSED` or `OFFER_EXPIRED`.
- Rider position writes update Redis GEO and a latest-fix hash; riders are excluded after 60 seconds of silence.
- SSE returns snapshots and invalidations, including order status and latest rider position.
- ETA uses configured average speed and road factor; it is informational and not a delivery guarantee.

## Feature status

| Area | Status |
|---|---|
| Authentication, roles, ownership and consistent validation | Implemented and integration-tested |
| Order state machine and persisted idempotency | Implemented and integration-tested |
| Redis GEO rider location and offline detection | Implemented and integration-tested |
| Concurrent dispatch, 30-second offers and capacity locks | Implemented and integration-tested |
| SSE status/location/ETA tracking | Implemented and integration-tested locally |
| Raw-byte signed payment webhooks and replay protection | Implemented and integration-tested |
| Grounded support with tool calls and local fallback | Implemented and tested; live provider availability depends on credentials |
| OpenAPI and Swagger UI | Implemented |
| Guided customer/restaurant/rider/operations UI | Implemented |
| Route batching, surge dispatch and Redis rate limiting | Implemented as optional bonuses |
| 200/300-order simulator and independent PostgreSQL audit | Implemented and benchmarked locally |
| Public GitHub repository and external deployment | Pending; no deployment or publication performed |
| Production ingress, HTTPS/SSE proxy smoke test and live payment | Pending |

Measured status and verification evidence are maintained in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md), [REQUIREMENTS.md](REQUIREMENTS.md), [docs/PERFORMANCE.md](docs/PERFORMANCE.md) and [docs/HARDENING.md](docs/HARDENING.md).

## Tests and builds

```powershell
npm run generate
npm run db
npm run lint
npm run check
npm run build
npm test
```

Integration tests require disposable PostgreSQL and Redis. The repository's latest complete local status reports 113 passing tests across 13 files. Test counts and measured performance vary; use the most recent status file and benchmark JSON rather than inferring a current CI result.

Run the simulator:

```powershell
npm run simulate
```

The simulator uses documented HTTP workflows and writes a separate audit. It does not prove production capacity or delivery guarantees.

## AI support usage log

Support is server-grounded: it reads authorized PostgreSQL order facts and the latest rider fix, then optionally asks an LLM to format a bounded answer. It is not allowed to invent status, rider assignment, payment or ETA facts.

| Provider | Configuration | Recorded verification |
|---|---|---|
| Gemini | `SUPPORT_PROVIDER=gemini`, `GEMINI_API_KEY`, optional `GEMINI_MODEL` | Live Gemini 3.1 Flash-Lite exchanges were verified locally for registered and demo flows, including payment follow-ups and grounded status/delay evidence |
| Groq | `SUPPORT_PROVIDER=groq`, `GROQ_API_KEY`, optional `GROQ_MODEL` | Live openai/gpt-oss-120b exchanges were verified; no key falls back locally |
| OpenAI | `SUPPORT_PROVIDER=openai` or `OPENAI_API_KEY` | Protocol and fallback behavior tested; one live run returned 429 quota and used grounded fallback |
| Local deterministic fallback | No provider credentials or provider failure | Implemented and tested for all supported tools and nine delay classifications |

AI calls are time-bounded and use strict tool schemas and server-side validation. Demo diagnostic details are not exposed on persistent account replies. Provider availability and wording are not guarantees of model truth: the server checks common contradictions and rebuilds factual answers from records on rejection or failure.
