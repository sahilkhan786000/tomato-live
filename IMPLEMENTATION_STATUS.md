# One-time owner setup in PostgreSQL

Migration 012 replaces the environment digest with one Argon2id hash that is erased when owner registration commits. Tested incorrect codes, restart protection, concurrent claims and the existing invitation flow. All 107 tests passed alongside lint, type checking and production builds. The default engine DLL was locked on Windows. Generation to isolated output succeeded and the local client was verified via import. Edge tests used a separate setup code and disposable accounts. Locally the new code was imported and verified, the plaintext setting removed, and the API restarted. The real owner slot remains unclaimed.

# Owner-only administrator invitations

Migration 011 replaces the terminal invitation script and signed registration codes with protected owner setup and one-use, email-bound invitations issued through Operations. The private setup code is separate from the repository. No production owner was created during verification.

Verified owner and invitee browser sessions on isolated PostgreSQL and Redis, including mobile layout, reload, registration and denied invite creation by the second admin. All 107 tests passed on rerun after one timing interruption, including parallel owner creation and code redemption, replacement, expiry, role and email checks. Lint, type checks and production builds passed. Windows locked the default Prisma engine during generation. Alternate client generation passed and the updated local client served the setup status. Migration 011 was applied locally, and the restarted API and frontend report ready with setup pending. No external deployment.

# Signup location

Customer, restaurant and rider signup can request one browser location fix and accept manual edits. Admin registration explains how to obtain the email-bound invitation. Tested the built frontend in Edge at 390 × 844 with simulated geolocation, denied permission, subsequent approval and coordinate persistence for all three roles. Verified a manual restaurant correction in PostgreSQL. Verified all four signup and sign-in workflows, including rejection of an admin code for a different email. These checks used isolated local accounts and did not measure real device accuracy.

# Tomato Support display

Demo workspaces show only the provider in the collapsed View AI details panel. Verified the single row with Gemini and local replies before and after reloading in Edge. Registered customer dashboards show the Tomato Support heading, AI disclosure and timestamps without provider or fallback labels. Migration 010 stores optional diagnostic data for scoped demo turns. Older turns have no measured tools or latency.

Verified in headless Edge with live Gemini and provider-disabled fallback, both customer flows, keyboard expansion and page reload. All 106 tests passed across 12 files, along with lint, type checking and production builds. Windows locked the default Prisma engine during generation. Isolated client generation passed and the updated default client passed integration checks. Applied migration 010 locally and restarted the local API. No external deployment.

# Persistent order support

Migration 009 adds PostgreSQL SupportTurn records scoped through order ownership. Both account and evaluation customers can reload the selected order, browse older exchanges and ask follow-ups using the latest three question and reply pairs. Old Redis-only replies had no saved questions and were not migrated.

Verified all nine migrations on an isolated schema and applied only the pending history migration locally. Windows locked the default Prisma engine DLL during regeneration. Generated an isolated client and verified the updated default client through live local reads and writes. All 105 tests across 12 files, lint, type checks and production builds passed. Headless Edge with live Gemini and a disposable database verified order switching, two reloads and a payment follow-up for both session types. Restarted the local API and confirmed a demo Gemini exchange round-tripped through localhost:5173. No external deployment.

# Delivery wait questions

Reproduced a false rejection of a conditional restaurant preparation step on a synthetic unpaid order. Added a regression case and one bounded Gemini rewrite using existing evidence. Waiting-for-delivery questions now require a delay classification. Replayed the greeting and two repeated delivery questions against live Gemini via the restarted local demo API. All three returned native responses. One response repeated the earlier greeting. Wording and heuristic validation still vary.

Root lint, type checks, build and all 104 tests passed across 12 files. Generated a separate Prisma client and applied all eight migrations to a disposable PostgreSQL schema with isolated Redis testing.

# Full Gemini replies

Gemini now writes the entire answer from structured, authorized tool results in both customer flows. The API no longer inserts fixed factual sentences into successful Gemini replies. Validation checks common contradictions and numbers, with heuristic limits on English phrasing. The customer sees a sanitized reason when a provider failure or failed check triggers a fresh local answer. The exact cause of the earlier reported fallbacks could not be reproduced.

Verified both reported questions against live Gemini with synthetic unpaid orders in registered and demo flows. The two registered replies matched the generated answer text. Both demo questions returned native Gemini responses after rebuilding and restarting the local API. Isolated Prisma generation and all eight migrations succeeded. Root lint, type checking and production builds passed, with 102 tests passing across 12 files using PostgreSQL and Redis.

## Earlier conversational Gemini support

Gemini now writes the conversational part of each turn. The API inserts factual sentences from authorized reads. A social reply can skip the order summary without displacing the last factual topic. The UI distinguishes Gemini from local fallback.

Verified with Gemini 3.1 Flash-Lite on synthetic unpaid orders via both the local demo API and an isolated registered account. All six final responses used native tool calls. Both flows answered a greeting with an ETA question, acknowledged frustration without a status dump and rechecked ETA on “What about now?” An earlier provider timeout exercised fallback. Unchanged facts can repeat and English content filters can reject valid prose.

Prisma generation used an isolated client output. All eight migrations applied to a fresh schema. Root build and lint passed. All 84 tests passed across 12 files with PostgreSQL and Redis.

# Gemini live customer support

The local API now selects Gemini 3.1 Flash-Lite explicitly. Live verification on synthetic orders returned six native answers in the final runs. Demo and registered customer sessions each verified pending payment and a follow-up after payment. Demo tracking reported the correct stage and unavailable ETA. Registered account support checked the operational delay classification. Testing used a disposable account database and the local demo server.

Initial checks encountered an extra provider response field and a fallback on one demo follow-up. The final implementation requests strict JSON for the second turn, uses minimal reasoning for this model and ensures full evidence for tracking and delay questions. The original 15-second registration test timed out during a concurrent build. All 71 tests in 11 files passed when rerun separately without changes to the timeout. Lint, strict TypeScript checks, production builds, disposable generation and eight migrations passed.

# Groq live customer support

Groq with openai/gpt-oss-120b was selected for the earlier verification. A missing Groq key or provider failure uses local records without sending requests to OpenAI. The initial registered-customer run returned order status for “What about now?” after payment. Short rechecks now preserve the last topics and require fresh authorized reads.

After the fix, six live native answers passed. The local demo workspace verified pending payment, confirmed payment on follow-up and order location with unavailable ETA. A registered customer against an isolated test database verified pending payment, the same payment follow-up and a delay question with ON_TRACK evidence. No production data was used. The API restarted and reported ready. All 69 tests across 11 files, lint, strict type checks, production builds, disposable generation and eight migrations passed.

# OpenAI-first customer support

Both evaluation bearer sessions and registered customer cookies use the same support service. A server-only OPENAI_API_KEY selects OpenAI, with short, customer-and-order-scoped history and fresh authorized facts. The model selects the response opening and the ordered topics. The server renders the verified facts. Missing credentials or provider failure keeps deterministic support available.

All 67 tests in 11 files passed on PostgreSQL and Redis after isolating the new registration fixture's rate-limit keys. OpenAI HTTP requests were intercepted with a test provider for both session types. Checks covered follow-ups after payment changed, history isolation and expiry, structured tool calls, data minimization and rejection of fabricated claims. Lint, type checking, production builds, disposable Prisma generation and all eight migrations passed. The API was subsequently restarted with OpenAI configured. Live checks returned grounded fallback responses for both a registered test account and the demo workspace. The registered-account check recorded an upstream 429 quota error. Successful live native answers and follow-up verification remain pending.

# Chatterbox Turbo narration

The default guide voice is now prerecorded female English speech rendered locally from a synthetic Heart reference. Reviewed all 44 lines and decoded all 44 packaged MP3s (159.43 seconds of speech, 1,913,184 bytes). Only the clips ship with the web application. No voice provider credentials or local model installation are needed for playback.

Two full normal-speed Edge runs reached delivery and dismissed the player in 261.5 and 254.2 seconds. The first instrumentation incorrectly counted browser playing events as new clip starts. The second run logged 44 play requests, 44 play events and 44 endings in script order. The two additional playing events followed brief waits and resumed at the same playback positions. No fallback, audio error or simultaneous click and speech occurred. All nine click cues hit their visible targets. A separate run checked pause, resume, playback speed, mute, unmute, stop cleanup, a missing recording and automatic recovery on the following line.

Root lint, strict type checking, production builds and 66 tests across 11 files passed. The build contained all 44 recordings. Prisma generated to a disposable output directory and all eight migrations applied to a fresh verification schema.

# Guided pointer and automatic dismissal

Edge completed all 12 stages at 1366 by 820 with speech at 1x in 320.7 seconds and at 390 by 844 with reduced motion, captions and muted sound at 1.4x in 220.3 seconds. Browser hit testing confirmed all nine click cues on their intended controls in both runs. The delivered order remained visible after the player, pointer, captions and highlights disappeared. Desktop speech completed 44 lines with no cancellations or errors. Five standard English voices were available. No separate recorded voice was installed and perceived expressiveness was not evaluated by ear.

Root lint, type checking, production builds and 63 tests in 10 files passed, including the new cue ordering assertions. Prisma generated to a disposable output directory and all eight migrations applied to a fresh verification schema.

# Operations and admin verification

Edge completed the 12-stage guided run at default speed against localhost:5173 in 307 seconds. The browser checked the new /workspace/operations URL, chart and fleet panel during step 6. All 44 speech events started and ended with no errors or cancellations. The conversational script prefers enhanced voices where available. Voice quality was not evaluated by ear.

An isolated production build passed invited admin signup, sign-out and login. With separate customer, restaurant and rider sessions, the browser verified order and rider association, picked-up status, load, restaurant coordinates and order count, and completed delivery. Checked page width at 390 and 1280 pixels. Root lint, strict type checks, builds and 63 tests passed. All eight migrations applied to a clean schema. Prisma generation used an alternate output directory due to the locked local engine. Migration 008 supersedes the historical admin restriction below. No deployment or live payment was tested.

# Guided demo pacing

The twelve stages now explain each action before it runs and describe the result afterward. Default-speed Edge runs with the isolated API and worker measured 73.2 seconds before the change and 300.6 seconds afterward. All 44 utterances started and ended, with zero speech errors or cancellations. The browser checks also exercised a delayed speech engine, mute, mobile subtitle-only playback, pause, 0.8× resume and stop. Audio quality was not assessed by ear. Lint, type checking, production builds and all 63 tests passed.

# Evaluation workspace recovery

Manual launches show a one-time copy dialog. The dedicated resume API verifies the signed key, reloads the original actors and preserves the eight-hour deadline. Lint, strict type checks, production builds and all 63 tests passed. Edge checks covered desktop clipboard success and blocked clipboard fallback at mobile width. Both reopened the original order with four views in a fresh browser context.

# Persistent accounts and Guided Live Demo

The landing page now links to Evaluation Demo, Customer, Rider and Restaurant. The existing evaluation entry and workspace-key flow are at `/evaluation`. The three account role groups have registration, sign-in and guarded dashboard routes. The guided player automates a scoped delivery through real APIs, displays browser narration and subtitles where available, and leaves the completed workspace open for manual exploration.

Verification used PostgreSQL 19 and Redis 8.12.2. All 62 tests in 10 files passed, including the existing suite, account security and dispatch scope checks, and the browser orchestration over HTTP and SSE. Root lint, TypeScript checks and production builds passed. All seven migrations applied to empty schemas. A separate upgrade preserved an existing scoped customer, restaurant and order, and PostgreSQL rejected an ADMIN account in the reserved production scope. Standard Prisma generation encountered a locked Windows engine DLL while a local process was using it. Generation to a disposable output directory succeeded.

Headless Edge verified the four public entries on desktop and mobile, the evaluation launch, manual role switching, existing workspace-key access, session reload, registration and sign-in for all roles, role guarding, and logout. The guided delivery completed after pausing through the first offer's server deadline. The control checks covered pause, resume, stop, restart, mute and the subtitle toggle, with browser speech synthesis disabled for the subtitle-only path. A separate account-based delivery exercised checkout, mock payment, kitchen actions, rider simulation, offer acceptance, pickup, tracking, grounded support, and delivery. The HTTP simulator smoke run delivered 6 of 6 orders using 4 riders, with zero unexpected HTTP failures, payment errors, duplicate assignments or capacity violations in its PostgreSQL audit. The 200- and 300-order benchmarks remain documented under their original execution in the performance report.

Browser voice availability and actual audio synchronization vary by device and were not verified in the headless run. Support used the grounded fallback in the browser. Live provider credentials, real payments, email verification, and password recovery were outside that earlier verification.

### Changed files

- New application files are `apps/api/src/accounts.ts`, `apps/api/prisma/migrations/202612250007_accounts/migration.sql`, `apps/web/src/entry.tsx`, `apps/web/src/guided.ts`, and `apps/web/src/guided-controls.tsx`.
- Backend updates cover `apps/api/prisma/schema.prisma` and `apps/api/src/{app,auth,config,delay,dispatch,dispatch-queue,docs,locations,orders,payments,rate-limit,support,tracking,tracking-events,workspaces}.ts`.
- Frontend updates cover `apps/web/src/{api.ts,customer.tsx,main.tsx,roles.tsx,style.css,ui.tsx}` and `apps/web/vite.config.ts`.
- New tests are `apps/api/tests/accounts.test.ts` and `apps/web/tests/guided.test.ts`. Updated setup and documentation files include `.env.example`, `package.json`, `apps/api/package.json`, `package-lock.json`, `README.md`, `ARCHITECTURE.md`, `REQUIREMENTS.md` and this status file.


# Phase 9 verified locally

Verified the pre-change 50-test baseline on a fresh PostgreSQL schema with Redis, and checked the Phase 8 G2 raw runs before adding bonuses. Implemented Redis-backed quotas, route-aware two-order batching, and wait-and-demand-based geographic surge fallback in that order. Batch and surge flags default off for staged rollout. The migration applied to both fresh schemas and the populated Phase 8 benchmark schema.

The final suite passed all 58 tests against real PostgreSQL 19 and Redis 8.12.2. Lint, strict TypeScript and production builds passed. All bonuses were enabled for the 300-order run. It created all 300 in 110.276 s, delivered 242 by two minutes and delivered all 300 by 146.100 s. It recorded 209 secondary assignments, no rate rejections, no payment errors and zero invalid batch links, duplicate assignments or capacity violations. The adversarial run recorded 15 expected rejections and no unexpected failures. Tail latency rose compared with the earlier local trial. See docs/PERFORMANCE.md for measurements and limitations.

The hardening review covers scoped authorization, CORS and trusted proxy settings, JWT bounds, raw payment replay controls, admin metrics, readiness and drain deadlines. See docs/HARDENING.md. Live LLM verification, the target Compose/ingress and production signal testing remain pending. No deployment was performed.

# Phase 8 verified locally

Added a seeded HTTP simulator for 100 moving riders, both standard and evaluator arrival schedules, adversarial order and offer races, raw request measurements and a separate read-only PostgreSQL invariant audit. The simulator uses only the documented HTTP workflows for mutations. Assignment start and release timestamps use PostgreSQL time under the rider lock. Added a contention regression test for the assignment start timestamp.

The 200-order run delivered all 200 in 79.202 s. The uninterrupted 300-order run created all 300 in 110.154 s and delivered 247 by 120 s. All 300 were delivered by 145.805 s. Both had 100% assignment success, zero unexpected request failures, zero payment errors, and zero duplicate assignment or capacity violations. The adversarial run recorded 15 expected rejections and no unexpected failures. A Windows Modern Standby interruption invalidated the first 300-order attempt. Its output remains in docs/benchmarks. Added a simulator stall detector and reran with a process-scoped awake request.

Ran Prisma migrations, ESLint, strict TypeScript checks, production builds, and the complete integration suite. All 50 tests passed. The built frontend passed the complete demo from order creation, through signed mock payment and live tracking, to delivery and capacity release. All temporary processes were stopped. See docs/PERFORMANCE.md for environment, raw results, constraints and deployment readiness.

# Phases 6 and 7 completed locally

Phase 6 adds native function tools with per-invocation ownership, deterministic answer formatting and explicit fallback. All nine delay codes are available through the authorized admin read. The native wire contract was tested against a local HTTP provider. This workspace had no live LLM credentials, so live provider verification is pending.

Phase 7 adds the responsive landing page and customer, restaurant, rider and operations workspaces, scoped demo provisioning and server-side signed mock payment. The demo scope migration isolates checkout, rider candidates and operations reads. Maps and operational charts load separately. At Phase 7, regular users connected with preissued credentials and the browser held session tokens in memory.

All 49 tests passed in seven files against real PostgreSQL and Redis with the preview worker stopped. Lint, strict TypeScript and the production build passed. Browser verification covered the full scoped demo from order creation and mock payment through rider offer, pickup, SSE position and ETA, grounded support, delivery and released capacity in Operations. Also inspected the operations layout at mobile width. A final compiled preview verified the homepage, same-origin readiness and OpenAPI proxy, plus a real BullMQ worker queue sample. Test and preview processes were stopped.

Compose, evaluator throughput, live deployment and real-device geolocation permission are still unverified. Demo fixtures persist in the database and should be used in an isolated evaluation environment. Operations latency uses up to 60 recent orders. Basemap availability depends on the OpenStreetMap tile service.

# Phase 5 verification

Implemented authenticated tracking SSE, initial snapshots, cross-instance Pub/Sub, status and assignment outbox relay, rider location fan-out and deterministic ETA. Added an unpublished tracking-outbox index. API and worker continue to run in separate processes. Documented the wire format, the fetch connection, reconnect behavior and proxy settings in README.md, ARCHITECTURE.md and OpenAPI.

Applied migrations on fresh PostgreSQL and upgraded a Phase 4 schema. ESLint, strict TypeScript and production build passed. All 43 tests passed against PostgreSQL 19 and Redis 8.12.2, including six new tracking tests. Checked permissions, snapshots, heartbeat, stale ETA, cross-instance events, mismatched rider filtering, race during initial snapshot, reconnect and stream cleanup. A compiled API and separate worker exchanged a live PLACED snapshot and ACCEPTED status update over HTTP and Redis. Temporary processes were stopped.

The React shell has no tracking screen yet. Production reverse proxy behavior, load limits and live deployment remain unverified. The ETA is distance-based and does not use live route or traffic data.

# Phase 4 verification

Implemented a separate BullMQ worker and transactional dispatch relay, 30-second offers, acceptance and decline endpoints, slot reservation, load accounting, delayed expiration and periodic reconciliation. Admins may cancel a READY order before pickup. Cancellation and delivery release an active slot transactionally. See ARCHITECTURE.md and WALKTHROUGH.md.

Ran Prisma format and generate, migration deployment on fresh PostgreSQL schemas, npm run format, npm run lint, npm run build and npm test. All 37 tests passed against PostgreSQL 19 and Redis 8.12.2 using BullMQ 6.9.1. Thirteen dispatch tests exercise real workers, queue failures and recovery, capacity, late acceptance and transition races. Independent SQL checks compared rider loads to active assignments and checked assignment uniqueness and load bounds after each dispatch test. Test files run sequentially because the worker and reconciliation read the same disposable database and Redis queue as the API suites. Each dispatch race still runs concurrently within its test.

A separate compiled worker completed a real 30-second delayed expiry and redispatched the order to the next rider. The temporary services were stopped. The BullMQ upgrade cleared the queue dependency findings from npm audit. Four high findings remain in the Prisma CLI dependency chain. Compose against PostgreSQL 16 and Redis 7, live deployment and the evaluator throughput scenario remain unverified. Phase 5 customer tracking is pending.

# Phase 3 completed locally

Implemented authenticated rider location pings, Redis GEO discovery, 60-second presence, reconnect handling, optional sequence checks, periodic cleanup and internal rider location publication. Evaluator actors receive nearby seed coordinates in PostgreSQL. Accepted rider pings establish Redis presence. Dispatch and live tracking delivery are pending.

Ran Prisma migrations on a fresh PostgreSQL 19 schema, formatting, ESLint, build with strict TypeScript checks, and the full integration suite with Redis 8.12.2. All 24 tests passed across three files, including six new location tests. The offline test backdates Redis presence and forces hash expiration so it does not wait 60 seconds. The compiled API reported ready and its scheduled cleanup removed a stale GEO entry. The temporary services were stopped. Redis 7 Compose and load testing remain unverified.

# Phase 2 completed locally

Implemented authenticated creation, reads, status changes, cancellation, payment gating, exact-byte signed payments, transactional history and outbox. See ARCHITECTURE.md for assumptions. Add PAYMENT_WEBHOOK_SECRET to existing environments. Migration 202612250002_orders adds operation scope, actor attribution and lookup indexes. The original brief and Phase 1 migration remain unchanged.

Ran Prisma format, npm run generate, npm run db (upgrade and fresh schema), npm run format, npm run lint, npm run build including strict TypeScript, and npm test. All 18 tests passed against PostgreSQL 19 and Redis 5, including nine Phase 2 tests. Twelve concurrent creates shared one order. Ten concurrent signed deliveries produced one success and nine rejected retries. Two orders racing for the same event produced one success. Verified rollback after READY outbox insertion. A separate compiled API restart check recovered the same order ID, status and total across two Node processes.

Assignment fixtures are inserted directly in tests. Dispatch remains pending. Phase 2 verification was local. Prices are mock inputs, refunds require manual reconciliation, and the public test secret is for isolated evaluation only. Keep the Phase 1 tooling audit findings open.
# Phase 1 local verification

Windows build 22631, PowerShell 7.7, Node 22.23.5, npm 10.9.9, Git 2.41.0.windows.1. Workspace initially contained only the brief. No Docker CLI or existing repository. No publication or deployment.

Ran npm install, Prisma format, migrate diff, npm run generate, npm run db, npm run format, npm run lint, npm run build (includes strict checks), npm test. Migration applied on PostgreSQL 19.0. Redis Windows port 5.0.14.1 replied PONG. Both temporary loopback services stopped. Ignored .local contains disposable binaries and a trust-authenticated test cluster. Do not reuse it for production.

Nine distinct Vitest cases passed against real services, including Supertest, the 310-user batch and four assignment constraints. Compiled API smoke checks returned ready and HTTP 200 for Swagger. Fixed incompatible Vite types, the check-constraint assertion and duplicate test discovery. No concurrency or throughput result claimed.

Compose targets PostgreSQL 16 and Redis 7. Compose, GitHub Actions, clean npm ci, browser rendering and live deployment unverified. npm audit --omit=dev reported zero findings. Full audit reported four high findings in the Prisma CLI dependency chain (effect and deepmerge-ts). Review upgrades before release. The shell uses a local shadcn-style button. No dashboard or business endpoints yet.













### Owner management and Recent operations

Migration 013 adds invitation identifiers and indexed order activity times. Verified Prisma generation in a separate output directory because the running Windows service held the normal engine file open. Applied all 13 migrations on disposable PostgreSQL. The root test suite passed 107 tests in 12 files with isolated Redis. Lint, type checking and production builds passed. A 390px Edge check using temporary accounts and 12 orders covered invitation, role separation, page navigation, payment-driven reordering, prefix search, timeline, status filter, removal and rejected session. No high-volume dashboard benchmark was run. Local API readiness succeeded after migration.

### Simulation Lab

Added the demo-only workspace tab, 11 individual scenarios, a five-stage engineering tour and a complete evaluation sequence. The separate product demo keeps its existing controls and narration. The lab uses on-screen explanations without browser narration. Lab jobs use BullMQ, private fixtures, authenticated SSE snapshots, recent reports, JSON download and browser print to PDF. Runs are serialized globally. The worker requires local HTTP access to the API on the configured port.

Verification used generated Prisma output in a separate directory because the local Windows service holds the default engine, and all 13 migrations on disposable PostgreSQL. With isolated Redis, 108 tests passed in 12 files using a 20-second default Vitest timeout. An existing owner registration test had exceeded the 5-second default under load. No assertions were removed. Lint, TypeScript and production builds passed. The final Leaflet bounds correction was rebuilt and checked in Edge. Browser coverage included launch, rate limiting, live batch map, 390px layout, SSE, refresh, stop, return to Customer and production customer API/UI exclusion. The local API and worker were restarted and checked for readiness.

The initial combined run passed ownership, state, payment, presence, nearest dispatch, expiry, route sharing, surge and quota checks. AI was deliberately offline and marked skipped. An adversarial driver ordering bug was corrected and a repeat passed with all four delivered. A separate offset test verified an incompatible route. An interrupted first load attempt and an overloaded run were followed by a successful isolated 300-order run. See docs/PERFORMANCE.md for the actual timing and tail latency. These are separate local checks, not a claim that the complete suite has passed in one uninterrupted run. A fresh external AI request, hosted proxy behavior and a public deployment were not verified.

The compiled five-stage engineering tour initially waited on a tracking stream after delivery. The lab reader now cancels explicitly on terminal status or abort. Rebuilt the API and reran the tour with separate API and worker processes. All five stages passed, including 25 identical checkouts for one order, four rejected payment variants, one effect for eight webhook sends, one assignment for twelve accepts, two deliveries with 531 m modeled added travel, and 60 successful pings plus 25 HTTP 429 responses with Retry-After. The corrected local worker heartbeat and API readiness were verified. The stream correction and final map change received targeted checks after the full suite.

### Simulation Lab explanations

All 11 previews describe test inputs, actions and expected outcomes. The lab uses written guidance. Scenario results show relevant metrics and expandable technical details. Payment runs now retain sanitized response codes and database counts in the existing short-lived report. Start a fresh run for detailed evidence if an older report lacks it.

Generated a local Prisma client in a separate output directory to avoid the active Windows engine lock. Migrated disposable PostgreSQL and ran the root suite with Redis and a 20-second test timeout. All 108 tests passed. Lint, type checks and the production build passed. Headless Edge opened the five-test preview and all 11 individual setups. Rapid switching exposed an outstanding Leaflet zoom animation during teardown. After disabling lab zoom animation, the same browser check passed with no page errors. Payment security completed with four blocked invalid notices, one accepted confirmation, seven replays blocked and one recorded payment. The page fit a 390-pixel viewport. This browser pass executed payment only.

### Complete evaluation review

Ran the full 11-stage sequence twice in Edge against disposable PostgreSQL and Redis with seed 42, concurrency 32 and native Gemini support. Both passed 11/11. The first Peak hour run created 200 orders in 50.652 seconds and delivered all by 89.219 seconds. The second created 200 in 50.105 seconds and delivered all by 84.976 seconds. Both used 100 riders and recorded no duplicate assignments or over-capacity riders. These local results describe the 200-order preset only.

The second pass expanded all 11 report panels, verified stage-specific readings and checked the 390px layout. The second run logged one recovered ORDER_NOT_FOUND retry during teardown. Expiry now locks the order in the pending-offer lookup so a concurrently deleted fixture is a no-op. Verified that change separately with PostgreSQL cleanup contention, wrong-scope and replay checks. The final ETA sequence and delay thresholds were also checked against the saved second report. No third full run. Generated Prisma, applied 13 migrations to a disposable schema, ran 113 tests across 13 files with a 20-second timeout, linted, type checked and built successfully.

### Peak hour evaluator verification

The standalone 300-order preset passed in Edge with 100 moving riders. Checkout finished at 110.336 seconds, 233 deliveries finished by 120 seconds and all 300 finished by 145.355 seconds. The historical audit and independent PostgreSQL observer found no duplicate assignments or overload. No application changes were needed. See [benchmark evidence](docs/benchmarks/peak-hour-300.json).
