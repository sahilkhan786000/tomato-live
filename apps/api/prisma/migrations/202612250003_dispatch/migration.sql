BEGIN;
CREATE TYPE "OfferStatus" AS ENUM ('PENDING','ACCEPTED','EXPIRED','DECLINED','CANCELLED');
ALTER TABLE "DispatchOffer" ADD COLUMN status "OfferStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN cycle INTEGER NOT NULL DEFAULT 0;
UPDATE "DispatchOffer" SET status = 'CANCELLED' WHERE "closedAt" IS NOT NULL;
ALTER TABLE "DispatchOffer" ADD CONSTRAINT offer_closure CHECK ((status = 'PENDING') = ("closedAt" IS NULL));
ALTER TABLE "Order" ADD COLUMN "dispatchCycle" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "dispatchAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "OutboxEvent" ADD COLUMN "runAt" TIMESTAMP(3);
ALTER TABLE "Rider" ADD COLUMN "activeLoad" INTEGER NOT NULL DEFAULT 0;
UPDATE "Rider" r SET "activeLoad" = (SELECT count(*) FROM "Assignment" a WHERE a."riderId" = r.id AND a."endedAt" IS NULL);
ALTER TABLE "Rider" ADD CONSTRAINT rider_load_range CHECK ("activeLoad" BETWEEN 0 AND capacity);
CREATE INDEX "Order_status_dispatchAfter_id_idx" ON "Order"(status,"dispatchAfter",id);
CREATE INDEX "DispatchOffer_orderId_cycle_idx" ON "DispatchOffer"("orderId",cycle);
CREATE INDEX "DispatchOffer_status_expiresAt_idx" ON "DispatchOffer"(status,"expiresAt");
CREATE INDEX active_assignment_rider ON "Assignment"("riderId") WHERE "endedAt" IS NULL;
CREATE INDEX pending_offer_rider ON "DispatchOffer"("riderId","expiresAt") WHERE "closedAt" IS NULL;
CREATE INDEX dispatch_unpublished ON "OutboxEvent"("createdAt",id) WHERE "publishedAt" IS NULL AND topic IN ('dispatch.requested','dispatch.expire');

-- The counter changes in the same transaction as the slot, including maintenance deletes.
CREATE FUNCTION maintain_rider_load() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE was_active boolean := false;
DECLARE is_active boolean := false;
BEGIN
  IF TG_OP <> 'INSERT' THEN was_active := OLD."endedAt" IS NULL; END IF;
  IF TG_OP <> 'DELETE' THEN is_active := NEW."endedAt" IS NULL; END IF;
  IF TG_OP = 'UPDATE' AND NEW."riderId" <> OLD."riderId" THEN
    RAISE EXCEPTION 'Assignment rider is immutable';
  END IF;
  IF is_active AND NOT was_active THEN
    UPDATE "Rider" SET "activeLoad" = "activeLoad" + 1
    WHERE id = NEW."riderId" AND "activeLoad" < capacity;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rider has no free capacity'; END IF;
  ELSIF was_active AND NOT is_active THEN
    UPDATE "Rider" SET "activeLoad" = "activeLoad" - 1 WHERE id = OLD."riderId";
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER assignment_load AFTER INSERT OR UPDATE OR DELETE ON "Assignment"
FOR EACH ROW EXECUTE FUNCTION maintain_rider_load();
COMMIT;
