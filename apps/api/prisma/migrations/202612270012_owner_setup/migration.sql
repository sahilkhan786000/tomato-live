CREATE TABLE "OwnerSetup" (
  "slot" INTEGER PRIMARY KEY DEFAULT 1 CHECK ("slot" = 1),
  "codeHash" TEXT,
  "usedAt" TIMESTAMP(3),
  CONSTRAINT "owner_setup_state" CHECK (
    ("usedAt" IS NULL AND "codeHash" IS NOT NULL AND "codeHash" LIKE '$argon2id$%')
    OR ("usedAt" IS NOT NULL AND "codeHash" IS NULL)
  )
);
