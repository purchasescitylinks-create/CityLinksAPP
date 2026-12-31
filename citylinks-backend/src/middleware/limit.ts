import { prisma } from '../lib/prisma';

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

/** Never fails: the caller's own work is already done. */
export const clearAttempts = (key: string) =>
  prisma.$executeRaw`DELETE FROM "Attempt" WHERE "key" = ${key}`.catch((err) => console.error('[Limit] Could not clear attempts:', err));

export const forgetOldAttempts = () => prisma.$executeRaw`DELETE FROM "Attempt" WHERE "resetAt" <= NOW()`;

export const TOO_MANY = 'Too many attempts. Please try again later.';
