import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { visitorOf } from '../lib/visitor';
import type { AuthenticatedRequest } from './auth';

// Counted in the database, so that all processes count together. The table is made in services/ownership.ts.

/** Counts one attempt and says whether it is still allowed. Counting first also stops guesses sent in parallel. */
export async function allowAttempt(key: string, max: number, minutes: number): Promise<boolean> {
  const [{ count }] = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "Attempt" AS a ("key", "count", "resetAt") VALUES (${key}, 1, NOW() + ${minutes}::int * INTERVAL '1 minute')
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN a."resetAt" <= NOW() THEN 1 ELSE a."count" + 1 END,
      "resetAt" = CASE WHEN a."resetAt" <= NOW() THEN EXCLUDED."resetAt" ELSE a."resetAt" END
    RETURNING "count"`;
  return count <= max;
}

/** Forgets one attempt, for callers that count only failures. Never fails: the caller's own work is already done. */
export const takeBack = (key: string) =>
  prisma.$executeRaw`UPDATE "Attempt" SET "count" = "count" - 1 WHERE "key" = ${key} AND "count" > 0`.catch((err) => console.error('[Limit] Could not take back an attempt:', err));

// Many phones share one address at their mobile provider, so these are far higher than the limits for one account.
const PER_ADDRESS = { signup: [30, 60], login: [40, 15], code: [60, 15], send: [30, 15] } as const; // attempts, minutes
type Action = keyof typeof PER_ADDRESS;

/** Counts over all accounts: against sign-ups in bulk, and one password tried on many accounts. */
export async function allowAddress(req: Request, action: Action): Promise<boolean> {
  const visitor = visitorOf(req);
  const [max, minutes] = PER_ADDRESS[action];
  return !visitor || allowAttempt(`from:${action}:${visitor}`, max, minutes);
}
export async function takeBackAddress(req: Request, action: Action): Promise<void> {
  const visitor = visitorOf(req);
  if (visitor) await takeBack(`from:${action}:${visitor}`);
}

/** Never fails: the caller's own work is already done. */
export const clearAttempts = (key: string) =>
  prisma.$executeRaw`DELETE FROM "Attempt" WHERE "key" = ${key}`.catch((err) => console.error('[Limit] Could not clear attempts:', err));

export const forgetOldAttempts = () => prisma.$executeRaw`DELETE FROM "Attempt" WHERE "resetAt" <= NOW()`;

export const TOO_MANY = 'Too many attempts. Please try again later.';

/** For a route: at most `max` requests of one person, or of one address when nobody is signed in. Goes after the sign-in check. */
export const limitTo = (name: string, max: number, minutes: number) => async (req: Request, res: Response, next: NextFunction) => {
  const user = (req as AuthenticatedRequest).user;
  const who = user?.id ?? visitorOf(req);
  if (who && !(await allowAttempt(`${name}:${user ? '' : 'from:'}${who}`, max, minutes))) return res.status(429).json({ error: TOO_MANY });
  next();
};
