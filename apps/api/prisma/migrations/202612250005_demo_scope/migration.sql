ALTER TABLE "User" ADD COLUMN "demoScope" UUID;
CREATE INDEX "User_demoScope_role_idx" ON "User"("demoScope", role);
