BEGIN;
ALTER TABLE "OrderStatusHistory" ADD COLUMN "actorId" UUID;
ALTER TABLE "IdempotencyRecord" ADD COLUMN operation TEXT NOT NULL DEFAULT 'POST /api/orders';
ALTER TABLE "IdempotencyRecord" DROP CONSTRAINT "IdempotencyRecord_pkey",
  ADD PRIMARY KEY ("userId", operation, key),
  ALTER COLUMN operation DROP DEFAULT;
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem" ("orderId");
CREATE INDEX "PaymentEvent_paymentId_idx" ON "PaymentEvent" ("paymentId");
COMMIT;
