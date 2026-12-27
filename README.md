# Tomato Live

Tomato Live is a role-based order dispatch and tracking platform with signed mock payments, live ETA, grounded support and an operations dashboard. See [architecture](ARCHITECTURE.md), [coverage](REQUIREMENTS.md), [walkthrough](WALKTHROUGH.md) and [verification](IMPLEMENTATION_STATUS.md).

## Start locally in PowerShell

Use Node 22.23 or compatible, npm 10 and Docker Compose v2. Run from the repository root. Compose runs only the backing services. Use a disposable development database for tests.

```powershell
npm.cmd ci
if (!(Test-Path .env)) {
  $key = node -p "require('node:crypto').randomBytes(32).toString('hex')"
  (Get-Content .env.example).Replace('JWT_SECRET=',"JWT_SECRET=$key") | Set-Content -Encoding ascii .env
}
docker compose up -d --wait
npm.cmd run generate
npm.cmd run db
npm.cmd run lint
npm.cmd run build
npm.cmd test
$env:ENABLE_EVAL_HOOKS='true'
npm.cmd run api
```

In a second terminal run `npm.cmd run web`. Visit http://localhost:5173 or http://localhost:3000/docs/ and http://localhost:3000/openapi.json. The Vite proxy assumes API port 3000. Stop processes with Ctrl+C and services with `docker compose down`. Alternatively point DATABASE_URL and REDIS_URL at existing local services and skip Compose. The sample database credentials are for local development only.

## Try the contract

```powershell
$base='http://localhost:3000'
$body='{"riders":100,"restaurants":10,"customers":200,"near":{"lat":28.6139,"lng":77.2090},"rider_capacity":2}'
$actors=Invoke-RestMethod "$base/api/eval/actors" -Method Post -ContentType application/json -Body $body
Invoke-RestMethod "$base/api/me" -Headers @{Authorization="Bearer $($actors.riders[0].token)"}
```

The hook is anonymous and creates persistent users on each call. Enable only in isolated evaluation environments. Disabled returns 404. Each hook call creates a separate evaluation scope. Public registration is available for customer, restaurant and rider accounts. Admin signup requires the private initial owner code or an invitation from the owner. JWT_SECRET requires at least 32 characters. Keep .env private.

GET /health checks the process. GET /ready checks the migrated idempotency table and pings Redis. Dependency failure returns 503. API failures follow `{"error":{"code":"UNAUTHORIZED","requestId":"..."}}` with the same X-Request-ID header.


## Orders and payments

Existing local environments must add `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test` for the isolated evaluator and run `npm.cmd run generate` and `npm.cmd run db` before startup. The evaluation key is public. Use a separate random private secret outside evaluation.

With the actors above, place an order, sign a mock payment and accept it in PowerShell 7.

```powershell
$headers=@{Authorization="Bearer $($actors.customers[0].token)";'Idempotency-Key'=[guid]::NewGuid().ToString()}
$body=@{restaurant_id=$actors.restaurants[0].id;items=@(@{name='Rice';quantity=2;unit_price=250})} | ConvertTo-Json -Depth 5
$order=Invoke-RestMethod "$base/api/orders" -Method Post -ContentType application/json -Headers $headers -Body $body
$event=@{id=[guid]::NewGuid().ToString();type='payment.succeeded';data=@{order_id=$order.id;amount=$order.total}} | ConvertTo-Json -Compress
$t=[DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$utf8=[Text.Encoding]::UTF8
$key=$utf8.GetBytes('whsec_aiopen_r2_test')
$hex=[Convert]::ToHexString([Security.Cryptography.HMACSHA256]::HashData($key,$utf8.GetBytes("$t.$event")))
Invoke-RestMethod "$base/api/payments/webhook" -Method Post -ContentType application/json -Headers @{'X-Signature'="t=$t,v1=$hex"} -Body $utf8.GetBytes($event)
$restaurant=@{Authorization="Bearer $($actors.restaurants[0].token)"}
Invoke-RestMethod "$base/api/orders/$($order.id)/status" -Method Post -ContentType application/json -Headers $restaurant -Body '{"status":"ACCEPTED"}'
Invoke-RestMethod "$base/api/orders/$($order.id)" -Headers $headers
```

Prices, totals and webhook amounts are positive integer INR paise. 500 means ₹5.00. The assignment has no menu contract, so customers supply mock line prices. The API computes totals. Replace client prices with trusted catalog lookups before accepting real money. See [business rules and replay policy](ARCHITECTURE.md#phase-2-contract).
## Rider location

Send a rider Bearer token and JSON such as `{"lat":28.6139,"lng":77.209,"sequence":1}` to `POST /api/riders/:id/location` every five seconds. Replace :id with the token owner's rider UUID. Increase sequence on each new sample. A response of `{"accepted":false}` means the server ignored that sample. See the [Phase 3 contract](ARCHITECTURE.md#phase-3-rider-location-and-presence) for presence, reconnection and discovery behavior.
## Dispatch worker

After migration, run `npm.cmd run worker` in a separate terminal alongside `npm.cmd run api`. Both processes use the same DATABASE_URL and REDIS_URL. A READY order dispatches to riders who have recently sent a location ping near the restaurant. Poll `GET /api/riders/:id/offers` with the rider's token, then call `POST /api/riders/:id/offers/:offerId/accept` or `POST /api/riders/:id/offers/:offerId/decline`. A successful acceptance leaves the order READY for pickup. See the [dispatch architecture](ARCHITECTURE.md#phase-4-dispatch) for expiry, retries and cancellation policy.
## Track an order

Run the API and worker after migrating, then open the stream with an authorized token.

```powershell
curl.exe -N -H "Authorization: Bearer $token" "http://localhost:3000/api/orders/$orderId/track"
```

Browser clients use `fetch` and read `response.body` as an SSE stream. Evaluation uses an Authorization Bearer header. Account tracking uses the same-origin session cookie. Abort when leaving the page. On reconnect, reopen the authenticated request and use its new snapshot as the baseline. Leave proxy buffering and compression disabled for the SSE route. The [tracking contract](ARCHITECTURE.md#phase-5-tracking-and-eta) documents event fields, permissions and ETA settings.
## Frontend setup and guided demo

Install dependencies, configure `.env`, and run `npm.cmd run generate` and `npm.cmd run db`. Run `npm.cmd run api`, `npm.cmd run worker` and `npm.cmd run web` in separate terminals. The API and worker share PostgreSQL and Redis. Open the [Tomato Live home page](http://localhost:5173/).

- For evaluation, set `ENABLE_EVAL_HOOKS=true` and restart the API. Choose **Evaluation Demo**, then **Launch evaluation demo**. Select **Start Guided Live Demo** to run a fresh scenario. The automated player uses the actual API, worker, signed mock payment and tracking stream. Each restart gets new actors and orders.
- At **1×**, the guide first explains where to look, performs the action, then explains what changed. Follow the pointer and click rings to see which controls correspond to each request. The highlight then moves to the updated data. The player closes automatically after the final timeline check. Choose **0.8×** for extra reading time. **Chatterbox · English (female)** is the default voice. The guide plays short, bundled MP3s. Visitors need no voice API key, model download or Windows speech installation. Select an installed English voice under **Voice** to switch on the next line. If a recording cannot start, the guide falls back to browser speech or timed captions. Pause holds the narration and the next action while the real offer deadline continues. Resume checks for an available offer.
- After **Launch evaluation demo**, select **Copy workspace key** in the dashboard popup. Keep the key private. It grants all four demo views for eight hours from creation. To reopen the same orders in another tab or browser, visit `/evaluation`, paste it under **Workspace Access Key** and select **Open workspace**. Resuming keeps the original expiration. Previously issued individual evaluation JWTs still open just their actor's view. The guided player creates a separate scenario.
- For a persistent account, choose **Customer**, **Rider** or **Restaurant**. Create an account with a separate email per role. Choose **Use my current location** on localhost or HTTPS and allow browser access to fill both coordinates once. Review or edit the result before submitting. If access is blocked or you are away from the delivery or pickup point, enter coordinates manually. Rider signup does not start live tracking. Sign in at `/<role>/login`; the authenticated dashboard is `/<role>/dashboard`. Dashboards restore a valid session after reload.

To run a manual evaluation delivery:

1. In **Customer**, place an order with Demo kitchen 1 and select **Simulate payment**.
2. In **Rider**, select **Start location simulation**. It keeps sending real location pings while you switch workspaces.
3. In **Restaurant**, accept the paid order and select **Mark ready**. The separate worker generates the offer.
4. In **Rider**, accept the offer before its server deadline and confirm pickup.
5. In **Customer**, watch the location and ETA and ask a question in **Tomato Support**.
6. In **Rider**, complete delivery. In **Operations**, inspect the order count, events, capacity release and delay evidence.

To run a manual account delivery, create a restaurant, customer and rider in separate browser profiles. Use nearby coordinates. The rider selects **Share device location** or **Simulate location**. The customer selects the registered restaurant, places an order and selects **Simulate payment** when `ENABLE_ACCOUNT_MOCK_PAYMENTS=true`. Continue with restaurant acceptance, READY, the rider offer, pickup and delivery. The customer can follow the assigned rider and ask about the order.

For HTTPS hosting, run `npm.cmd run build` and serve `apps/web/dist` with an SPA fallback. Proxy `/api`, `/ready`, `/health`, `/docs` and `/openapi.json` to Express on the same origin, preserve the public Host, configure trusted proxy CIDRs for TLS termination and disable SSE buffering. Use private server-side secrets. Disable evaluation hooks and account mock checkout in deployments serving real traffic. Live payment processing, email verification and password recovery are outside this implementation.

### Admin access

Open `/admin` to sign in. The first owner must register at `/admin/register` with a private setup code, name, unused email and password. The public registration page cannot generate the code. No account is selected as owner based solely on signup order.

For a fresh installation, supply a unique, private ADMIN_SETUP_CODE on the server for the first startup after running the migrations. The API imports a salted Argon2id hash into PostgreSQL if no owner or setup record exists. After verifying import, remove the temporary environment setting and retain your code privately until signup. The API clears its process variable but does not edit configuration files. Without a stored hash, first registration stays closed. The previous ADMIN_OWNER_SETUP_HASH setting is retired. Restarting or changing the environment cannot overwrite a pending code or reactivate a used one. Existing admins keep their accounts and are never automatically promoted.

In **Operations center**, the owner selects **Invite admin**, enters the recipient's unused email and confirms their own password. Copy the code and send it privately. No automatic email is sent. The recipient opens `/admin/register`, provides the matching email, name and their own password, and pastes the code. Each invitation expires after 30 minutes and can be used once. Issuing another for the same email replaces the old one. Future sign-ins require only email and password. Invited admins cannot invite others. Previous CLI-generated invitations are invalid.

Limit access to the server, database, environment configuration and Windows account. A person with write access to the running application or database can bypass application-level authorization.

The dashboard at `/admin/dashboard` refreshes every five seconds. It shows registered account activity including the latest 60 orders, up to 1,000 riders and up to 1,000 restaurants. Check **Riders** to see who is carrying each active order. Evaluation deliveries stay in their own workspace at `/workspace/operations`. Old links to `/workspace/admin` redirect there.

### Customer support with Gemini, Groq or OpenAI

For Gemini set `SUPPORT_PROVIDER=gemini` and `GEMINI_API_KEY` in the private server-side root `.env`, then restart the API. The default model is `gemini-3.1-flash-lite`, configurable via `GEMINI_MODEL`. The app uses Google's [Chat Completions compatibility endpoint](https://ai.google.dev/gemini-api/docs/openai). Only Gemini receives support requests in this mode. A normal exchange uses two requests. If validation rejects the first draft, Gemini gets one rewrite attempt with the same evidence and time budget. A missing key or an unsuccessful request triggers the deterministic order-record fallback. Check the [Gemini API terms](https://ai.google.dev/gemini-api/terms) and your project quota before enabling this for real customer data. Auto mode keeps its existing Groq and OpenAI selection logic.

For the Groq free plan, create a key in [Groq Console](https://console.groq.com/keys) and set these values in the root private `.env`. Restart the API after saving. Keep credentials out of Vite, Git and chat.

```dotenv
SUPPORT_PROVIDER=groq
GROQ_API_KEY=
GROQ_MODEL=openai/gpt-oss-120b
```

The model ID names an open-weight model hosted by Groq. Only Groq receives requests in this mode. Missing keys, quota errors and invalid responses go to local order records. A successful support answer uses two Groq requests. Check your [Groq account limits](https://console.groq.com/settings/limits) before a demo. Keep the organization on the free plan to avoid paid usage.

To switch back explicitly set `SUPPORT_PROVIDER=openai` with `OPENAI_API_KEY` and optional `OPENAI_MODEL` (default `gpt-4.1-mini`). In auto mode or when no provider is specified, startup selects the first configured key in Groq, OpenAI, custom order. A custom provider requires SUPPORT_LLM_URL, SUPPORT_LLM_MODEL and SUPPORT_LLM_KEY together. Runtime failures never switch providers.

In either an evaluation workspace or a registered customer dashboard, select an order, ask whether payment went through and whether a rider is assigned, then ask "And now?" **Tomato Support** shows an AI disclosure and timestamps. In a demo workspace, expand **View AI details** under a reply to see only the provider. Older replies may show “Not recorded” when the provider is unknown. Registered customer dashboards keep these labels hidden. A guided demo also asks one support question. Both modes use the same configured provider and can incur API charges. Keep public evaluation deployments isolated and monitor usage. The app limits support to 15 questions per customer per minute. Provider quotas apply separately. Short rechecks such as “What about now?” reuse the last topics and look up the current values.

### Saved order conversations

Run `npm run generate` and `npm run db` after updating the backend, then restart the API. Select an order and ask a question. Refresh or reopen that order as the same customer to see saved messages. Use **Show earlier messages** for conversations longer than 30 exchanges. In evaluation mode, resume the same workspace while its credentials are valid. Anyone holding its workspace key can access the demo conversation.

PostgreSQL retains completed questions and replies with the order, including local fallback answers. Old browser-only conversations cannot be recovered. The API sends the current question, selected order ID, stage and timing context, the latest three saved questions and replies for this order, and relevant tool results to the configured provider. Avoid entering secrets or personal details into chat. See [support and delay behavior](ARCHITECTURE.md#phase-6-support-and-delay-classification).

## HTTP simulator and invariant audit

Use a disposable PostgreSQL schema and a dedicated Redis database for each run. The API, worker and simulator must point at the same run environment, including DATABASE_URL for the simulator's read-only audit. Keep other workers off that Redis queue. Enable the evaluation hook and load PAYMENT_WEBHOOK_SECRET in the API and simulator shells. The simulator posts actors to the evaluator endpoint and uses HTTP for all mutations. Its only database access is a read-only post-run audit.

```powershell
npm.cmd run simulate -- --orders 200 --arrival-seconds 45 --riders 100 --seed 42 --concurrency 32 --url http://127.0.0.1:3000 --output load-200.json
npm.cmd run simulate -- --orders 300 --arrival-seconds 110 --riders 100 --seed 42 --concurrency 32 --url http://127.0.0.1:3000 --output load-300.json
npm.cmd run simulate -- --mode adversarial --seed 42 --concurrency 32 --url http://127.0.0.1:3000 --output adversarial.json
```

The load simulator uses ten restaurants and 200 customers by default. Configure counts with --restaurants and --customers, and the post-arrival drain with --drain-seconds. All riders have capacity two. The seed controls the order mix, coordinates and synthetic wait times. Each run still uses new actor UUIDs and real wall-clock scheduling. Delivery takes a synthetic 14 to 28 seconds after pickup. The adversarial run uses one rider and four orders so saturation is reproducible. It waits for the server's actual 30-second offer deadline.

Request metrics cover response-body completion and separately record waiting in the client's concurrency queue. The report distinguishes creation and delivery in the first 120 seconds and verifies committed assignments and capacity in PostgreSQL. See [performance report](docs/PERFORMANCE.md) for measured results and limits.
## Bonus policies and hardening

Apply the route-batch migration before starting the new API and worker. Rate limiting is active by default. To exercise the optional dispatch policies in an isolated environment, set `ENABLE_ROUTE_BATCHING=true` and `ENABLE_SURGE_DISPATCH=true` for both processes. The evaluator flag keeps the documented public actor endpoint and increases only the authenticated order-creation quota.

Use exact comma-separated origins in CORS_ORIGINS when the frontend and API use different origins. Configure TRUST_PROXY_CIDRS only for controlled reverse proxies that overwrite inbound forwarding headers, and keep Express private behind them. Otherwise client IPs use the socket peer. Admins can request `GET /api/admin/metrics` with an admin Bearer token. It returns process-local HTTP counts and latency buckets, active SSE connections, Redis status, and the worker's recent queue sample. Enable HTTP_LOG_REQUESTS for structured request logs. Exceptions and lifecycle events use JSON logs even when successful requests are omitted.

The API liveness endpoint checks the process and readiness checks PostgreSQL schema access and Redis. Monitor the worker heartbeat separately from API readiness. Run both processes with a bounded termination grace period and configure PostgreSQL connection_limit and pool_timeout in DATABASE_URL for the available connection budget. Keep JWT and webhook keys separate and private outside the isolated evaluator. See [rate limits and route policies](ARCHITECTURE.md#phase-9-rate-limits-and-dispatch-policies).

### Managing admins and following busy orders

Sign in as the owner at `/admin/dashboard`. **Admin access** shows your invitations and registered admins. **Revoke invitation** invalidates an unused code. **Remove admin** permanently deletes that invited login after you confirm with your owner password. Existing order history remains. Rejoining requires a new invitation. The owner cannot remove themselves.

**Recent operations** shows ten distinct orders at a time, sorted by latest activity. Search by full ID or prefix (for example `#E7FCEC5`), filter by current status, and expand a row for its full ID and newest-first timeline. Timestamps use your browser's time zone. Opening a timeline or browsing older pages pauses polling. **Go live** returns to the newest page with your filters. Orders updated while browsing can move ahead of the current page. Use ID search to follow a specific order.

## Simulation Lab

Run the API, the worker and the web app from the same checkout. Enable `ENABLE_EVAL_HOOKS=true` on both server processes in an isolated evaluation environment. The worker sends HTTP requests to the API on 127.0.0.1 at the configured PORT, so both need the same network namespace, port, database, Redis and signing configuration. Keep evaluation hooks off on a production installation.

Choose **Launch evaluation demo → Simulation Lab** at `/workspace/simulation-lab`. A workspace that predates the lab or lost its Redis membership can be reopened with its existing workspace key. The product walkthrough remains separate.

- **Preview 5 engineering tests** opens the plan. Choose **Start engineering demo** to run it, or **Evaluate all 11 scenarios** to preview the full suite. Each scenario explains its inputs, expected outcome and measured results on screen. The original Guided Live Demo continues to use its own recordings.
- **Order engine** sends the configured number of checkouts for a single key. Automatic mode verifies authorization, a changed payload, unpaid acceptance, tracking and delivery. Interactive mode accepts manual transition attempts for up to three minutes.
- **Live fleet** uses five-second pings and waits for real offline exclusion. In interactive mode choose a rider to stop or resume pings. Reconnecting the first rider before the deadline can leave the silence check unverified.
- **Dispatch arena**, **Offer timeout** and **Concurrency battle** exercise nearest selection, actual expiration, concurrent acceptance, capacity and conflicting transitions.
- **Payment security** shows a ₹249 Garden bowl and explains the 13 requests. One creates the order, four test invalid notices and eight repeat one signed confirmation. A successful test blocks 11 requests and stores one payment before cleanup. **AI inspector** sends a preset question to the configured provider against a private test order. This may consume provider quota. Fallback is identified and the native AI check is marked skipped.
- **Bonus lab** lets you move a second pickup, wait for a surge expansion or inspect rate rejections. The load and race screens have a per-run dispatch switch. Production dispatch settings stay unchanged.
- **Peak hour** has quick (10), standard (200), evaluator (300) and configurable workloads. The evaluator preset schedules 300 orders over 110 seconds and allows deliveries to continue after the two-minute creation window. Low rider counts may leave orders unfinished and produce a failed report.
- **Run complete evaluation** combines the functional checks and the standard 200-order workload. Choose Peak hour → Evaluator separately for the 300-order test. One run at a time is allowed across all demo sessions. Use Stop run to cancel. After refreshing, open View active run or Latest report. The latest run remains available for one hour or until replaced. Download JSON for details or use Print / Save PDF for a summary.

The CLI simulator remains available through `npm run simulate`. Map movement is interpolated between actual simulator pings. Routes are straight-line models. The diagrams illustrate request flow. The counters, HTTP evidence and pass/fail checks use actual results.
