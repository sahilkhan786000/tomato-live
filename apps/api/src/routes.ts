import express from "express";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { Failure } from "./auth.js";
import type { RequestHandler } from "express";
import type { RateLimiter } from "./rate-limit.js";
import type { Config } from "./config.js";
import { verifyEvent, receivePayment } from "./payments.js";
import {
  createOrder,
  getOrder,
  transition,
  keySchema,
  orderInput,
  statusInput,
} from "./orders.js";

function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) throw new Failure(400, "INVALID_INPUT");
  return result.data;
}
export function orderRoutes(
  db: PrismaClient,
  config: Config,
  auth: RequestHandler,
  limits: RateLimiter,
) {
  const router = express.Router();
  router.post(
    "/payments/webhook",
    express.raw({ type: "application/json", inflate: false, limit: "16kb" }),
    async (req, res) => {
      const event = verifyEvent(
        req.body,
        req.get("X-Signature"),
        config.PAYMENT_WEBHOOK_SECRET,
      );
      res.json(await receivePayment(db, event));
    },
  );
  const json = express.json({ limit: "64kb" });
  const uuid = z.string().uuid();
  router.post(
    "/orders",
    auth,
    limits.actor("order", config.ENABLE_EVAL_HOOKS ? 400 : 30),
    json,
    async (req, res) => {
      const key = parse(keySchema, req.get("Idempotency-Key"));
      res
        .status(201)
        .json(
          await createOrder(
            db,
            res.locals.user,
            key,
            parse(orderInput, req.body),
          ),
        );
    },
  );
  router.get("/orders/:id", auth, async (req, res) => {
    res.json(await getOrder(db, res.locals.user, parse(uuid, req.params.id)));
  });
  router.post("/orders/:id/status", auth, json, async (req, res) => {
    const { status } = parse(statusInput, req.body);
    res.json(
      await transition(db, res.locals.user, parse(uuid, req.params.id), status),
    );
  });
  return router;
}
