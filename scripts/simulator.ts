import "dotenv/config";
import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { runSimulation } from "../apps/api/src/simulation/run.js";
const { values } = parseArgs({
  options: {
    mode: { type: "string", default: "load" },
    orders: { type: "string" },
    riders: { type: "string" },
    restaurants: { type: "string" },
    customers: { type: "string" },
    seed: { type: "string", default: "42" },
    concurrency: { type: "string", default: "32" },
    "arrival-seconds": { type: "string" },
    "drain-seconds": { type: "string", default: "100" },
    url: { type: "string", default: "http://127.0.0.1:3000" },
    output: { type: "string", default: "simulation-report.json" },
  },
});
const mode = z.enum(["load", "adversarial"]).parse(values.mode);
const whole = (
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
) =>
  z.coerce
    .number()
    .int()
    .min(min)
    .max(max)
    .parse(value ?? fallback);
const tuning = {
  mode,
  orders: mode === "adversarial" ? 4 : whole(values.orders, 200, 1, 10000),
  riders: mode === "adversarial" ? 1 : whole(values.riders, 100, 1, 1000),
  restaurants: whole(
    values.restaurants,
    mode === "adversarial" ? 2 : 10,
    1,
    1000,
  ),
  customers: whole(values.customers, mode === "adversarial" ? 4 : 200, 1, 1000),
  concurrency: whole(values.concurrency, 32, 1, 256),
  seed: whole(values.seed, 42, 0, 4294967295),
  arrivalSeconds:
    mode === "adversarial"
      ? 0
      : whole(
          values["arrival-seconds"],
          values.orders === "300" ? 110 : 60,
          0,
          3600,
        ),
  drainSeconds: whole(values["drain-seconds"], 100, 10, 3600),
  pingSeconds: 5,
  offerPollSeconds: 1.25,
};
const target = new URL(z.string().url().parse(values.url));
if (
  !["http:", "https:"].includes(target.protocol) ||
  target.username ||
  target.password
)
  throw new Error("Choose an HTTP(S) API URL without credentials");
if (
  target.protocol === "http:" &&
  !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
)
  throw new Error("Use HTTPS for non-loopback runs");
const secret = z.string().min(16).parse(process.env.PAYMENT_WEBHOOK_SECRET);
const databaseUrl = z.string().url().parse(process.env.DATABASE_URL);
const { report, failed } = await runSimulation(
  tuning,
  target,
  secret,
  databaseUrl,
);
const { api, audit, runError, eventLoopGaps, auditError, adversarialChecks } =
  report;
await writeFile(
  values.output ?? "simulation-report.json",
  JSON.stringify(report, null, 2) + "\n",
  "utf8",
);
console.log(
  JSON.stringify(
    {
      configuration: tuning,
      lifecycle: report.lifecycle,
      api: { ...api, byRoute: undefined },
      audit,
      runError,
      eventLoopGaps,
      auditError,
      adversarialChecks,
    },
    null,
    2,
  ),
);
if (failed) process.exitCode = 1;
