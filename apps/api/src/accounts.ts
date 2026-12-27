import express, {
  type RequestHandler,
  type Request,
  type Response,
} from "express";
import { Prisma, type PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { z } from "zod";
import {
  accountCookie,
  accountScope,
  Failure,
  sign,
  checkAccountOrigin,
  type AuthenticatedUser,
} from "./auth.js";
import {
  registerAdmin,
  issueInvitation,
  listAdminAccess,
  removeAdminAccess,
  adminRemovedChannel,
} from "./admin-access.js";
import type { Redis } from "ioredis";
import { coordinates } from "./locations.js";
import type { RateLimiter } from "./rate-limit.js";
import type { Config } from "./config.js";

export const accountLogin = z.strictObject({
  role: z.enum(["CUSTOMER", "RESTAURANT", "RIDER", "ADMIN"]),
  email: z.string().trim().toLowerCase().email().max(254),
  password: z
    .string()
    .min(12)
    .refine((s) => Buffer.byteLength(s, "utf8") <= 72 && !s.includes("\0")),
});
export const accountRegistration = accountLogin.extend({
  role: z.enum(["CUSTOMER", "RESTAURANT", "RIDER"]),
  displayName: z
    .string()
    .trim()
    .min(2)
    .max(100)
    .refine((s) => !s.includes("\0")),
  location: coordinates.strict(),
});
export const adminRegistration = accountLogin.extend({
  role: z.literal("ADMIN"),
  displayName: accountRegistration.shape.displayName,
  invitation: z.string().trim().min(1).max(1024),
});
export const adminInviteInput = accountLogin.pick({
  email: true,
  password: true,
});
const passwordCost = 12;
export const removeAdminInput = adminInviteInput
  .pick({ password: true })
  .extend({ adminId: z.string().uuid().nullable() });
let dummyHash: Promise<string> | undefined;
const identity = (user: AuthenticatedUser) => ({
  id: user.id,
  role: user.role,
  displayName: user.displayName,
});
const cookieOptions = (req: Request) => ({
  httpOnly: true,
  secure: req.secure || process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
});
function start(
  req: Request,
  res: Response,
  user: AuthenticatedUser,
  config: Config,
  status: number,
) {
  res.cookie(accountCookie, sign(user.id, user.role, config.JWT_SECRET), {
    ...cookieOptions(req),
    maxAge: 8 * 3600 * 1000,
  });
  res.status(status).json(identity(user));
}
export function accountRoutes(
  db: PrismaClient,
  redis: Redis,
  config: Config,
  auth: RequestHandler,
  limits: RateLimiter,
) {
  const router = express.Router();
  const json = express.json({ limit: "4kb" });
  const sameOrigin: RequestHandler = (req, _res, next) => {
    checkAccountOrigin(req);
    next();
  };
  router.get("/admin/registration", async (_req, res) => {
    const owner = await db.adminOwner.findUnique({ where: { slot: 1 } });
    res.json({ setup: !owner });
  });
  router.get("/admin/invitations", auth, async (_req, res) => {
    res.json({ members: await listAdminAccess(db, res.locals.user) });
  });
  router.post(
    "/admin/invitations/:id/remove",
    auth,
    sameOrigin,
    limits.credentials(),
    json,
    async (req, res) => {
      const id = z.string().uuid().safeParse(req.params.id);
      const input = removeAdminInput.safeParse(req.body);
      if (!id.success || !input.success)
        throw new Failure(400, "INVALID_ACCOUNT_INPUT");
      const { adminId, password } = input.data;
      await removeAdminAccess(db, res.locals.user, id.data, adminId, password);
      if (adminId)
        await redis
          .publish(adminRemovedChannel, adminId)
          .catch(() => undefined);
      res.sendStatus(204);
    },
  );
  router.post(
    "/admin/invitations",
    auth,
    sameOrigin,
    limits.credentials(),
    json,
    async (req, res) => {
      const parsed = adminInviteInput.safeParse(req.body);
      if (!parsed.success) throw new Failure(400, "INVALID_ACCOUNT_INPUT");
      res
        .status(201)
        .json(
          await issueInvitation(
            db,
            res.locals.user,
            parsed.data.email,
            parsed.data.password,
          ),
        );
    },
  );
  router.post(
    ["/auth/register", "/admin/register"],
    sameOrigin,
    limits.credentials(),
    json,
    async (req, res) => {
      const schema =
        req.path === "/admin/register"
          ? adminRegistration
          : accountRegistration;
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) throw new Failure(400, "INVALID_ACCOUNT_INPUT");
      try {
        if (parsed.data.role === "ADMIN") {
          const admin = await registerAdmin(db, parsed.data);
          start(req, res, admin, config, 201);
          return;
        }
        const { displayName, role, email, password, location } = parsed.data;
        const profile =
          role === "CUSTOMER"
            ? { customer: { create: location } }
            : role === "RESTAURANT"
              ? { restaurant: { create: location } }
              : { rider: { create: { ...location, capacity: 2 } } };
        const passwordHash = await bcrypt.hash(password, passwordCost);
        const user = await db.user.create({
          data: {
            demoScope: accountScope,
            role,
            email,
            displayName,
            passwordHash,
            ...profile,
          },
        });
        start(req, res, user, config, 201);
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          throw new Failure(409, "ACCOUNT_EXISTS");
        throw error;
      }
    },
  );
  router.post(
    "/auth/login",
    sameOrigin,
    limits.credentials(),
    json,
    async (req, res) => {
      const parsed = accountLogin.safeParse(req.body);
      if (!parsed.success) throw new Failure(400, "INVALID_ACCOUNT_INPUT");
      const { email, role, password } = parsed.data;
      const user = await db.user.findUnique({ where: { email } });
      const hash =
        user?.passwordHash ??
        (await (dummyHash ??= bcrypt.hash(
          "tomato-timing-placeholder",
          passwordCost,
        )));
      const valid = await bcrypt.compare(password, hash);
      if (!valid || user?.role !== role || user.demoScope !== accountScope)
        throw new Failure(401, "INVALID_CREDENTIALS");
      start(req, res, user, config, 200);
    },
  );
  router.get("/auth/session", auth, (_req, res) => {
    const user: AuthenticatedUser = res.locals.user;
    if (user.demoScope !== accountScope) throw new Failure(403, "FORBIDDEN");
    res.json(identity(user));
  });
  router.post("/auth/logout", sameOrigin, (req, res) =>
    res.clearCookie(accountCookie, cookieOptions(req)).sendStatus(204),
  );
  router.get("/evaluation/identity", auth, (_req, res) => {
    const user: AuthenticatedUser = res.locals.user;
    if (user.demoScope === accountScope) throw new Failure(403, "FORBIDDEN");
    res.json({ id: user.id, role: user.role });
  });
  return router;
}
