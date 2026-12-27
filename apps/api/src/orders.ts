import { createHash, randomUUID } from "node:crypto";
import {
  OrderStatus,
  type Prisma,
  type PrismaClient,
  type Order,
} from "@prisma/client";
import { z } from "zod";
import { authorize, Failure, type AuthenticatedUser } from "./auth.js";
import {
  activeAssignment,
  databaseTime,
  releaseAssignment,
  lockRider,
} from "./assignments.js";

export const money = z.number().int().positive().max(2147483647);
// Exclude commas so repeated headers cannot merge into one valid key.
export const keySchema = z.string().regex(/^[\x21-\x2b\x2d-\x7e]{1,128}$/);
export const orderInput = z.strictObject({
  restaurant_id: z.string().uuid().toLowerCase(),
  items: z
    .array(
      z.strictObject({
        name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .refine((s) => !s.includes("\0")),
        quantity: z.number().int().positive().max(1000),
        unit_price: money,
      }),
    )
    .min(1)
    .max(100),
});
export const statusInput = z.strictObject({
  status: z.enum(OrderStatus).exclude(["PLACED"]),
});
export const orderOutput = z.object({
  id: z.string().uuid(),
  status: z.enum(OrderStatus),
  total: money,
  paid: z.boolean(),
});
type Tx = Prisma.TransactionClient;

function summary({ id, status, total }: Order, paid: boolean) {
  return { id, status, total, paid };
}

async function record(tx: Tx, order: Order, actor: AuthenticatedUser) {
  const { id: orderId, status } = order;
  const history = await tx.orderStatusHistory.create({
    data: { orderId, status, actorId: actor.id, createdAt: order.activityAt },
  });
  const orderScope =
    actor.role === "ADMIN"
      ? (
          await tx.user.findUniqueOrThrow({
            where: { id: order.customerId },
            select: { demoScope: true },
          })
        ).demoScope
      : actor.demoScope;
  const payload = {
    order_id: orderId,
    status,
    history_id: history.id,
    scope: orderScope,
  };
  await tx.outboxEvent.create({
    data: { topic: "order.status_changed", payload },
  });
  if (status === "READY") {
    await tx.outboxEvent.create({
      data: { topic: "dispatch.requested", payload },
    });
  }
}

export async function createOrder(
  db: PrismaClient,
  user: AuthenticatedUser,
  key: string,
  input: z.infer<typeof orderInput>,
) {
  authorize(user, ["CUSTOMER"]);
  const items = input.items.map(({ name, quantity, unit_price }) => ({
    name,
    quantity,
    unitPrice: unit_price,
  }));
  const total = items.reduce(
    (sum, item) => sum + item.quantity * item.unitPrice,
    0,
  );
  if (!money.safeParse(total).success) throw new Failure(400, "INVALID_TOTAL");
  const scope = { userId: user.id, operation: "POST /api/orders", key };
  const requestHash = createHash("sha256")
    .update(JSON.stringify(input))
    .digest("hex");
  const response = { id: randomUUID(), status: "PLACED", total, paid: false };
  return db.$transaction(
    async (tx) => {
      // ON CONFLICT waits for a competing insert. The next READ COMMITTED statement sees its committed snapshot.
      const claimed = await tx.idempotencyRecord.createMany({
        data: [{ ...scope, requestHash, response }],
        skipDuplicates: true,
      });
      if (!claimed.count) {
        const previous = await tx.idempotencyRecord.findUniqueOrThrow({
          where: { userId_operation_key: scope },
        });
        if (previous.requestHash !== requestHash)
          throw new Failure(409, "IDEMPOTENCY_CONFLICT");
        return orderOutput.parse(previous.response);
      }
      const restaurantId = input.restaurant_id;
      if (
        !(await tx.restaurant.findFirst({
          where: { id: restaurantId, user: { demoScope: user.demoScope } },
        }))
      )
        throw new Failure(404, "RESTAURANT_NOT_FOUND");
      const order = await tx.order.create({
        data: {
          id: response.id,
          customerId: user.id,
          restaurantId,
          total,
          items: { create: items },
          payment: { create: {} },
        },
      });
      await record(tx, order, user);
      return response;
    },
    { isolationLevel: "ReadCommitted" },
  );
}

export async function lockOrder(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "Order" WHERE id = ${id}::uuid FOR UPDATE`;
  if (!rows.length) throw new Failure(404, "ORDER_NOT_FOUND");
  return tx.order.findUniqueOrThrow({
    where: { id },
    include: {
      payment: true,
      customer: { select: { user: { select: { demoScope: true } } } },
    },
  });
}

function checkAccess(
  user: AuthenticatedUser,
  order: Order & { customer: { user: { demoScope: string | null } } },
  assigned: boolean,
) {
  switch (user.role) {
    case "ADMIN":
      if (user.demoScope !== order.customer.user.demoScope)
        throw new Failure(403, "FORBIDDEN");
      return;
    case "CUSTOMER":
      return authorize(user, ["CUSTOMER"], order.customerId);
    case "RESTAURANT":
      return authorize(user, ["RESTAURANT"], order.restaurantId);
    case "RIDER":
      if (assigned) return;
  }
  throw new Failure(403, "FORBIDDEN");
}

export async function getOrder(
  db: PrismaClient,
  user: AuthenticatedUser,
  id: string,
) {
  const order = await db.order.findUnique({
    where: { id },
    include: {
      payment: true,
      customer: { select: { user: { select: { demoScope: true } } } },
      items: true,
      assignments: {
        where: {
          endedAt: null,
          riderId: user.id,
          startedAt: { lte: new Date() },
        },
      },
    },
  });
  if (!order) throw new Failure(404, "ORDER_NOT_FOUND");
  checkAccess(user, order, order.assignments.length > 0);
  return {
    ...summary(order, !!order.payment?.succeededAt),
    restaurant_id: order.restaurantId,
    items: order.items.map(({ name, quantity, unitPrice }) => ({
      name,
      quantity,
      unit_price: unitPrice,
    })),
  };
}

function validateTransition(
  user: AuthenticatedUser,
  current: OrderStatus,
  next: OrderStatus,
  paid: boolean,
) {
  const invalid = new Failure(409, "INVALID_TRANSITION");
  if (next === "CANCELLED") {
    authorize(user, ["CUSTOMER", "RESTAURANT", "ADMIN"]);
    if (
      current === "PLACED" ||
      (current === "ACCEPTED" && user.role !== "CUSTOMER") ||
      (current === "READY" && user.role === "ADMIN")
    )
      return;
    throw invalid;
  }
  if (next === "PLACED") throw invalid;
  if (next === "ACCEPTED" || next === "READY") authorize(user, ["RESTAURANT"]);
  else authorize(user, ["RIDER"]);
  const required = {
    ACCEPTED: "PLACED",
    READY: "ACCEPTED",
    PICKED_UP: "READY",
    DELIVERED: "PICKED_UP",
  };
  if (required[next] !== current) throw invalid;
  if (next === "ACCEPTED" && !paid) throw new Failure(409, "PAYMENT_REQUIRED");
}

export function transition(
  db: PrismaClient,
  user: AuthenticatedUser,
  id: string,
  status: OrderStatus,
) {
  return db.$transaction((tx) => transitionInTransaction(tx, user, id, status));
}

export async function transitionInTransaction(
  tx: Tx,
  user: AuthenticatedUser,
  id: string,
  status: OrderStatus,
) {
  const order = await lockOrder(tx, id);
  const active =
    user.role === "RIDER" || status === "CANCELLED"
      ? await activeAssignment(tx, id)
      : null;
  checkAccess(
    user,
    order,
    active?.riderId === user.id && active.startedAt <= new Date(),
  );
  const paid = !!order.payment?.succeededAt;
  validateTransition(user, order.status, status, paid);
  if (
    active &&
    (status === "PICKED_UP" || (status === "DELIVERED" && active.batchAnchorId))
  ) {
    await lockRider(tx, active.riderId);
    if (active.batchAnchorId) {
      const anchor = await tx.assignment.findUniqueOrThrow({
        where: { id: active.batchAnchorId },
        include: { order: { select: { status: true } } },
      });
      if (
        !anchor.endedAt &&
        (status === "DELIVERED" || anchor.order.status !== "PICKED_UP")
      )
        throw new Failure(409, "BATCH_STOP_ORDER");
    }
  }
  if (active && (status === "DELIVERED" || status === "CANCELLED"))
    await releaseAssignment(tx, active);
  if (status === "CANCELLED") {
    await tx.dispatchOffer.updateMany({
      where: { orderId: id, closedAt: null },
      data: { status: "CANCELLED", closedAt: new Date() },
    });
  }
  const updated = await tx.order.update({
    where: { id },
    data: { status, activityAt: await databaseTime(tx) },
  });
  await record(tx, updated, user);
  return summary(updated, paid);
}
