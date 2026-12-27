BEGIN;
ALTER TABLE "User" DROP CONSTRAINT production_account_check;
ALTER TABLE "User" ADD CONSTRAINT production_account_check CHECK (
  CASE WHEN "demoScope" IS NOT DISTINCT FROM '00000000-0000-4000-8000-000000000001'::uuid
  THEN email IS NOT NULL AND "passwordHash" IS NOT NULL AND "displayName" IS NOT NULL
  ELSE email IS NULL AND "passwordHash" IS NULL END
);
COMMIT;
