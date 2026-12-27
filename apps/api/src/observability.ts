import type { RequestHandler } from "express";

export function log(
  level: "info" | "error",
  event: string,
  fields: Record<string, unknown> = {},
) {
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    event,
    ...fields,
  });
  if (level === "error") console.error(line);
  else console.log(line);
}

const bounds = [10, 25, 50, 100, 250, 500, 1000, 5000];
const methods = new Set(["GET", "POST", "OPTIONS", "HEAD"]);
type RouteStats = {
  requests: number;
  total_ms: number;
  classes: Record<string, number>;
  buckets: number[];
};

export class HttpMetrics {
  private routes = new Map<string, RouteStats>();
  collect(logSuccess: boolean): RequestHandler {
    return (req, res, next) => {
      const started = performance.now();
      let recorded = false;
      function statusClass(code: number) {
        return Math.floor(code / 100) + "xx";
      }
      const record = (closed: boolean) => {
        if (recorded) return;
        recorded = true;
        const path =
          typeof req.route?.path === "string" ? req.route.path : "unmatched";
        const method = methods.has(req.method) ? req.method : "OTHER";
        const route = method + " " + path;
        const code = closed ? 499 : res.statusCode;
        const elapsed = performance.now() - started;
        const stats = this.routes.get(route) ?? {
          requests: 0,
          total_ms: 0,
          classes: {},
          buckets: Array<number>(bounds.length + 1).fill(0),
        };
        const bucket = bounds.findIndex((value) => elapsed <= value);
        stats.requests++;
        stats.total_ms += elapsed;
        stats.classes[statusClass(code)] =
          (stats.classes[statusClass(code)] ?? 0) + 1;
        stats.buckets[bucket < 0 ? bounds.length : bucket]++;
        this.routes.set(route, stats);
        if (logSuccess || code >= 500) {
          log(code >= 500 ? "error" : "info", "http_request", {
            method,
            route: path,
            status: code,
            duration_ms: Math.round(elapsed),
            request_id: res.get("X-Request-ID"),
          });
        }
      };
      res.once("finish", () => record(false));
      res.once("close", () => record(!res.writableFinished));
      next();
    };
  }
  snapshot() {
    return {
      latency_buckets_ms: [...bounds, "+Inf"],
      routes: Object.fromEntries(this.routes),
    };
  }
}
