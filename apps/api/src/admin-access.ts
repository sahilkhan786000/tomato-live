import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import { accountScope, Failure, type AuthenticatedUser } from "./auth.js";
import {
  hash as argonHash,
  verify as argonVerify,
  Algorithm,
} from "@node-rs/argon2";

const digest = (code: string) =>
  createHash("sha256").update(code).digest("hex");
const invalid = () => new Failure(403, "INVALID_ADMIN_INVITE");

// A used row remains as a tombstone. Restarts cannot reset a pending or used code.
export async function initializeOwnerSetup(db: PrismaClient, raw?: string) {
  const code = raw?.trim();
  if (!code || (await db.adminOwner.count()) || (await db.ownerSetup.count()))
    return;
  if (code.length > 1024 || /[\r\n\0]/.test(code))
    throw new Error("Invalid owner setup configuration");
  const codeHash = await argonHash(code, {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  await db.ownerSetup.createMany({
    data: [{ slot: 1, codeHash }],
    skipDuplicates: true,
  });
}

export async function isOwner(db: PrismaClient, user: AuthenticatedUser) {
  return (
    user.role === "ADMIN" &&
    user.demoScope === accountScope &&
    !!(await db.adminOwner.findUnique({ where: { userId: user.id } }))
  );
}

export const adminRemovedChannel = "tomato:admin-removed";

export async function listAdminAccess(
  db: PrismaClient,
  user: AuthenticatedUser,
) {
  if (!(await isOwner(db, user))) throw new Failure(403, "FORBIDDEN");
  const invitations = await db.adminInvitation.findMany({
    where: { ownerId: user.id },
    select: { id: true, email: true, usedAt: true, expiresAt: true },
    orderBy: { expiresAt: "desc" },
  });
  const admins = await db.user.findMany({
    where: {
      role: "ADMIN",
      demoScope: accountScope,
      id: { not: user.id },
      email: { in: invitations.filter((i) => i.usedAt).map((i) => i.email) },
    },
    select: { id: true, email: true, displayName: true },
  });
  const byEmail = new Map(admins.map((a) => [a.email, a]));
  return invitations.map((i) => {
    const account = i.usedAt ? byEmail.get(i.email) : undefined;
    return {
      id: i.id,
      email: i.email,
      adminId: account?.id ?? null,
      name: account?.displayName ?? null,
      state: account
        ? "Active"
        : i.usedAt
          ? "Inactive"
          : i.expiresAt.getTime() <= Date.now()
            ? "Expired"
            : "Pending",
      at: i.usedAt ?? i.expiresAt,
    };
  });
}

async function confirmOwner(
  db: PrismaClient,
  user: AuthenticatedUser,
  password: string,
) {
  if (!(await isOwner(db, user))) throw new Failure(403, "FORBIDDEN");
  const owner = await db.user.findUnique({
    where: { id: user.id },
    select: { passwordHash: true },
  });
  if (
    !owner?.passwordHash ||
    !(await bcrypt.compare(password, owner.passwordHash))
  )
    throw new Failure(403, "OWNER_PASSWORD_REQUIRED");
}

export async function removeAdminAccess(
  db: PrismaClient,
  user: AuthenticatedUser,
  id: string,
  adminId: string | null,
  password: string,
) {
  await confirmOwner(db, user, password);
  if (adminId === user.id) throw new Failure(403, "FORBIDDEN");
  await db.$transaction(async (tx) => {
    // Lock the exact invitation generation and require the state the owner saw.
    const invitation = await tx.adminInvitation.findFirst({
      where: { id, ownerId: user.id },
      select: { email: true },
    });
    if (!invitation) throw new Failure(409, "ADMIN_ACCESS_CHANGED");
    const removed = await tx.adminInvitation.deleteMany({
      where: { id, ownerId: user.id, usedAt: adminId ? { not: null } : null },
    });
    if (!removed.count) throw new Failure(409, "ADMIN_ACCESS_CHANGED");
    if (!adminId) return;
    const count = await tx.user.deleteMany({
      where: {
        id: adminId,
        email: invitation.email,
        role: "ADMIN",
        demoScope: accountScope,
        adminOwner: null,
      },
    });
    if (count.count !== 1) throw new Failure(409, "ADMIN_ACCESS_CHANGED");
  });
}

export async function issueInvitation(
  db: PrismaClient,
  user: AuthenticatedUser,
  email: string,
  password: string,
) {
  await confirmOwner(db, user, password);
  if (await db.user.findUnique({ where: { email }, select: { id: true } }))
    throw new Failure(409, "ACCOUNT_EXISTS");
  const code = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 30 * 60_000);
  const data = {
    ownerId: user.id,
    digest: digest(code),
    expiresAt,
    usedAt: null,
  };
  // Never replace a redeemed link if redemption raced the email check.
  const issued = await db.$executeRaw`
    INSERT INTO "AdminInvitation" (id,email,digest,"expiresAt","ownerId")
    VALUES (${randomUUID()}::uuid,${email},${data.digest},${expiresAt},${user.id}::uuid)
    ON CONFLICT (email) DO UPDATE SET id=EXCLUDED.id,digest=EXCLUDED.digest,"expiresAt"=EXCLUDED."expiresAt"
    WHERE "AdminInvitation"."usedAt" IS NULL AND "AdminInvitation"."ownerId"=EXCLUDED."ownerId"`;
  if (!issued) throw new Failure(409, "ACCOUNT_EXISTS");
  return { email, code, expires_at: expiresAt.toISOString() };
}

export async function registerAdmin(
  db: PrismaClient,
  input: {
    email: string;
    displayName: string;
    password: string;
    invitation: string;
  },
) {
  const { email, displayName, invitation, password } = input;
  const owner = await db.adminOwner.findUnique({ where: { slot: 1 } });
  const setup = owner
    ? null
    : await db.ownerSetup.findUnique({ where: { slot: 1 } });
  const hash = owner ? digest(invitation) : "";
  if (!owner) {
    if (!setup?.codeHash || !(await argonVerify(setup.codeHash, invitation)))
      throw invalid();
  } else {
    const pending = await db.adminInvitation.findFirst({
      where: {
        email,
        digest: hash,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
    });
    if (!pending) throw invalid();
  }
  const passwordHash = await bcrypt.hash(password, 12);
  return db.$transaction(async (tx) => {
    if (owner) {
      const claimed = await tx.adminInvitation.updateMany({
        where: {
          email,
          digest: hash,
          ownerId: owner.userId,
          usedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) throw invalid();
    } else {
      const claimed = await tx.ownerSetup.updateMany({
        where: { slot: 1, codeHash: setup!.codeHash, usedAt: null },
        data: { codeHash: null, usedAt: new Date() },
      });
      if (claimed.count !== 1) throw invalid();
    }
    const user = await tx.user.create({
      data: {
        role: "ADMIN",
        demoScope: accountScope,
        email,
        displayName,
        passwordHash,
      },
    });
    // A concurrent bootstrap loses the singleton constraint and rolls back its user.
    if (!owner)
      await tx.adminOwner.create({ data: { slot: 1, userId: user.id } });
    return user;
  });
}
