import { OrderStatus, type PrismaClient } from "@prisma/client";
import { z } from "zod";

export const activityQuery = z.strictObject({
  status: z.nativeEnum(OrderStatus).optional(),
  prefix: z
    .string()
    .trim()
    .regex(/^#?[0-9a-f-]{1,36}$/i)
    .transform((value) => value.replace(/[#-]/g, "").toLowerCase())
    .pipe(z.string().min(1).max(32))
    .optional(),
  before: z
    .string()
    .regex(
      /^\d{13}\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    .optional(),
});
function boundary(prefix: string, pad: string) {
  const id = prefix.padEnd(32, pad);
  return [
    id.slice(0, 8),
    id.slice(8, 12),
    id.slice(12, 16),
    id.slice(16, 20),
    id.slice(20),
  ].join("-");
}
const sequence = [
  "PLACED",
  "PAYMENT_CONFIRMED",
  "ACCEPTED",
  "READY",
  "RIDER_ASSIGNED",
  "PICKED_UP",
  "DELIVERED",
  "CANCELLED",
];
const pageSize = 10;
export async function orderActivity(
  db: PrismaClient,
  scope: string | null,
  query: z.infer<typeof activityQuery>,
) {
  const [ms, id] = query.before?.split(".") ?? [];
  const at = new Date(Number(ms));
  const prefix = query.prefix;
  // Use UUID bounds so a short order prefix can use the primary key.
  const rows = await db.$transaction(
    (tx) =>
      tx.order.findMany({
        where: {
          customer: { user: { demoScope: scope } },
          status: query.status,
          ...(prefix && {
            id: { gte: boundary(prefix, "0"), lte: boundary(prefix, "f") },
          }),
          ...(id && {
            OR: [
              { activityAt: { lt: at } },
              { activityAt: at, id: { lt: id } },
            ],
          }),
        },
        orderBy: [{ activityAt: "desc" }, { id: "desc" }],
        take: pageSize + 1,
        select: {
          id: true,
          status: true,
          activityAt: true,
          createdAt: true,
          restaurant: {
            select: { id: true, user: { select: { displayName: true } } },
          },
          history: { select: { createdAt: true, status: true } },
          payment: { select: { succeededAt: true } },
          assignments: {
            select: {
              startedAt: true,
              riderId: true,
              rider: { select: { user: { select: { displayName: true } } } },
            },
          },
        },
      }),
    { isolationLevel: "RepeatableRead" },
  );
  const orders = rows.slice(0, pageSize).map((row) => {
    const events = [
      ...row.history.map((h) => ({
        event: h.status as string,
        at: h.createdAt,
      })),
      ...(row.payment?.succeededAt
        ? [{ event: "PAYMENT_CONFIRMED", at: row.payment.succeededAt }]
        : []),
      ...row.assignments.map((a) => ({
        event: "RIDER_ASSIGNED",
        at: a.startedAt,
        rider: a.rider.user.displayName ?? a.riderId,
      })),
    ].sort(
      (a, b) =>
        b.at.getTime() - a.at.getTime() ||
        sequence.indexOf(b.event) - sequence.indexOf(a.event),
    );
    return {
      id: row.id,
      status: row.status,
      restaurant: row.restaurant.user.displayName ?? row.restaurant.id,
      at: events[0]?.at ?? row.createdAt,
      events,
    };
  });
  const last = rows[pageSize - 1];
  return {
    orders,
    next:
      rows.length > pageSize ? last.activityAt.getTime() + "." + last.id : null,
  };
}
