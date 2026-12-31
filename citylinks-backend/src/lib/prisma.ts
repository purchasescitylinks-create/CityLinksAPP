import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const connectionString = process.env.DATABASE_URL;

const pool = new Pool({
  connectionString,
});

const adapter = new PrismaPg(pool);

export const prisma = new PrismaClient({
  adapter,
  // Internal: read them only where a route asks for them, so they never slip into an answer.
  omit: {
    shop: { ownerId: true },
    service: { ownerId: true },
    digitalServiceProvider: { ownerId: true },
    deal: { ownerId: true },
    order: { otp: true, pickupOtp: true, declinedBy: true, stockHeld: true },
  },
});
export default prisma;
