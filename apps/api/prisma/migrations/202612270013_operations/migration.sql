BEGIN;
ALTER TABLE "AdminInvitation" ADD COLUMN "id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX "AdminInvitation_id_key" ON "AdminInvitation" ("id");
CREATE INDEX "AdminInvitation_ownerId_email_idx" ON "AdminInvitation" ("ownerId", "email");

CREATE INDEX "Assignment_orderId_startedAt_idx" ON "Assignment" ("orderId", "startedAt");
ALTER TABLE "Order" ADD COLUMN "activityAt" TIMESTAMP(3);
UPDATE "Order" o SET "activityAt" = GREATEST(
 o."createdAt", (SELECT max(h."createdAt") FROM "OrderStatusHistory" h WHERE h."orderId" = o.id),
 (SELECT p."succeededAt" FROM "Payment" p WHERE p."orderId" = o.id),
 (SELECT max(a."startedAt") FROM "Assignment" a WHERE a."orderId" = o.id)
);
ALTER TABLE "Order" ALTER COLUMN "activityAt" SET NOT NULL, ALTER COLUMN "activityAt" SET DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX "Order_activityAt_id_idx" ON "Order" ("activityAt", "id");
CREATE INDEX "Order_status_activityAt_id_idx" ON "Order" ("status","activityAt","id");
COMMIT;
