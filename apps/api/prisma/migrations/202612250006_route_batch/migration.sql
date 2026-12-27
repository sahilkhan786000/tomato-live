BEGIN;
ALTER TABLE "Assignment" ADD COLUMN "batchAnchorId" UUID,
  ADD COLUMN "batchAddedMeters" INTEGER,
  ADD COLUMN "batchAnchorDelaySeconds" INTEGER;
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_batchAnchorId_fkey"
  FOREIGN KEY ("batchAnchorId") REFERENCES "Assignment"(id) ON UPDATE NO ACTION ON DELETE NO ACTION;
ALTER TABLE "Assignment" ADD CONSTRAINT assignment_batch_metadata CHECK (
  ("batchAnchorId" IS NULL AND "batchAddedMeters" IS NULL AND "batchAnchorDelaySeconds" IS NULL)
  OR ("batchAnchorId" IS NOT NULL AND "batchAnchorId" <> id AND
      "batchAddedMeters" IS NOT NULL AND "batchAddedMeters" >= 0 AND
      "batchAnchorDelaySeconds" IS NOT NULL AND "batchAnchorDelaySeconds" >= 0)
);
CREATE INDEX "Assignment_batchAnchorId_idx" ON "Assignment"("batchAnchorId");
COMMIT;
