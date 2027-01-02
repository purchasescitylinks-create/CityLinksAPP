import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import dotenv from 'dotenv';
import { seal, unseal } from './identity';

dotenv.config({ quiet: true });

const connectionString = process.env.DATABASE_URL;

const pool = new Pool({
  connectionString,
});

const adapter = new PrismaPg(pool);

const client = new PrismaClient({
  adapter,
  // Internal: read them only where a route asks for them, so they never slip into an answer.
  omit: {
    shop: { ownerId: true, ownerEmail: true, foodLicencePhoto: true, pendingChange: true, suspendReason: true, licenceReminded: true },
    service: { ownerId: true },
    digitalServiceProvider: { ownerId: true },
    deal: { ownerId: true },
    order: { otp: true, pickupOtp: true, declinedBy: true, stockHeld: true },
  },
});

/** For create, update and their variants with one or several rows */
const sealIn = ({ args, query }: { args: any; query: (args: any) => any }) => {
  const sealed = (row: any) => (typeof row?.aadhaarNumber === 'string' && row.aadhaarNumber ? { ...row, aadhaarNumber: seal(row.aadhaarNumber) } : row);
  const next = { ...args };
  for (const part of ['data', 'create', 'update']) if (next[part]) next[part] = Array.isArray(next[part]) ? next[part].map(sealed) : sealed(next[part]);
  return query(next);
};
const open = { aadhaarNumber: { needs: { aadhaarNumber: true }, compute: (row: { aadhaarNumber: string | null }) => row.aadhaarNumber && unseal(row.aadhaarNumber) } } as const;

// The type stays that of the plain client: the fields and their types do not change.
export const prisma = client.$extends({
  query: { user: { $allOperations: sealIn }, transportProvider: { $allOperations: sealIn }, joinRequest: { $allOperations: sealIn } },
  result: { user: open, transportProvider: open, joinRequest: open },
}) as unknown as typeof client;
export default prisma;
