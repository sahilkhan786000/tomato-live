import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Redis } from "ioredis";
import { accountScope, Failure } from "./auth.js";

const fixedWindow = `
local blocked = 0
for i, key in ipairs(KEYS) do
  local current = tonumber(redis.call('GET', key) or '0')
  if current >= tonumber(ARGV[i]) then
    blocked = math.max(blocked, 1, redis.call('PTTL', key))
  end
end
if blocked > 0 then return blocked end
for _, key in ipairs(KEYS) do
  local count = redis.call('INCR', key)
  if count == 1 then redis.call('PEXPIRE', key, ARGV[#KEYS + 1]) end
end
return 0
`;

export class RateLimiter {
  constructor(private redis: Redis) {}
  async check(keys: string[], limits: number[], windowMs = 60000) {
    try {
      const wait = await this.redis.eval(
        fixedWindow,
        keys.length,
        ...keys.map((key) => "tomato:limit:" + key),
        ...limits,
        windowMs,
      );
      if (typeof wait !== "number")
        throw new Error("Invalid rate limit result");
      return Math.ceil(wait / 1000);
    } catch {
      throw new Failure(503, "RATE_LIMIT_UNAVAILABLE");
    }
  }
  private client(req: Request) {
    return createHash("sha256")
      .update(req.ip ?? "unknown")
      .digest("hex")
      .slice(0, 32);
  }
  private reject(res: Response, retry: number) {
    res.set("Retry-After", String(retry));
    throw new Failure(429, "RATE_LIMITED");
  }
  async invalidAuth(req: Request, res: Response) {
    let retry: number;
    try {
      retry = await this.check(["auth:" + this.client(req)], [60]);
    } catch {
      return;
    } // A Redis outage still leaves the request unauthenticated.
    if (retry) this.reject(res, retry);
  }
  actor(
    name: "order" | "location" | "offer" | "support",
    limit: number,
  ): RequestHandler {
    return async (_req, res, next) => {
      const retry = await this.check(
        [name + ":" + res.locals.user.id],
        [
          name === "order" && res.locals.user.demoScope === accountScope
            ? Math.min(limit, 30)
            : limit,
        ],
      );
      if (retry) this.reject(res, retry);
      next();
    };
  }
  publicProvision(name: "eval" | "demo" | "resume"): RequestHandler {
    return async (req, res, next) => {
      const retry = await this.check(
        [name + ":" + this.client(req), name + ":global"],
        [10, 60],
      );
      if (retry) this.reject(res, retry);
      next();
    };
  }
  credentials(): RequestHandler {
    return async (req, res, next) => {
      const retry = await this.check(
        ["account:" + this.client(req), "account:global"],
        [20, 120],
      );
      if (retry) this.reject(res, retry);
      next();
    };
  }
}
