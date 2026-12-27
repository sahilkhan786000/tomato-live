import { Evidence } from "./lab-evidence";
import { ScenarioGuide, PaymentEvidence, outcome } from "./lab-guide";
import { money } from "./ui";
import { useEffect, useState } from "react";
import { Activity, CheckCircle2, Pause, Play } from "lucide-react";
import {
  AreaChart,
  Area,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  CartesianGrid,
} from "recharts";
import { LabMap } from "./lab-map";
import {
  catalog,
  displayTime,
  duration,
  isActive,
  type Run,
  type Frame,
} from "./lab-model";
import { short, Skeleton, title } from "./ui";

export function Flow({
  labels = ["Requests", "API", "Database"],
  animate = true,
}: {
  labels?: string[];
  animate?: boolean;
}) {
  return (
    <svg
      className="lab-flow"
      viewBox="0 0 400 196"
      role="img"
      aria-label={labels.join(" to ")}
    >
      {[30, 60, 90, 120, 150].map((y, i) => {
        const path = "M40 " + y + " C115 " + y + " 115 90 185 90 L350 90";
        return (
          <g key={y}>
            <path d={path} fill="none" stroke="#7691af" opacity=".65" />
            <circle cx="40" cy={y} r="5" fill="#eec7a7" />
            {animate && (
              <circle r="3.6" fill="#ff8663">
                <animateMotion
                  path={path}
                  dur="3s"
                  begin={-i * 0.6 + "s"}
                  repeatCount="indefinite"
                />
              </circle>
            )}
          </g>
        );
      })}
      <rect
        x="163"
        y="56"
        width="68"
        height="68"
        rx="18"
        fill="#d93c2c"
        stroke="#f47b66"
      />
      <path
        d="M177 91h10l7-15 7 27 6-12h10"
        stroke="white"
        strokeWidth="3"
        fill="none"
      />
      <g fill="#254e4b" stroke="#77d3ae" strokeWidth="2">
        <path d="M314 71v37a26 8 0 0 0 52 0V71" />
        {[108, 96, 84, 72].map((y) => (
          <ellipse key={y} cx="340" cy={y} rx="26" ry="8" />
        ))}
      </g>
      {labels.map((s, i) => (
        <text
          key={i}
          fill="white"
          textAnchor="middle"
          x={[50, 196, 340][i]}
          y="181"
          fontSize="13"
        >
          {s}
        </text>
      ))}
    </svg>
  );
}

function Chart({
  series,
  metric,
  label,
}: {
  series: Frame[];
  metric: keyof Frame;
  label: string;
}) {
  return (
    <div className="lab-chart">
      <strong>{label}</strong>
      <ResponsiveContainer width="100%" height={146}>
        <AreaChart
          data={series}
          margin={{ top: 14, right: 14, bottom: 0, left: 0 }}
        >
          <CartesianGrid vertical={false} stroke="#efe9e4" />
          <YAxis
            width={40}
            tick={{ fontSize: 10 }}
            axisLine={false}
            tickLine={false}
          />
          <XAxis
            dataKey="at"
            tickFormatter={displayTime}
            tick={{ fontSize: 10 }}
            minTickGap={30}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip labelFormatter={(x) => displayTime(Number(x))} />
          <Area
            type="linear"
            dataKey={metric}
            name={label}
            stroke="#d43a28"
            fill="#ffe4de"
            isAnimationActive={false}
            strokeWidth={2}
            dot={series.length === 1}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

function History({ run }: { run: Run }) {
  const [point, select] = useState(-1);
  const [metric, set] = useState<keyof Frame>("rps");
  const rows = run.series,
    frame = rows.at(point);
  const metrics = {
    rps: "Requests / second",
    p95: "API p95 · ms (last 500)",
    dispatch: "Dispatch p95 · ms",
    load: "Occupied slots",
    pings: "Location pings",
    ready: "Waiting for riders",
    blocked: "Rate limited",
    delivered: "Delivered",
  };
  if (!frame) return null;
  return (
    <section className="panel">
      <div className="lab-bar">
        <h3>Performance</h3>
        <select
          aria-label="Performance chart"
          value={metric}
          onChange={(e) => set(e.target.value as keyof Frame)}
        >
          {Object.entries(metrics).map(([k, label]) => (
            <option value={k} key={k}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <Chart
        series={rows}
        metric={metric}
        label={metrics[metric as keyof typeof metrics]}
      />
      <label className="fine">
        Inspect a sample · {displayTime(frame.at)}
        <input
          type="range"
          min={0}
          max={rows.length - 1}
          value={point === -1 ? rows.length - 1 : point}
          onChange={(e) => select(+e.target.value)}
        />
      </label>
      <p className="fine muted">
        {frame.requests} requests · {frame.pings} pings · {frame.assigned}{" "}
        assigned · {frame.delivered} delivered
      </p>
      {point !== -1 && (
        <button className="text-link" onClick={() => select(-1)}>
          Latest sample
        </button>
      )}
    </section>
  );
}
export function Monitor({
  run,
  send,
}: {
  run: Run;
  send: (action: string, rider?: number) => void;
}) {
  const [now, setNow] = useState(Date.now),
    [paused, freeze] = useState<Run>(),
    [filter, search] = useState(""),
    [target, choose] = useState(0),
    [focus, follow] = useState("");
  const active = isActive(run);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  const stage = run.stage;
  if (!stage || !run.details) return <Skeleton />;
  const [, name, code, description] = catalog[stage],
    d = run.details,
    f = run.series.at(-1),
    o = run.options;
  const order = run.orders[0],
    frames = d.frames,
    live = active && o.manual;
  const end =
    d.deadline ??
    (order?.offer ? Date.parse(order.offer.expiresAt) : undefined);
  const check = run.checks.find((c) => c.name === stage);
  const count = d.burst?.sent ?? (stage === o.scenario ? o.requests : 85);
  const metrics: [string, string | number][] =
    stage === "payment" || stage === "support"
      ? []
      : stage === "engine"
        ? [
            ["Checkout attempts", d.checkout?.attempts ?? "—"],
            ["Orders created", f?.created ?? "—"],
            ["Payment", order ? (order.paid ? "Confirmed" : "Pending") : "—"],
          ]
        : stage === "limit"
          ? [
              ["Updates sent", d.burst?.sent ?? f?.requests ?? "—"],
              ["Accepted", d.burst?.allowed ?? f?.pings ?? "—"],
              ["Blocked", d.burst?.blocked ?? f?.blocked ?? "—"],
            ]
          : stage === "fleet"
            ? [
                ["Riders online", f?.online ?? "—"],
                ["Location updates", f?.pings ?? "—"],
                [
                  "Within " + o.radius + " km",
                  run.points.filter((p) => p.distance !== undefined).length,
                ],
              ]
            : stage === "dispatch" || stage === "expiry"
              ? [
                  ["Acceptance attempts", d.dispatch?.attempts ?? "—"],
                  ["Assignments", d.dispatch?.assignments ?? "—"],
                  ["Expired offers", f?.expired ?? "—"],
                ]
              : stage === "surge"
                ? [
                    ["Waiting orders", f?.ready ?? "—"],
                    ["Normal radius", d.radius ? d.radius + " km" : "—"],
                    [
                      "Expanded radius",
                      d.expanded ? d.expanded.toFixed(1) + " km" : "—",
                    ],
                  ]
                : stage === "batch"
                  ? [
                      [
                        "Extra distance",
                        d.score ? d.score.addedMeters + " m" : "—",
                      ],
                      [
                        "First order delay",
                        d.score ? d.score.anchorDelaySeconds + " s" : "—",
                      ],
                      ["Delivered", f?.delivered ?? "—"],
                    ]
                  : [
                      ["Orders created", f?.created ?? "—"],
                      ["Assigned", f?.assigned ?? "—"],
                      ["Delivered", f?.delivered ?? "—"],
                    ];
  const map = [
    "load",
    "dispatch",
    "fleet",
    "expiry",
    "batch",
    "surge",
    "race",
  ].includes(stage);
  const stages = o.scenario === "all" ? 11 : o.scenario === "tour" ? 5 : 1;
  const jobs = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
  const rows = (paused ?? run).events.filter((e) =>
    e.text.toLowerCase().includes(filter.toLowerCase()),
  );
  const eta = frames?.find((f) => f.eta != null);
  return (
    <div className="lab-monitor">
      <div className="lab-bar">
        <h2>{name}</h2>
        <strong className="lab-kicker">
          {stages > 1 && (
            <>
              Test {run.checks.length + (check ? 0 : 1)} of {stages} ·{" "}
            </>
          )}
          {code} ·{" "}
          {check ? title(check.status) : active ? "In progress" : "Stopped"}
        </strong>
      </div>
      <p className="muted">{description}</p>
      <div className={"lab-caption " + (check?.status ?? "")} role="status">
        {check?.status === "passed" ? (
          <CheckCircle2 size={20} />
        ) : (
          <Activity size={20} />
        )}
        {check
          ? outcome(check, d)
          : active
            ? (run.events[0]?.text ?? "Preparing test data…")
            : "This test ended before a result was recorded."}
      </div>
      <details className="lab-guide" open={stages > 1}>
        <summary>Test data and expected result</summary>
        <ScenarioGuide options={o} stage={stage} details={d} />
      </details>
      {!!metrics.length && (
        <div className="lab-stats lab-context-stats">
          {metrics.map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
      )}
      {stage === "load" && f && (
        <div className="lab-progress">
          {(["created", "delivered"] as const).map((k) => (
            <label key={k}>
              {title(k)} · {f[k]} / {o.orders}
              <progress max={o.orders} value={f[k]} />
            </label>
          ))}
        </div>
      )}
      <div className="lab-layout">
        <div className="lab-stack">
          <section className="panel lab-visual">
            {map ? (
              <>
                <LabMap run={run} focus={focus} />
                {focus && (
                  <button className="text-link" onClick={() => follow("")}>
                    #{short(focus)} · Return to fleet
                  </button>
                )}
                <p className="fine muted">
                  {stage === "batch"
                    ? "1–2 pickups · 3–4 deliveries · Dashed line shows the original route"
                    : "K · Kitchen area · Green idle · Purple carrying · Red highlighted offer or assignment · Interpolated between pings"}
                </p>
              </>
            ) : stage === "payment" ? (
              <PaymentEvidence details={d} finished={!!check || !active} />
            ) : null}
            {stage === "engine" && (
              <>
                <div className="lab-steps">
                  {jobs.map((s, i) => (
                    <span
                      key={s}
                      className={i <= jobs.indexOf(order?.status) ? "done" : ""}
                    >
                      {title(s)}
                    </span>
                  ))}
                </div>
                <p>
                  {d.checkout &&
                    d.checkout.quantity +
                      " × " +
                      d.checkout.item +
                      " · " +
                      money(d.checkout.total) +
                      " · "}
                  {order?.assigned ? "Rider assigned" : "No assignment"}
                </p>
                {eta && (
                  <p className="fine">
                    SSE · {frames?.length} recent frames ·{" "}
                    {eta.status === "DELIVERED"
                      ? "Delivered"
                      : "Last ETA " + eta.eta + " s"}
                  </p>
                )}
                {live && (
                  <div className="lab-pills">
                    {[
                      "pay",
                      "accept",
                      "ready",
                      "assign",
                      "pickup",
                      "deliver",
                      "cancel",
                    ].map((a) => (
                      <button key={a} onClick={() => send(a)}>
                        {title(a)}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {stage === "limit" && f && (
              <>
                <p>
                  One rider can send 60 updates per minute. HTTP 429 means the
                  server asked the rider to slow down. The bar shows how many of
                  the {count} planned updates were accepted.
                </p>
                <progress
                  aria-label="Accepted location updates"
                  max={count}
                  value={d.burst?.allowed ?? f.pings}
                />
                {d.resetAt && (
                  <p>Retry after {new Date(d.resetAt).toLocaleTimeString()}</p>
                )}
              </>
            )}
            {stage === "support" &&
              (d.support ? (
                <Evidence stage="support" details={d} />
              ) : (
                <p>
                  {active
                    ? "Checking the customer’s order records…"
                    : "No support response was recorded."}
                </p>
              ))}
            {stage === "fleet" && (
              <>
                <p>
                  Search radius {o.radius} km ·{" "}
                  {run.points.filter((p) => p.distance !== undefined).length}{" "}
                  nearby
                </p>
                {active && d.silentSince && (
                  <p>
                    Initial silence test ·{" "}
                    {d.offline
                      ? "Excluded after 60 s"
                      : d.muted?.includes(0)
                        ? duration(Math.max(0, d.silentSince + 60000 - now)) +
                          " remaining"
                        : "Rider reconnected"}
                  </p>
                )}
                {live && (
                  <div className="lab-pills">
                    <select
                      aria-label="Rider to control"
                      value={target}
                      onChange={(e) => choose(+e.target.value)}
                    >
                      {Array.from({ length: o.riders }, (_, i) => (
                        <option key={i} value={i}>
                          Rider {i + 1}
                        </option>
                      ))}
                    </select>
                    <button onClick={() => send("disconnect", target)}>
                      Stop pings
                    </button>
                    <button onClick={() => send("reconnect", target)}>
                      Reconnect
                    </button>
                  </div>
                )}
              </>
            )}
            {d.score && (
              <p>
                <strong>
                  {d.score.compatible ? "Compatible" : "Incompatible"}
                </strong>{" "}
                {d.policy && (
                  <>
                    {" "}
                    · The route may add up to {d.policy.maxAddedKm} km, with a
                    detour of at most {d.policy.maxDetourKm} km and a delay of
                    at most {d.policy.maxAnchorDelaySeconds} seconds for the
                    first customer.
                  </>
                )}
              </p>
            )}
            {d.expanded && (
              <p>
                {d.demand} requests · Normal {d.radius} km → surge{" "}
                {d.expanded.toFixed(1)} km after at least {d.threshold} seconds
              </p>
            )}
            {end && active && (
              <p className="lab-timer">
                Offer deadline · {duration(Math.max(0, end - now))} left
              </p>
            )}
            {live && stage === "dispatch" && !d.responded && (
              <div className="lab-pills">
                {["assign", "ignore", "decline"].map((a) => (
                  <button key={a} onClick={() => send(a)}>
                    {a === "assign" ? "Accept now" : title(a)}
                  </button>
                ))}
              </div>
            )}
            {f && (stage === "race" || stage === "load") && (
              <p className="muted fine">
                {f.load}/{f.potential} slots occupied · {f.ready} waiting ·{" "}
                {f.expired} expired · {f.batched} batched
              </p>
            )}
          </section>
          {check && stage !== "payment" && stage !== "support" && (
            <div className="panel">
              <Evidence stage={stage} details={run.reports[stage]} />
            </div>
          )}
          {!check && stage === "load" && d.result && (
            <section className="panel">
              <h3>Two-minute window</h3>
              <p>
                {d.result.lifecycle.generatedWithin120Seconds} generated ·{" "}
                {d.result.lifecycle.deliveredWithin120Seconds} delivered
              </p>
              {d.result.audit && (
                <p>
                  {d.result.audit.duplicateAssignmentOrders} duplicate
                  assignments · {d.result.audit.historical.overCapacityRiders}{" "}
                  riders over capacity
                </p>
              )}
            </section>
          )}
          <details className="panel lab-technical">
            <summary>Technical details · requests and response times</summary>
            <p>
              Expected rejections are deliberate tests of safeguards. Unexpected
              errors need investigation. The p95 time means 95% of requests
              finished within that many milliseconds.
            </p>
            {d.api && (
              <section className="panel">
                <h3>HTTP results</h3>
                <p>
                  {d.api.requestsPerSecond} req/s ·{" "}
                  {d.api.expectedBusinessRejections} expected rejections ·{" "}
                  {d.api.unexpectedFailures} unexpected errors
                </p>
                {d.api.latencyMs && (
                  <p>
                    p50 {d.api.latencyMs.p50} ms · p95 {d.api.latencyMs.p95} ms
                    · p99 {d.api.latencyMs.p99} ms
                  </p>
                )}
              </section>
            )}
            <History run={run} />
          </details>
        </div>
        <aside className="lab-stack">
          <section className="panel">
            <div className="lab-bar">
              <h3>What happened</h3>
              <button
                className="text-link"
                onClick={() => freeze(paused ? undefined : run)}
              >
                {paused ? (
                  <>
                    <Play size={14} />
                    Resume
                  </>
                ) : (
                  <>
                    <Pause size={14} />
                    Pause log
                  </>
                )}
              </button>
            </div>
            <input
              aria-label="Filter run log"
              value={filter}
              onChange={(e) => search(e.target.value)}
              placeholder="Filter events"
            />
            <div className="lab-log">
              {rows.map((e, i) => (
                <div key={i}>
                  <time>{displayTime(e.at)}</time>
                  {e.text}
                </div>
              ))}
            </div>
          </section>
          {stage !== "payment" && !!run.orders.length && (
            <section className="panel">
              <h3>Latest orders</h3>
              {run.orders.map((row) => (
                <div className="lab-line" title={row.id} key={row.id}>
                  <b>#{short(row.id)}</b>
                  {row.assigned || row.offer ? (
                    <small>
                      {row.assigned ? "Assigned" : "Offered"} · #
                      {short(row.assigned ?? row.offer!.riderId)}
                    </small>
                  ) : null}
                  {title(row.status)}{" "}
                  {row.paid && <CheckCircle2 size={14} aria-label="Paid" />}
                </div>
              ))}
            </section>
          )}
          {map && !!run.points.length && (
            <section className="panel">
              <h3>Nearest riders</h3>
              <p className="fine muted">
                Distances are from the test area center. Select a rider to
                follow them.
              </p>
              <div className="lab-log">
                {run.points
                  .filter((p) => p.distance !== undefined)
                  .sort((a, b) => a.distance! - b.distance!)
                  .map((p) => (
                    <button
                      type="button"
                      className="lab-line lab-focus"
                      aria-pressed={focus === p.id}
                      onClick={() => follow(focus === p.id ? "" : p.id)}
                      key={p.id}
                    >
                      <b>#{short(p.id)}</b>
                      {p.distance?.toFixed(2)} km · {p.load}/2
                    </button>
                  ))}
              </div>
            </section>
          )}
          <section className="panel">
            <h3>Recent requests</h3>
            {d.calls?.map((s, i) => (
              <div className="lab-line" key={i}>
                <span>
                  {s.route}
                  <br />
                  <small>{s.code}</small>
                </span>
                {s.ms} ms
              </div>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}
