# Coverage

The guided demo uses 44 Chatterbox Turbo recordings. `apps/web/tests/narrator.test.ts` checks caption coverage, MP3 presence, playback controls, cleanup and fallback. `apps/web/tests/guided.test.ts` checks the script, actions and highlights against live application services. See IMPLEMENTATION_STATUS.md for browser timing.

Manual demo launch and recovery are covered in `tests/workspaces.test.ts`. The signed workspace key restores the original actors for eight hours. Tests cover altered keys, expiry and separation from individual actor credentials.

Paths below are relative to apps/api. Foundation tests are in tests/foundation.test.ts. Future rows describe planned checks only.

| Brief | Implementation | Evidence and remaining work |
|---|---|---|
| M1 | src/auth.ts, config.ts, actors.ts, app.ts, docs.ts | Passed local role, ownership, validation, credential and error tests. Edge signup checks covered location permission, editable coordinates and email-bound admin invitations. Migrations 011 and 012 and accounts.test.ts cover PostgreSQL owner code import, verification, single-use consumption, invitation rotation, expiration, owner-only issuance and concurrent redemption. |
| M2 | prisma/schema.prisma Order, OrderItem, OrderStatusHistory, IdempotencyRecord | src/orders.ts and src/routes.ts implemented. tests/orders.test.ts passed transitions, cancellation, ownership, rollback, persisted retries and concurrent creation. |
| M3 | src/locations.ts, app.ts, server.ts and actors.ts | tests/locations.test.ts verified Redis GEO, ordering, silence cutoff, reconnection, cleanup, authorization and outage handling. |
| M4 | prisma/migrations/202612250001_initial/migration.sql, DispatchOffer and Assignment | dispatch.ts, assignments.ts, dispatch-queue.ts, worker.ts and the dispatch migration implement offers, load, BullMQ dispatch and recovery. tests/dispatch.test.ts covers races and verifies invariants independently. Local verification complete. |
| M5 | src/tracking.ts, tracking-events.ts, eta.ts, app.ts and worker.ts | tests/tracking.test.ts covers authorized snapshots, status, cross-instance assignment and location, ETA, reconnect, cleanup and subscription races. Live proxy verification remains pending. |
| M6 | Payment and PaymentEvent schema | src/payments.ts and src/routes.ts implemented. tests/orders.test.ts passed signature, raw bytes, timestamp, replay races, amount and acceptance checks. |
| M7 | migrations 009 and 010, src/support.ts, support-conversation.ts, support-provider.ts, delay.ts and app.ts | tests/support-conversation.test.ts covers full Gemini replies, verified time estimates, contradictory order claims and rejected content. tests/accounts.test.ts checks social turns, topic continuity, one bounded Gemini correction and rejection of repeated unsupported claims. The demo UI displays only the provider under View AI details. Demo-only support metadata and its absence from account messages are covered in accounts.test.ts. Delivery-wait questions require delay evidence and have an unpaid-order fallback test. tests/support.test.ts covers native tool protocol, ownership, injection, failures, factual fallback and all nine delay codes. Account and demo OpenAI protocol checks cover bounded PostgreSQL context, persisted chat history, follow-ups and grounded multi-topic answers using mocked responses. Live Gemini 3.1 Flash-Lite and Groq tool calls verified with demo bearer and registered customer cookie sessions, including payment follow-ups, order status and delay evidence. OpenAI remains optional and was quota-limited. |
| G1 | tests/dispatch.test.ts | Multi-worker, acceptance, expiry, cancellation, delivery and queue recovery tests against real PostgreSQL and Redis. Phase 8 measured 300 orders and adversarial concurrency against real PostgreSQL and Redis. See docs/PERFORMANCE.md. |
| G2 | scripts/simulator.ts and simulator-audit.ts | 200 orders created and delivered with 100 moving riders. The separate 300-order run also created all orders in 110.154 s. Both passed the independent assignment and capacity audit. |
| Bonus batching | src/batching.ts, dispatch.ts, orders.ts and migration 202612250006 | Compatible routes, incompatible detours, acceptance recheck and ordered stops tested. The bonus load run recorded 209 secondary assignments and no invalid links. |
| Bonus surge | src/surge.ts and dispatch.ts | Real-service integration test verifies normal nearest selection, age gate and bounded expansion under local pressure. |
| Bonus limiting | src/rate-limit.ts and authenticated routes | Real Redis tests verify atomic contention, reset, endpoint quotas, evaluator compatibility and Retry-After. The 300-order run had zero rate rejections. |

Orders, payments, the actor hook, docs and health probes are available locally. All live checks and repository publication remain pending.






## Frontend

Customer, restaurant, rider and operations workspaces use the existing order, dispatch, location, tracking and support APIs. The scoped workspace and demo routes are in src/workspaces.ts. tests/workspaces.test.ts verifies signed mock payment, isolation, dispatch and completion. The local browser walkthrough covered all four experiences and checked the customer stream, grounded support reply and operations metrics.



## Account and evaluation experience

| Requirement | Implementation and verification |
| --- | --- |
| Four landing paths and workspace keys | The root links to exactly four role entries. `/evaluation` provisions a manual workspace or resolves an existing evaluation Bearer key. Checked in Edge on desktop and mobile. |
| Persistent accounts and role isolation | Role-specific authentication uses PostgreSQL, bcrypt, an HttpOnly session cookie and backend role and ownership checks. Tests cover the three roles, wrong-role sign-in, origin checks, logout, evaluator credential isolation and public ADMIN rejection. Separate invited admin registration tests cover email binding, scoped production operations and denial of cross-workspace access. |
| Evaluation data separation | Persisted scope controls checkout, Redis presence and GEO, dispatch and recovery, SSE, support, operations and mock payment. Tests cover a production account and two independent evaluator workspaces, plus a safe upgrade of existing scoped data. |
| Guided real delivery | The browser player provisions fresh evaluation actors, checks checkout replay, mock payment, worker-created offers, rider acceptance and capacity release, and verifies real SSE positions, ETA changes, support and delivery. Integration tests exercise the same orchestration over HTTP. An Edge run confirmed playback controls, deadline recovery and subtitles without browser speech. |
| Regression verification | 62 tests passed on real PostgreSQL and Redis. Root lint, type checks and production builds passed. The simulator smoke run delivered all six orders and its database audit found no assignment or capacity violations. |



### Owner and operations coverage

M1 owner authorization and M2 order visibility extensions are covered in apps/api/tests/accounts.test.ts. Tests include invited admin denial, wrong password, self-removal, stale targets, rollback, pending revocation, session rejection, scoped order lookup, cursor validation and grouped events.

### Simulation Lab verification map

The evaluation workspace adds an interactive way to exercise existing requirements. The lab is not a required public evaluator URL. The original actor, offer, payment, order and tracking contracts remain unchanged.

| Coverage | Lab scenario and evidence |
|---|---|
| M1, M2, M5 | Order engine checks ownership, duplicate keys, conflicting requests, payment gate, SSE frames and delivery |
| M3 | Live fleet measures five-second pings, Redis distance ordering, silence exclusion and reconnect |
| M4, G1 | Dispatch arena, Offer timeout and Concurrency battle use actual deadlines, parallel accepts and database audits |
| M6 | Payment security shows the actual checkout, four invalid notices with HTTP results, concurrent retry counts and the saved payment count. The workspace test checks 13 requests and 11 expected rejections. |
| M7 | AI inspector displays the actual support tool evidence and marks provider fallback as skipped |
| G2 | Peak hour runs the shared simulator with 200 or 300 orders, 100 moving riders and a separate delivery window |
| Bonuses | Smart batching, Surge dispatch and Rate limiting exercise real per-run policies and HTTP responses |

The lab endpoints are covered in apps/api/tests/workspaces.test.ts and apps/api/tests/accounts.test.ts. The tests include demo membership, cookie and actor exclusions, cross-workspace isolation, bounded inputs, cancellation, webhook effects and fixture cleanup.

The combined report retains per-stage measurements after fixture cleanup. Both full 11-scenario Edge runs passed. See IMPLEMENTATION_STATUS.md for measured results and the separate cleanup-race verification. The report rendering tests in apps/web/tests/lab-evidence.test.tsx cover combined presets, ETA changes, payment delay thresholds, fallback and incomplete audit evidence.

M4 evaluator workload verified separately from the 200-order combined evaluation. [Peak hour run](docs/benchmarks/peak-hour-300.json) recorded 300 orders in 110.336 seconds, 100 moving riders, zero duplicate assignments and zero capacity violations.
