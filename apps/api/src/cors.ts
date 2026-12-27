import type { RequestHandler } from "express";
import { browserOrigin, Failure } from "./auth.js";

export function restrictOrigins(allowed: string[]): RequestHandler {
  const origins = new Set(allowed);
  return (req, res, next) => {
    const origin = req.get("Origin");
    if (!origin) {
      next();
      return;
    }
    res.vary("Origin");
    if (!origins.has(origin) && origin !== browserOrigin(req))
      throw new Failure(403, "ORIGIN_NOT_ALLOWED");
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Access-Control-Expose-Headers", "Retry-After, X-Request-ID");
    if (req.method === "OPTIONS" && req.get("Access-Control-Request-Method")) {
      res.set("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
      res.set(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Idempotency-Key, X-Signature",
      );
      res.set("Access-Control-Max-Age", "600").sendStatus(204);
      return;
    }
    next();
  };
}
