# Phase 1 walkthrough

1. Start at apps/api/src/config.ts. Only the literal true enables provisioning. server.ts validates before listening and logs setting names on failure.
2. Follow createApp in app.ts. A server-issued UUID correlates responses with failures. JSON parsing is route-specific so the payment webhook receives exact bytes. docs.ts derives actor schemas from Zod and omits the disabled route.
3. In actors.ts, provision generates UUIDs first. Four bulk inserts share one transaction so a failed profile write rolls back the users. Signing happens after commit. This hook issues fresh actors on retry. It does not implement order idempotency.
4. In auth.ts, authenticate verifies HS256, issuer, expiry and subject, then checks the current database role. This costs a read but rejects deleted users and changed roles. authorize requires an allowed role and, when supplied, a matching owner. Derive owner IDs from trusted rows.
5. Read the end of migration.sql. A partial unique index excludes ended assignments from active uniqueness. A rider with capacity two has slots one and two. The composite foreign key prevents claiming a larger capacity. A check bounds slot numbers and the second partial index excludes duplicate active slots. Historical assignments also reference capacity, so changing capacity later requires a schema change. These constraints do not validate offer time or order state.
6. Order idempotency is keyed by user, operation and key. PaymentEvent uses the provider event ID as primary key. A unique payment per order and open offer per order simplify future transitions. OutboxEvent stores unpublished work for later retry.
7. In apps/web/src/main.tsx, Signal queries the API every 15 seconds. Readiness groups both dependencies. It cannot identify which dependency failed.


## Phase 2 walkthrough

1. In apps/api/src/routes.ts follow the authenticated order routes and the separate raw webhook parser. The signature covers whitespace too.
2. In orders.ts explain why createOrder claims the key before inserting line items. Only one transaction can own that unique tuple. A rollback discards both the claim and the order. A retry returns the saved snapshot.
3. In payments.ts verifyEvent checks a fixed-length digest with timingSafeEqual. receivePayment commits the provider event and payment timestamp together. The global event ID also protects two different orders racing for one event.
4. In orders.ts lockOrder serializes acceptance against payment. If acceptance gets the lock first and payment is pending, it fails safely and the restaurant can retry. transitionInTransaction checks access and legal state, then record writes history and outbox before commit.
5. In tests/orders.test.ts find the late failure test. It observes the dispatch request within the transaction, throws before commit, and then checks from outside that READY and both outbox writes disappeared.
## Phase 4 walkthrough

1. Find record in apps/api/src/orders.ts and relayDispatch in apps/api/src/dispatch-queue.ts. The READY transaction writes the dispatch outbox entry. A separate process enqueues first and acknowledges second. An interruption between those operations can cause a repeat.
2. In apps/api/src/dispatch.ts, dispatchOrder checks the cycle and outstanding offers, then locks the order and rider before creating one pending reservation. Redis provides ranked candidates and presence. PostgreSQL checks every reservation and assignment.
3. In acceptOffer, follow order lock, rider lock, Redis presence, conditional offer update, and assignment insert. The guarded database clock check decides whether the acceptance arrived in time after waiting on locks. The transaction commit publishes the assignment and its outbox entry atomically. The trigger's conditional increment and the slot and order indexes protect capacity and uniqueness.
4. In expireOffer, the pending-only update and dispatch request commit together. If acceptance won first, expiration changes zero rows. declineOffer uses the same lock protocol. releaseAssignment marks an active assignment ended, and its trigger decrements the rider load once.
5. In reconcileDispatch, follow expired pending offers and due READY orders. Recovery uses fresh time-bucketed job identifiers because a permanent BullMQ ID could collide with an older completed job. Reconciliation detects missing work from the same PostgreSQL rows that enforce correctness.
## Phase 5 walkthrough

1. Follow tracking-events.ts relayTracking from the committed status and assignment outbox rows to Redis. The message names the order. tracking.ts reads its current PostgreSQL view, avoiding stale state from out-of-order messages.
2. Follow TrackingHub.open and refresh. The worker may publish after subscription but before the initial database read finishes. The dirty flag forces a reread. Registering the rider before loading its Redis hash also protects fixes received during snapshot construction.
3. Follow TrackingHub.receive. The rider index routes fixes to watched orders with the corresponding assignment. Each viewer receives the same computed view without a database read for that ping. The periodic refresh repairs missed order messages.
4. Follow eta.ts estimateEta. READY uses two legs and PICKED_UP uses one. A stale or missing fix has no numeric estimate. Track version fields identify the status history row, assignment and fix independently.
5. Inspect the close and write paths. Token expiry and backpressure end the HTTP connection. The close handler releases the viewer, and the browser gets a fresh snapshot on its next request.
## Phases 6 and 7 walkthrough

1. Trace POST /api/support/ask into support.ts askSupport. The authenticated customer is checked before sending anything to the model. Each tool checks ownership again and receives only the selected order ID. The server formats the answer from evidence, while support-provider.ts handles native function messages and time limits.
2. In delay.ts follow classifyDelay from the persisted stage histories through Redis presence and dispatch capacity. The returned evidence explains both the result and cases where observations are incomplete. The live admin route is protected separately from the customer support route.
3. In workspaces.ts follow workspaceRoutes. Demo actor scope is persisted in PostgreSQL and checked during checkout and rider selection. The demo payment route signs recorded amounts and invokes the production webhook verification and payment handling functions.
4. In apps/web/src/main.tsx follow the role switcher and in customer.tsx follow useTracking. Mutations trigger relevant TanStack Query invalidation and tracking messages render the authorized order view. roles.tsx displays persisted counts and measurements instead of generating data in the browser.
## Phase 8 walkthrough

Start with scripts/simulator.ts. The client provisions actors over HTTP and drives authenticated order, webhook, status, location, and offer endpoints. The adversarial mode holds an actual offer until its server deadline, races duplicate accepts and conflicting transitions, and checks that requests cannot receive new offers once the rider is full. The existing dispatch suite also injects oversubscribed fixtures to independently exercise the conditional assignment guard.

In scripts/simulator-audit.ts, follow the separate read-only transaction. Current active assignments must match rider load. The historical check builds a timeline from assignment start and end timestamps and verifies that its observed peak stays within capacity. The acceptance and release paths use PostgreSQL time after rider locks so those timestamps describe allocation and release, even when transactions wait for locks. Compare orders created within the arrival window to deliveries completed by that deadline. The load benchmark measures both separately.
## Phase 9 walkthrough

rate-limit.ts uses one Lua script to enforce per-actor and public quotas. At the route boundary, authenticated limits run before the operation, while invalid JWTs are counted by source. Eval requests stay public and Redis enforces their provision budget.

In batching.ts, trace the route that picks up the second order before dropping off the anchor. Compare that path to the anchor's original route and a standalone second delivery. dispatch.ts evaluates this rule under the rider lock and persists the anchor and estimates on the secondary assignment. orders.ts enforces the pickup and drop-off dependencies. The original slot and active order constraints still enforce correctness.

In surge.ts, trace the age gate, local READY backlog, and available online capacity. The worker tries the normal radius before evaluating pressure. Expansion is bounded and retries the same nearest-eligible selection. In observability.ts, inspect template-based labels, fixed latency buckets and the admin-only metrics endpoint. Worker shutdown stops polling, waits for current work and uses a bounded drain deadline.
