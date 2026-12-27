# Tomato Live Phase 8 performance report

## Environment and method

All requests used the loopback HTTP API on a single Windows 11 x64 host (build 22631) with an Intel Core i5-1235U, 12 logical processors and 7.68 GiB of installed memory as reported by Node. The runs used Node 22.23.5, npm 10.9.9, PostgreSQL 19.0, Redis 8.12.2 and BullMQ 6.9.1. Each run had one compiled Express process, one compiled dispatch worker, separate PostgreSQL schemas and separate Redis queue databases. Docker was unavailable. There was no WAN, TLS, deployed ingress, external payment provider or live LLM in the load path.

The simulator used seed 42, up to 32 concurrent in-flight requests and the exact evaluator actor hook. Both load runs used 100 moving riders, capacity two, 10 restaurants and 200 customers. The 200-order run scheduled arrivals over 45 seconds. The 300-order run scheduled arrivals over 110 seconds. The rider loops sent position pings every five seconds and polled offers about every 1.25 seconds. Positions stayed within the seeded pickup area. The order pipeline used real signed webhooks, a seeded 2.5–9 second preparation wait, real dispatch and capacity reservation, then pickup and a seeded 14–28 second simulated delivery. These waits model competing work and turnover under evaluation timing. They do not represent measured kitchen or travel times.

The throughput denominator is the wall-clock interval from the first HTTP request to the last completed request. It includes actors, warm-up pings and drain. HTTP latency is measured from acquiring a client slot through parsing the response. Waiting for a concurrency slot is reported separately. Percentiles use nearest ranks. Dispatch latency uses the persisted READY history timestamp and the first offer creation time reconstructed from its database deadline minus 30 seconds. It includes outbox relay and queue delay but does not measure commit time independently. The two-minute lifecycle clock starts at the first scheduled order, after initial rider pings. Creation counts successful POST responses, and delivery counts acknowledged delivery transitions. PostgreSQL verifies final persisted totals independently.

## Interrupted 300-order attempt

The first evaluator-like run created all 300 orders in 110.099 s, assigned all 300 and delivered 248 in the first two minutes. It ended with 256 deliveries and 32 transport timeouts, comprising 26 location calls and six offer polls. There were zero payment errors and zero assignment or capacity violations. The host entered Modern Standby at 17:33:37 local time and exited at 18:09:33 according to the Windows Kernel-Power log. Including the standby interval, the attempt ran for 2,251.252 s and recorded 6.28 requests/s. That number is retained with the failed attempt and excluded from the uninterrupted comparison.

The simulator now reports event-loop intervals longer than five seconds and flags a run with such a gap as failed. The retry used a temporary Windows awake request scoped to the benchmark process. It did not change the machine's persistent power settings. [Interrupted run JSON](benchmarks/load-300-interrupted.json)

## Integration coverage

| Requirement | Verification |
|---|---|
| Authentication, ownership and roles | Foundation, order, tracking and support suites use authenticated HTTP requests and reject unrelated identities. |
| State machine, idempotency and payment | Order suite exercises transitions, transactional rollback, concurrent keys, exact-body signatures, clock windows and concurrent webhook replay. |
| Locations and dispatch | Location and dispatch suites exercise GEO ordering, offline exclusion, expiry, multiple workers, races, full capacity and exactly-once capacity release. |
| Recovery | Dispatch suite uses real BullMQ and PostgreSQL to test failed outbox publication and recovery of missing dispatch and expiry jobs. |
| Tracking and ETA | Tracking suite uses real SSE connections, Redis cross-instance updates, reconnects, snapshot races, stale ETA and deterministic stage distances. |
| Grounded support | Local test provider exercises the native tool protocol with real orders, malicious arguments, ownership checks, evidence and fallback. |
| Frontend workflow | Workspace integration test uses real actors, signed mock payment, dispatch, pickup, delivery and scoped operations data. |

The simulator does not insert fixtures directly into PostgreSQL. The separate integration suite deliberately creates conflicting database fixtures where necessary to test guards that public endpoints usually prevent from being reached.


## Measured comparison

| Metric | 200 orders | 300 orders, uninterrupted | Adversarial |
|---|---:|---:|---:|
| Riders | 100 | 100 | 1 |
| Orders created by 120 s | 200 | 300 | 4 |
| Time of last successful creation | 45.149 s | 110.154 s | 33.581 s |
| Delivered by 120 s | 200 | 247 | 4 |
| Final delivered, independently counted | 200 | 300 | 4 |
| Time of last successful delivery | 79.202 s | 145.805 s | 40.370 s |
| HTTP requests | 9,317 | 16,663 | 98 |
| Request throughput | 116.93 req/s | 113.84 req/s | 2.42 req/s |
| API latency p50 / p95 / p99 | 15.66 / 57.90 / 82.21 ms | 45.18 / 226.26 / 370.31 ms | 18.09 / 205.97 / 243.01 ms |
| READY to first offer p50 / p95 / p99 | 332 / 516 / 543 ms | 464 / 1,101 / 1,483 ms | 422 / 6,446 / 6,446 ms |
| Assignment success | 200/200 | 300/300 | 4/4 |
| Expired offers / remaining pending offers | 0 / 0 | 0 / 0 | 1 / 0 |
| Unexpected request failures | 0 | 0 | 0 |
| Expected business-rule rejections | 0 | 0 | 15 |
| Duplicate assignment orders | 0 | 0 | 0 |
| Riders above capacity in recorded history | 0 | 0 | 0 |
| Payment processing errors | 0 | 0 | 0 |

The independent PostgreSQL audit found no simultaneous duplicate assignments, negative load, mismatched counters, invalid intervals or out-of-range slots. Peak observed load was two in each run. The historical peak uses millisecond-resolution assignment start and end records. Allocation uniqueness and capacity are enforced separately by PostgreSQL constraints and locks. The run audit was a read-only, repeatable-read transaction on a separate database client.

[200-order JSON](benchmarks/load-200.json) · [300-order JSON](benchmarks/load-300.json) · [Adversarial JSON](benchmarks/adversarial.json)

### Adversarial outcomes

- An actual rider offer was submitted 287 ms after its recorded deadline and returned HTTP 409 OFFER_CLOSED. A replacement offer later assigned the order.
- Twelve simultaneous accepts of one offer returned the same assignment ID. After the rider filled both slots, eight offer polls exposed zero new actionable offers despite waiting orders. Replaying the accepted offer at capacity preserved its assignment ID.
- Eight conflicting restaurant acceptance transitions produced one winner and seven INVALID_TRANSITION responses.
- Eight concurrent deliveries produced one winner and seven FORBIDDEN responses after the rider lost active assignment access. PostgreSQL independently verified the final load and historical peak.
- The adversarial dispatch percentiles summarize four orders and include intentional waiting for a rider slot. They are recorded for completeness.

### Observed bottlenecks and limits

Offer polling accounted for 11,562 of 16,663 requests in the 300-order run, about 69%. The client concurrency queue reached 224.58 ms at p95, in addition to 226.26 ms at p95 after acquiring a request slot. Of the critical endpoints, rider acceptance had the highest p99 at 739.42 ms, followed by delivery at 592.50 ms. The 300-order READY-to-offer p99 was 1,483 ms. Queue relay runs on a 400 ms polling interval in addition to scheduler and database work. This run did not instrument the server to apportion those delays among SQL, queue, Redis, and CPU scheduling. Measured request throughput includes offer polls and location pings, so it is not order throughput or a saturation limit.

The load test does not measure concurrent SSE viewers, remote network latency, real traffic or kitchen preparation, pricing, or external payments. The frontend was exercised separately using the built Vite preview, a compiled API and a separate worker. The browser completed demo order creation, signed mock payment, restaurant acceptance, dispatch, offer acceptance, pickup, live ETA, a grounded support reply, delivery, and the operations view showing zero occupied slots.

## Verification and deployment status

The final run passed all 50 tests across seven files, ESLint, strict TypeScript checks for the API, web and simulator, and production builds. Benchmark auditing exposed a timestamp ambiguity under lock waits. Assignment start and release now use the database wall clock while holding the rider lock. A regression test waits for real PostgreSQL lock contention and checks that the assignment's recorded start follows it.

This is an evaluation-staging candidate pending a deployed smoke test. Production readiness remains unverified. Docker was unavailable locally, so the Compose PostgreSQL 16 and Redis 7 pair and GitHub Actions still need execution. Validate the deployed HTTPS and SSE proxy path, real secrets, production monitoring, Redis and database recovery, and a service-level load test with representative SSE concurrency and network conditions. Use the public evaluation and mock payment configuration only in an isolated environment. A live LLM, trusted catalog, real payments and refunds remain outside this benchmark. The current dependency audit reported four high findings in the Prisma CLI dependency chain, which remain for release review. No public repository or deployment was created during Phase 8.

## Phase 9 run with all bonuses enabled

The same single-host evaluator-style setup used 100 moving riders, 300 orders, seed 42, concurrency 32 and a 110-second arrival schedule. Rate limiting, batching and surge were active. The API created all 300 orders in 110.276 s, delivered 242 within 120 s, and delivered all 300 by 146.100 s. The database found 209 secondary assignments on compatible routes. This is a count of secondary assignments over the run, since an ongoing route can be paired again after an earlier stop finishes.

| Metric | Phase 8 uninterrupted baseline | Phase 9 all bonuses |
|---|---:|---:|
| Requests | 16,663 | 16,605 |
| Requests per second | 113.84 | 113.25 |
| API p50 / p95 / p99 | 45.18 / 226.26 / 370.31 ms | 60.22 / 372.71 / 652.71 ms |
| READY to first offer p50 / p95 / p99 | 464 / 1,101 / 1,483 ms | 535 / 1,556 / 2,060 ms |
| Orders completed by 120 s | 247 | 242 |
| Assignment success | 300/300 | 300/300 |
| Unexpected failures / payment errors | 0 / 0 | 0 / 0 |
| Expired offers | 0 | 0 |
| Duplicate assignments / riders over capacity / load mismatches | 0 / 0 / 0 | 0 / 0 / 0 |

The independent audit also found zero invalid batch links and peak rider load two. There were no rate-limit rejections or detected event-loop stalls in the load run. Tail latency was higher in the bonus run. These are separate single-host trials, so the difference does not isolate the costs of Redis quotas, scoring, contention or other host activity. Geographic supply pressure and radius expansion were exercised in a focused integration test. The load run did not count surge expansions separately.

With the bonuses enabled, the four-order adversarial run completed all orders in 47.983 s, saw 15 expected business rejections and zero unexpected failures. Twelve accepts returned the same assignment. The full rider received no extra actionable offers, and only one of eight racing delivery transitions succeeded. A 30-second offer expired, its late acceptance returned 409, and the final audit found no capacity or batch-order violations.

[Phase 9 load JSON](benchmarks/phase9-load-300.json) · [Phase 9 adversarial JSON](benchmarks/phase9-adversarial.json) · [Hardening review](HARDENING.md)

## Simulation Lab evaluation preset

This later run used the lab API and its compiled BullMQ worker on the local Windows machine. PostgreSQL used a disposable schema with connection_limit=9 per Prisma client, and Redis used a separate test database. The API and worker ran in separate processes. The request used 300 orders, 100 moving riders, capacity two, 10 kitchens, 200 customers, seed 42, HTTP concurrency 32, a 110-second arrival schedule, five-second location updates and two-second offer polling. Lab-specific batching and surge were enabled. The time below excludes setup and uses the simulator lifecycle clock.

| Measurement | Observed |
|---|---:|
| Creation window | 115.122 s |
| Created within 120 seconds | 300 |
| Delivered within 120 seconds | 178 |
| Last delivery | 159.561 s |
| Paid / assigned / delivered, PostgreSQL | 300 / 300 / 300 |
| Assignment success | 100% |
| Duplicate order assignments | 0 |
| Peak concurrent load | 2 |
| Over-capacity riders | 0 |
| Secondary assignments / invalid links | 211 / 0 |
| Expired offers | 0 |
| Unexpected HTTP failures | 0 |
| READY to first offer p50 / p95 / p99 | 1,403 / 8,501 / 9,681 ms |

An earlier combined-process test was interrupted by a host pause. A subsequent combined-process attempt with other local work running generated 300 but completed only 262 deliveries, with HTTP timeouts and transaction errors. The lab now batches reads of rider fixes, samples the large workload less often and polls offers every two seconds. The successful test also isolated processes and excluded competing browser and build workloads. These changes were not benchmarked individually. The high tail latency is a limitation. The measurements do not establish production capacity or a latency guarantee.

## Simulation Lab Peak hour evaluator run · 27 December 2026

[Measured results and independent checks](benchmarks/peak-hour-300.json). In the demo workspace choose Simulation Lab → Peak hour → Evaluator · 300. This local Edge run used the built frontend, a loopback Express server and BullMQ worker hosted in one Node process, disposable PostgreSQL and Redis, seed 42, concurrency 32 and batching and surge enabled. It scheduled 300 orders over 110 seconds across 10 kitchens and 200 customers. All 100 simulated riders sent 30 distinct positions each at a target five-second interval. Offer polling used a two-second interval.

The last checkout succeeded at 110.336 seconds. The first and last PostgreSQL creation timestamps spanned 110.130 seconds. By 120 seconds, 233 orders had been delivered. All 300 were paid, assigned and delivered by 145.355 seconds. The historical audit found zero duplicate assignments, invalid batch links or overloaded riders. Peak concurrent load reached two. A separate read-only observer collected 45 PostgreSQL snapshots during the run through assignment 300 and found no slot violations, mismatched loads or excess concurrent assignments at any recorded start time.

12,325 requests averaged 83.90 requests/s. API p50, p95 and p99 were 91.42, 341.52 and 608.49 ms. READY to first offer p50, p95 and p99 were 454, 2707 and 3947 ms. No HTTP failures, payment errors or expired offers occurred. After a 32-second grace period, dispatch had no failed or outstanding jobs. These measurements cover one local run with simulated movement and delivery times.
