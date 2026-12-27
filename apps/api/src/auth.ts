import jwt from "jsonwebtoken";
import { Role, type PrismaClient, type User } from "@prisma/client";
import type { RequestHandler, Request, Response } from "express";
import { z } from "zod";
export class Failure extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}
const claims = z.object({
  sub: z.string().uuid(),
  role: z.nativeEnum(Role),
  exp: z.number(),
});
const issuer = "tomato-live";
export const accountScope = "00000000-0000-4000-8000-000000000001";
export const accountCookie = "tomato_account";
export type AuthenticatedUser = Pick<
  User,
  "id" | "role" | "demoScope" | "displayName"
>;
export function sign(
  id: string,
  role: Role,
  secret: string,
  issuedAt?: number,
) {
  return jwt.sign(
    { role, ...(issuedAt !== undefined && { iat: issuedAt }) },
    secret,
    {
      subject: id,
      issuer,
      expiresIn: "8h",
      algorithm: "HS256",
    },
  );
}
const workspaceAudience = "tomato-demo-resume";
export function issueWorkspaceKey(scope: string, secret: string) {
  return (
    "tlw_" +
    jwt.sign({ scope }, secret, {
      issuer,
      audience: workspaceAudience,
      expiresIn: "8h",
      algorithm: "HS256",
    })
  );
}

export function verifyWorkspaceKey(key: string, secret: string) {
  try {
    if (!key.startsWith("tlw_")) throw new Error();
    const claims = z
      .object({
        scope: z.string().uuid(),
        iat: z.number().int().positive(),
        exp: z.number(),
      })
      .parse(
        jwt.verify(key.slice(4), secret, {
          issuer,
          audience: workspaceAudience,
          algorithms: ["HS256"],
          maxAge: "8h",
        }),
      );
    if (claims.scope === accountScope) throw new Error();
    return claims;
  } catch {
    throw new Failure(401, "INVALID_WORKSPACE_KEY");
  }
}
export function browserOrigin(req: Request): string {
  // Render terminates TLS. Pin the browser origin without trusting client-supplied forwarding headers.
  return req.app.locals.publicOrigin ?? req.protocol + "://" + req.get("host");
}
export function checkAccountOrigin(req: Request) {
  const origin = req.get("Origin");
  if (origin && origin !== browserOrigin(req))
    throw new Failure(403, "ORIGIN_NOT_ALLOWED");
}

export function authenticate(
  db: PrismaClient,
  secret: string,
  onInvalid?: (req: Request, res: Response) => Promise<void>,
): RequestHandler {
  return async (req, res, next) => {
    const authorization = req.get("Authorization");
    const cookie = req
      .get("Cookie")
      ?.split(";")
      .map((value) => value.trim())
      .find((value) => value.startsWith(accountCookie + "="))
      ?.slice(accountCookie.length + 1);
    const token = authorization
      ? authorization.match(/^Bearer (\S+)$/i)?.[1]
      : cookie;
    async function reject(): Promise<never> {
      await onInvalid?.(req, res);
      throw new Failure(401, "UNAUTHORIZED");
    }
    if (!token || token.length > 4096) return reject();
    let identity;
    try {
      identity = claims.parse(
        jwt.verify(token, secret, {
          issuer,
          algorithms: ["HS256"],
          maxAge: "8h",
        }),
      );
    } catch {
      return reject();
    }
    const user = await db.user.findUnique({
      where: { id: identity.sub },
      select: { id: true, role: true, demoScope: true, displayName: true },
    });
    if (user?.role !== identity.role) return reject();
    if (!authorization) {
      if (user.demoScope !== accountScope) return reject();
      checkAccountOrigin(req);
    }
    res.locals.user = user;
    res.locals.tokenExpiresAt = identity.exp * 1000;
    next();
  };
}
export function authorize(
  user: { id: string; role: Role },
  roles: Role[],
  ownerId?: string,
) {
  if (
    !roles.includes(user.role) ||
    (ownerId !== undefined && user.id !== ownerId)
  )
    throw new Failure(403, "FORBIDDEN");
}
