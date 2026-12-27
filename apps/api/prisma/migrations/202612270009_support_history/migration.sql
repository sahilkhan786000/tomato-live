CREATE TABLE "SupportTurn" (
  "id" BIGSERIAL PRIMARY KEY,
  "orderId" UUID NOT NULL REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "question" VARCHAR(500) NOT NULL,
  "answer" VARCHAR(1200) NOT NULL,
  "topics" TEXT[] NOT NULL,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('native','fallback')),
  "source" TEXT,
  "fallbackDetail" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "SupportTurn_orderId_id_idx" ON "SupportTurn" ("orderId","id");
