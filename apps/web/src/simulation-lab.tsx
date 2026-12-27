import { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  Download,
  FlaskConical,
  Play,
  Printer,
  Square,
} from "lucide-react";
import { api, ApiError, followFrames } from "./api";
import { Button } from "./components/ui/button";
import { Heading, ErrorNote, Skeleton, short } from "./ui";
import {
  catalog,
  defaults,
  isActive,
  duration,
  type Scenario,
  type Options,
  type Snapshot,
  type Run,
} from "./lab-model";
import { Evidence } from "./lab-evidence";
import { ScenarioGuide, outcome } from "./lab-guide";
import { LabMap } from "./lab-map";
import { Monitor, Flow } from "./lab-monitor";
import "./lab.css";
const url = "/demo/lab";
const all = Object.keys(catalog) as Scenario[];
const groups = [
  [
    "Core systems",
    "engine",
    "payment",
    "fleet",
    "dispatch",
    "expiry",
    "support",
  ],
  ["Load & concurrency", "race", "load"],
  ["Bonus lab", "batch", "surge", "limit"],
] as const;

function Setup({
  o,
  set,
  start,
  busy,
}: {
  o: Options;
  set: (o: Options) => void;
  start: () => void;
  busy: boolean;
}) {
  const [Icon, name, code, desc] = catalog[o.scenario];
  const update = (part: Partial<Options>) => set({ ...o, ...part });
  const number = (
    key:
      | "orders"
      | "riders"
      | "requests"
      | "seed"
      | "concurrency"
      | "radius"
      | "offset",
    label: string,
    min: number,
    max: number,
    step = 1,
  ) => (
    <label>
      {label}
      <input
        required
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isNaN(o[key]) ? "" : o[key]}
        onChange={(e) => update({ [key]: e.target.valueAsNumber })}
      />
    </label>
  );
  const load = o.scenario === "load";
  return (
    <form
      className="panel lab-setup"
      onSubmit={(e) => {
        e.preventDefault();
        start();
      }}
    >
      <span className="lab-kicker">
        <Icon size={20} />
        {code}
      </span>
      <h2>{name}</h2>
      <p className="muted">{desc}</p>
      {load && (
        <div className="lab-pills">
          {(
            [
              ["Quick", 10, 5],
              ["Standard", 200, 100],
              ["Evaluator", 300, 100],
            ] as const
          ).map(([label, orders, riders]) => (
            <button
              type="button"
              key={label}
              aria-pressed={orders === o.orders && riders === o.riders}
              onClick={() => update({ orders, riders })}
            >
              {label} · {orders}
            </button>
          ))}
        </div>
      )}
      {o.scenario === "batch" && (
        <>
          <LabMap
            offset={Number.isFinite(o.offset) ? o.offset : 0.15}
            onChange={(offset) => update({ offset })}
          />
          <p className="fine muted">
            Drag stop 2 north or south to change the pickup. The dashed line is
            the original direct route. Distances are modeled.
          </p>
        </>
      )}
      <div className="lab-fields">
        {load && number("orders", "Orders", 1, 300)}
        {(load || o.scenario === "fleet") &&
          number("riders", "Moving riders", 1, 100)}
        {load && number("seed", "Seed for repeatable inputs", 0, 999999)}
        {(load || ["engine", "limit"].includes(o.scenario)) &&
          number("concurrency", "Maximum simultaneous requests", 1, 32)}
        {["engine", "limit"].includes(o.scenario) &&
          number(
            "requests",
            o.scenario === "engine" ? "Checkout attempts" : "Location updates",
            2,
            100,
          )}
        {o.scenario === "fleet" &&
          number("radius", "Search radius (km)", 0.1, 10, 0.1)}
        {o.scenario === "batch" &&
          number("offset", "Second pickup offset (km)", 0, 5, 0.01)}
      </div>
      {o.scenario === "support" && (
        <label>
          Ask Tomato Support
          <select
            value={o.question}
            onChange={(e) => update({ question: e.target.value })}
          >
            {[
              "Where is my order?",
              "Why is my order late?",
              "What is my ETA?",
              "Has a rider been assigned?",
            ].map((q) => (
              <option key={q}>{q}</option>
            ))}
          </select>
        </label>
      )}
      {["engine", "fleet", "dispatch"].includes(o.scenario) && (
        <label className="lab-switch">
          <input
            type="checkbox"
            checked={o.manual}
            onChange={(e) => update({ manual: e.target.checked })}
          />
          Interactive controls ·{" "}
          {o.scenario === "dispatch"
            ? "30 seconds to respond"
            : o.scenario === "fleet"
              ? "2 minute session"
              : "3 minute session"}
        </label>
      )}
      {(load || o.scenario === "race") && (
        <label className="lab-switch">
          <input
            type="checkbox"
            checked={o.bonuses}
            onChange={(e) => update({ bonuses: e.target.checked })}
          />
          Use route batching and surge in this run
        </label>
      )}
      <ScenarioGuide options={o} stage={o.scenario} />
      <p className="lab-hint">
        {load
          ? "Capacity 2 · Pings every 5 s · " +
            (o.orders === 300
              ? "110"
              : Math.min(90, Math.max(3, Math.ceil(o.orders * 0.25)))) +
            " s arrival schedule. Orders still in progress get up to 100 seconds to finish."
          : o.scenario === "all"
            ? "Allow several minutes. Results distinguish failed checks from unavailable services. This includes one support question."
            : "Runs with new test accounts. Your workspace orders stay separate."}
      </p>
      <Button disabled={busy}>
        <Play size={16} />
        Start{" "}
        {o.scenario === "tour"
          ? "engineering demo"
          : o.scenario === "all"
            ? "evaluation"
            : "simulation"}
      </Button>
    </form>
  );
}

function Overview({ choose }: { choose: (s: Scenario) => void }) {
  return (
    <>
      <div className="lab-banner">
        <div>
          <span className="lab-kicker">
            <FlaskConical size={16} /> Engineering demo
          </span>
          <h2>What happens behind a delivery?</h2>
          <p>
            Watch five automatic tests show how Tomato Live handles repeat
            orders, payment fraud, rider assignment, shared routes and request
            limits.
          </p>
          <Button onClick={() => choose("tour")}>
            Preview 5 engineering tests <ArrowRight size={16} />
          </Button>
        </div>
        <Flow />
      </div>
      {groups.map(([name, ...entries]) => (
        <section className="lab-group" key={name}>
          <h2>{name}</h2>
          <div className="lab-cards">
            {entries.map((s) => {
              const [Icon, title, code, desc] = catalog[s];
              return (
                <button key={s} onClick={() => choose(s)} className="lab-card">
                  <span>
                    <i>
                      <Icon size={21} />
                    </i>
                    <small>{code}</small>
                    <ChevronRight size={16} />
                  </span>
                  <strong>{title}</strong>
                  <p>{desc}</p>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </>
  );
}

function Results({ run }: { run: Run }) {
  function save() {
    const link = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(run, null, 2)], { type: "application/json" }),
    );
    link.href = url;
    link.download = "tomato-lab-" + run.id + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return (
    <section className="panel lab-report">
      <div className="lab-bar">
        <h2>Evaluation report</h2>
        <div className="row wrap">
          <button className="text-link" onClick={save}>
            <Download size={15} />
            JSON
          </button>
          <button className="text-link" onClick={() => window.print()}>
            <Printer size={15} />
            Print / Save PDF
          </button>
        </div>
      </div>
      <p className="muted fine">
        {new Date(run.started).toLocaleString()} · Run {short(run.id)} · Seed{" "}
        {run.options.seed}
      </p>
      <p>Open a test to compare the plan with the recorded results.</p>
      <div className="lab-tally">
        {["passed", "failed", "skipped", "stopped"].map((status) => {
          const count = run.checks.filter((c) => c.status === status).length;
          return count ? (
            <span key={status} className={"lab-tag " + status}>
              {count} {status}
            </span>
          ) : null;
        })}
      </div>
      {run.checks.map((c) => (
        <details key={c.name}>
          <summary>
            <span className={"lab-tag " + c.status}>
              {c.status === "passed" && <Check size={13} />}
              {c.status}
            </span>{" "}
            {catalog[c.name][1]}
            <span>{outcome(c, run.reports[c.name])}</span>
          </summary>
          <ScenarioGuide
            options={run.options}
            stage={c.name}
            details={run.reports[c.name]}
          />
          <Evidence stage={c.name} details={run.reports[c.name]} />
          <details>
            <summary>Technical evidence (JSON)</summary>
            <pre>{JSON.stringify(run.reports[c.name], null, 2)}</pre>
          </details>
        </details>
      ))}
      {run.status === "interrupted" && (
        <p role="alert">
          The worker lost its lease. No verification is available for the
          unfinished stage.
        </p>
      )}
    </section>
  );
}

export default function SimulationLab({ token }: { token: string }) {
  const [options, set] = useState<Options>(),
    [page, show] = useState<"home" | "setup" | "run">("home");
  const [stream, connected] = useState(false);
  const cache = useQueryClient(),
    key = ["lab", token];
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api<Snapshot>(url, { token, signal }),
    refetchInterval: (q) => (q.state.error ? false : stream ? 10000 : 2500),
    refetchOnWindowFocus: true,
    gcTime: 0,
  });
  const restore = useMutation({
    mutationFn: async (key: string) => {
      await api("/demo/resume", { method: "POST", token: key });
      await query.refetch();
    },
  });
  const data = query.data,
    run = data?.run,
    active = isActive(run),
    id = active ? run?.id : undefined;
  const start = useMutation({
    mutationFn: (body: Options) =>
      api<Snapshot>(url, { method: "POST", token, body }),
    onSuccess: async (data) => {
      await cache.cancelQueries({ queryKey: key });
      cache.setQueryData(key, data);
      show("run");
      window.scrollTo(0, 0);
    },
  });
  const control = useMutation({
    mutationFn: (body: { action: string; rider?: number }) =>
      api<void>(url + "/control", {
        method: "POST",
        token,
        body: { ...body, id },
      }),
  });
  useEffect(() => {
    if (!id) return;
    const ac = new AbortController();
    const listen = async () => {
      while (!ac.signal.aborted) {
        try {
          await followFrames<Run>(
            url + "/stream",
            token,
            ac.signal,
            (_, next) => {
              if (next.id === id && !ac.signal.aborted) {
                connected(true);
                cache.setQueryData(["lab", token], {
                  online: true,
                  busy: false,
                  run: next,
                });
              }
            },
            1048576,
          );
        } catch {
          /* Query polling remains active during a stream interruption. */
        }
        if (ac.signal.aborted) break;
        connected(false);
        void cache.invalidateQueries({ queryKey: ["lab", token] });
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    };
    void listen();
    return () => {
      ac.abort();
      connected(false);
    };
  }, [token, id, cache]);
  const choose = (s: Scenario) => {
    set(defaults(s));
    show("setup");
    start.reset();
    control.reset();
    window.scrollTo(0, 0);
  };
  const home = () => {
    show("home");

    window.scrollTo(0, 0);
  };
  if (
    query.error instanceof ApiError &&
    query.error.code === "LAB_SESSION_REQUIRED"
  )
    return (
      <div className="lab">
        <Heading
          title="Simulation Lab"
          eyebrow="Evaluation workspace"
          detail="This session started before lab access was enabled or its membership expired."
        />
        <form
          className="panel lab-setup"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            restore.mutate(String(new FormData(form).get("key")).trim());
            form.reset();
          }}
        >
          <label>
            Restore lab access with this workspace’s key
            <input
              name="key"
              required
              type="password"
              autoComplete="off"
              placeholder="tlw_…"
            />
          </label>
          <Button disabled={restore.isPending}>Restore access</Button>
          <ErrorNote error={restore.error} />
          {restore.isSuccess && (
            <p role="status">
              Use the key from the workspace open in this tab.
            </p>
          )}
          <p className="muted">
            You can also{" "}
            <a
              href="/evaluation"
              className="text-link"
              target="_blank"
              rel="noreferrer"
            >
              launch a fresh evaluation demo in another tab
            </a>
            . This workspace will stay open.
          </p>
        </form>
      </div>
    );
  return (
    <div className="lab">
      <Heading
        eyebrow="Evaluation workspace"
        title="Simulation Lab"
        detail="Choose a test to see what goes in, what should happen and what the server actually did."
        action={
          <div className="row wrap">
            {page === "home" ? (
              <Button onClick={() => choose("all")} disabled={active}>
                <Play size={15} />
                Evaluate all 11 scenarios
              </Button>
            ) : (
              <button className="text-link" onClick={home}>
                <ArrowLeft size={15} />
                All scenarios
              </button>
            )}
          </div>
        }
      />
      <div className="lab-bar lab-status">
        <span className={"lab-tag " + (data?.online ? "passed" : "")}>
          {query.isPending
            ? "Connecting"
            : data?.online
              ? active
                ? stream
                  ? "Live stream"
                  : "Polling"
                : "Worker ready"
              : "Worker offline"}
        </span>
        {data?.busy && <span>Another workspace is running a simulation.</span>}
        {run && page !== "run" && (
          <button className="text-link" onClick={() => show("run")}>
            {active ? "View active run" : "Latest report"} ·{" "}
            {catalog[run.options.scenario][1]} <ArrowRight size={15} />
          </button>
        )}
        {page === "run" && run && (
          <span>
            {run.status} · {duration((run.ended ?? Date.now()) - run.started)}
          </span>
        )}
        {active && page === "run" && (
          <Button
            className="secondary"
            disabled={control.isPending}
            onClick={() => control.mutate({ action: "stop" })}
          >
            <Square size={14} />
            Stop run
          </Button>
        )}
      </div>
      <ErrorNote
        error={query.error ?? start.error ?? control.error}
        retry={() => void query.refetch()}
      />
      {query.isPending ? (
        <Skeleton />
      ) : page === "home" ? (
        <Overview choose={choose} />
      ) : page === "setup" && options ? (
        <div className="lab-layout">
          <Setup
            o={options}
            set={set}
            busy={!data?.online || data.busy || active || start.isPending}
            start={() => start.mutate(options)}
          />
          <section className="panel lab-links">
            <h3>Scenarios</h3>
            {all.map((s) => (
              <button
                key={s}
                aria-pressed={s === options.scenario}
                onClick={() => choose(s)}
              >
                {catalog[s][1]}
                <ChevronRight size={15} />
              </button>
            ))}
          </section>
        </div>
      ) : run ? (
        <>
          <Monitor
            key={run.id + run.stage}
            run={run}
            send={(action, rider) => control.mutate({ action, rider })}
          />
          {run.checks.length > 0 || !active ? <Results run={run} /> : null}
          {!active && (
            <Button
              onClick={() => {
                set(run.options);
                show("setup");
              }}
            >
              Run again <ArrowRight size={15} />
            </Button>
          )}
        </>
      ) : (
        <p>Reports remain available in this workspace for one hour.</p>
      )}
    </div>
  );
}
