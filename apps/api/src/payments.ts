import { createHmac, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { accountScope, Failure } from "./auth.js";
import { databaseTime } from "./assignments.js";
import { lockOrder, money } from "./orders.js";

export const eventSchema = z.strictObject({
  id: z
    .string()
    .min(1)
    .max(255)
    .regex(/\S/)
    .refine((s) => !s.includes("\0")),
  type: z.literal("payment.succeeded"),
  data: z.strictObject({
    order_id: z.string().uuid().toLowerCase(),
    amount: money,
  }),
});
export function verifyEvent(
  raw: unknown,
  signature: string | undefined,
  secret: string,
) {
  if (!Buffer.isBuffer(raw)) throw new Failure(400, "INVALID_BODY");
  const parts = /^t=(\d{1,12}),v1=([a-fA-F0-9]{64})$/.exec(signature ?? "");
  if (!parts) throw new Failure(401, "INVALID_SIGNATURE");
  const [, timestamp, hex] = parts;
  const expected = createHmac("sha256", secret)
    .update(timestamp + ".")
    .update(raw)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(hex, "hex")))
    throw new Failure(401, "INVALID_SIGNATURE");
  const age = Math.floor(Date.now() / 1000) - Number(timestamp);
  if (age > 300 || age < -30) throw new Failure(401, "INVALID_TIMESTAMP");
  try {
    return eventSchema.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
  } catch {
    throw new Failure(400, "INVALID_EVENT");
  }
}

export function receivePayment(
  db: PrismaClient,
  event: z.infer<typeof eventSchema>,
  expectedScope?: string,
) {
  return db.$transaction(
    async (tx) => {
      const { order_id, amount } = event.data;
      const { payment, total, status, customer } = await lockOrder(
        tx,
        order_id,
      );
      const scope = customer.user.demoScope;
      if (
        expectedScope !== undefined
          ? scope !== expectedScope
          : scope === accountScope
      )
        throw new Failure(404, "ORDER_NOT_FOUND");
      if (!payment) throw new Failure(409, "MISSING_PAYMENT");
      const inserted = await tx.paymentEvent.createMany({
        data: [{ id: event.id, paymentId: payment.id, amount }],
        skipDuplicates: true,
      });
      if (!inserted.count) {
        const prior = await tx.paymentEvent.findUniqueOrThrow({
          where: { id: event.id },
        });
        // Only one event type is accepted. Payment maps uniquely to order.
        if (prior.paymentId !== payment.id || prior.amount !== amount)
          throw new Failure(409, "EVENT_CONFLICT");
        throw new Failure(409, "EVENT_REPLAY");
      }
      if (amount !== total) throw new Failure(409, "AMOUNT_MISMATCH");
      if (payment.succeededAt) throw new Failure(409, "ALREADY_PAID");
      if (status !== "PLACED") throw new Failure(409, "ORDER_NOT_PAYABLE");
      const succeededAt = await databaseTime(tx);
      await tx.payment.update({
        where: { id: payment.id },
        data: { succeededAt },
      });
      await tx.order.update({
        where: { id: order_id },
        data: { activityAt: succeededAt },
      });
      return { received: true };
    },
    { isolationLevel: "ReadCommitted" },
  );
}

export async function simulateOwnedPayment(
  db: PrismaClient,
  id: string,
  customerId: string,
  scope: string,
  secret: string,
) {
  const order = await db.order.findFirst({
    where: { id, customerId, customer: { user: { demoScope: scope } } },
    select: { total: true, payment: { select: { succeededAt: true } } },
  });
  if (!order) throw new Failure(404, "ORDER_NOT_FOUND");
  if (!order.payment?.succeededAt) {
    const timestamp = Math.floor(Date.now() / 1000);
    const raw = Buffer.from(
      JSON.stringify({
        id: "mock-" + id,
        type: "payment.succeeded",
        data: { order_id: id, amount: order.total },
      }),
    );
    const signature = createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(raw)
      .digest("hex");
    try {
      await receivePayment(
        db,
        verifyEvent(raw, `t=${timestamp},v1=${signature}`, secret),
        scope,
      );
    } catch (error) {
      if (
        !(error instanceof Failure) ||
        !["EVENT_REPLAY", "ALREADY_PAID"].includes(error.code)
      )
        throw error;
    }
  }
  return { paid: true };
}
