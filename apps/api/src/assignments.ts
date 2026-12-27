import type { Prisma } from "@prisma/client";

export type Tx = Prisma.TransactionClient;

export async function lockRider(tx: Tx, riderId: string) {
  const [rider] = await tx.$queryRaw<
    { capacity: number; activeLoad: number }[]
  >`
 SELECT capacity,"activeLoad" FROM "Rider" WHERE id=${riderId}::uuid FOR UPDATE`;
  return rider;
}

export function activeAssignment(tx: Tx, orderId: string) {
  return tx.assignment.findFirst({ where: { orderId, endedAt: null } });
}

export async function releaseAssignment(
  tx: Tx,
  assignment: { id: string; riderId: string },
) {
  await lockRider(tx, assignment.riderId);
  await tx.assignment.updateMany({
    where: { id: assignment.id, endedAt: null },
    data: { endedAt: await databaseTime(tx) },
  });
}

export async function databaseTime(tx: Tx) {
  const [row] = await tx.$queryRaw<
    { now: Date }[]
  >`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`;
  return row.now;
}
