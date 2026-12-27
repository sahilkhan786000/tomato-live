# Tomato Live Architecture

## System context

```mermaid
flowchart LR
  Customer["Customer / account / demo UI"]
  Restaurant["Restaurant UI"]
  Rider["Rider UI / simulator"]
  Admin["Operations / admin UI"]
  Api["Express API\nthin routes + Zod"]
  Pg[("PostgreSQL\norders, identity, payments, dispatch")]
  Redis[("Redis\nGEO, presence, quota, pub/sub")]
  Worker["Dispatch worker\noutbox + BullMQ"]
  Provider["Optional AI provider\nGemini / Groq / OpenAI"]

  Customer -->|REST / SSE| Api
  Restaurant -->|REST| Api
  Rider -->|REST locations / offers| Api
  Admin -->|REST / metrics| Api
  Api <--> Pg
  Api <--> Redis
  Api -->|enqueue / outbox| Worker
  Worker <--> Pg
  Worker <--> Redis
  Api -->|authorized tool evidence| Provider
```

The combined `npm start` host forks the API and worker as separate child processes. They share PostgreSQL and Redis but have independent HTTP and process lifecycles. The React UI can be served by the API or run through Vite.

## Runtime flow

### Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED: restaurant accepts after payment
  ACCEPTED --> READY: restaurant marks ready
  READY --> PICKED_UP: assigned rider
  PICKED_UP --> DELIVERED: assigned rider
  PLACED --> CANCELLED: customer/restaurant/admin rules
  ACCEPTED --> CANCELLED
  READY --> CANCELLED
  PICKED_UP --> CANCELLED
```

1. `POST /api/orders` validates an order and `Idempotency-Key`, then persists the order and idempotency response in PostgreSQL.
2. A signed payment webhook verifies raw bytes and a replay-safe provider event ID. It records `PaymentEvent` and enables legal restaurant acceptance.
3. Restaurant acceptance and preparation transitions are role and ownership checked.
4. Marking READY records dispatch timing and creates dispatch work outside the HTTP handler.
5. The worker/relay finds eligible riders by scoped Redis GEO presence and PostgreSQL availability, writes a pending offer and schedules its 30-second expiry.
6. Offer acceptance locks the order and rider row, rechecks deadline, rider scope, online presence and capacity, and creates an assignment plus outbox event in one PostgreSQL transaction.
7. Pickup and delivery are limited to the assigned rider. Capacity is released by a database update in the terminal transition.

### Tracking flow

`GET /api/orders/:id/track` opens an SSE stream after ownership validation. PostgreSQL supplies the authoritative order and assignment snapshot. Redis supplies the latest rider fix and publishes location/status changes. The tracking hub merges snapshot and Pub/Sub invalidations, suppresses stale fixes and sends status, assignment or location events. Heartbeats keep proxies and clients informed.

### Support flow

Support requests are authenticated and ownership checked. The server first obtains structured facts from PostgreSQL and Redis. Native tool calls are limited, strictly argument checked and scoped to the order. The provider can format a response but may not supply order facts itself. A deterministic local implementation remains available on missing credentials, provider failure or invalid generated claims.

## Data model

PostgreSQL is the system of record. Key entities:

| Entity | Responsibility |
|---|---|
| `User` | Identity, role, password hash, display name and isolated demo scope |
| `Customer` / `Restaurant` / `Rider` | Role profiles and coordinates; riders also have capacity and active load |
| `Order` | Status, dispatch state, total and references to customer/restaurant |
| `OrderItem` | Order line items and integer unit prices |
| `OrderStatusHistory` | Append-only status audit trail |
| `IdempotencyRecord` | Composite user + operation + key replay record |
| `Payment` / `PaymentEvent` | One payment per order and provider event replay ledger |
| `DispatchOffer` | Rider/order offer, deadline, cycle and terminal state |
| `Assignment` | Rider/order allocation, slot, capacity and batch metadata |
| `OutboxEvent` | Dispatch/tracking publication records |
| `SupportTurn` | Scoped support question, answer, topics and optional demo diagnostics |
| `AdminOwner` / `AdminInvitation` / `OwnerSetup` | First owner and one-use email-bound administrator invitations |

There are partial indexes and custom migration checks for dispatch and tracking correctness. 13 migrations cover the initial schema and later account, support, demo scope and operations additions.

## Concurrency and correctness

### Offer acceptance

The transaction locks the order and rider row. The update that marks an offer ACCEPTED is conditional on current PENDING status and an unexpired deadline. A replay returns the original assignment, while a different rider cannot claim the same order. An independent assignment invariant and historical test audit detect duplicate or overlapping allocation.

### Capacity

Riders have `capacity` and `activeLoad`. Assignment creation increments load and delivery decrements it in PostgreSQL. Slot selection is performed under the rider lock. For batching, capacity is limited to two route stops and batch compatibility is rechecked before acceptance.

### Idempotency

Order creation persists a request hash and response by actor, operation and key. Reusing a key with different input returns a conflict rather than a second order. Payment event IDs and payment amount checks are replay-safe. Offer reuse returns the existing assignment.

### Dispatch timeout

Offer expiration is database and worker guarded. The late accept path rechecks both the persisted offer state and PostgreSQL wall clock. Expiry creates dispatch work for the next candidate. The system does not claim exactly-once HTTP or LLM delivery.

## Location storage

Redis stores the latest fix in a rider hash and GEO coordinates in a separate spatial index. A Lua script atomically updates the GEO member and latest-fix hash. An API prune tick removes riders that have not reported for 60 seconds. The index supports nearest-radius selection without storing every historical fix in PostgreSQL.

High-frequency position writes are transient; PostgreSQL remains authoritative for assignment and order correctness. Redis loss is protected through reevaluation and rider location outages; dispatch remains PostgreSQL-authoritative.

## Queue and worker

The dispatch worker polls a PostgreSQL outbox and BullMQ. READY jobs, expiry jobs and outbox jobs are reconciled or retried with bounded attempts. Queue publication and dispatch state are separate concerns: a process restart or failed relay can recover work from persisted database rows.

## Security and API contract

- JWT HS256, pinned issuer and eight-hour maximum age
- Database role re-read on every authenticated request
- Resource ownership checks for customer, restaurant, rider, order, tracking and support
- Zod strict input validation
- Helmet security headers
- Same-origin account cookie checks and exact CORS origins
- Trusted proxy CIDRs before reading forwarded addresses
- Route-specific JSON and webhook body limits
- HMAC verification over timestamp plus raw webhook bytes
- HMAC timestamps and event replay protections
- Redis-backed endpoint and credential throttles
- Sanitized error codes and per-response request IDs
- Evaluator actors and demo routes disabled unless explicitly enabled

The eval actor hook returns the required unwrapped actor arrays and never exposes admin setup or invitations.

## Bonus features

### Route batching

When route batching is enabled, a second order can join a rider's active route only if the added distance and anchor delay stay within configured limits. The batch acceptance rechecks route compatibility. Batch state is recorded on `Assignment`.

### Surge dispatch

When enabled and sufficient READY demand exists, dispatch waits briefly for pressure and expands the search radius. Supply, age and an upper radius bound remain enforced.

### Rate limiting

Redis Lua-backed quotas provide atomic endpoint limits and `Retry-After` responses. Credential, provisioning and mutation stores fail closed when Redis is unavailable. PostgreSQL mutations remain independent of Redis quotas.

## Trade-offs

| Decision | Benefit | Cost / limitation |
|---|---|---|
| PostgreSQL for correctness | Atomic locks, durable replay and auditable assignment history | Hot dispatch and location reads depend on database/Redis tuning |
| Redis GEO for rider presence | Fast high-frequency location writes and nearest-rider lookup | Redis is transient and requires pruning/recovery policy |
| Separate worker | HTTP stays thin and dispatch can retry independently | Queue and database are eventually coordinated, not exactly once |
| BullMQ plus PostgreSQL outbox | Recoverable dispatch and bounded jobs | Additional relay and reconciliation latency |
| SSE | Simple browser reconnection and broad HTTP compatibility | One stream per viewer and proxy buffering must be configured |
| Signed timestamped webhook | Rejects forged bytes and replayed provider events | Clock skew must remain bounded; tests control timestamp windows |
| Optional LLM | Conversational support without replacing factual records | Provider availability/latency, and wording quality may vary |
| Demo scopes | Test fixtures remain separate from persistent accounts | More join and scope filters in Redis/PostgreSQL paths |
| Integer currency | Avoids floating-point totals and HMAC amount ambiguity | Requires explicit minor-unit conventions in clients |

## Scaling notes

The API and worker should scale with separate replicas and Redis/PostgreSQL capacity. PostgreSQL pool size must account for API replicas, worker replicas and database limits. Redis offers transient GEO/presence/quota; it is not an order database. The current worker relay and reconciliation intervals add latency under load. SSE fan-out and external proxy behavior were not production-deployment tested.

Measured load and bottlenecks are recorded in [docs/PERFORMANCE.md](docs/PERFORMANCE.md). The strongest local evidence is 300 orders with 100 riders, zero duplicate assignments and zero capacity violations. Tail latency and last-delivery timing are environment-specific and do not establish a production SLA.
