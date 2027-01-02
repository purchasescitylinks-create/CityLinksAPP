import { prisma } from '../lib/prisma';

/** 1 to 5 stars and a comment, or null when the rating is not valid. */
export function reviewOf(body: any): { rating?: number; feedback?: string } | null {
  const rating = body?.rating == null ? undefined : Number(body.rating);
  if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5)) return null;
  return { rating, feedback: body?.feedback == null ? undefined : String(body.feedback).trim().slice(0, 1000) };
}

// Both are worked out anew from all ratings, so they stay right when two arrive at once. Before the first rating
// there are no stars.

export const refreshShopRating = (shopId: string) => prisma.$executeRaw`
  UPDATE "Shop" SET "rating" = r.average, "reviewCount" = r.number
  FROM (SELECT ROUND(AVG("shopRating"), 1)::float8 AS average, COUNT("shopRating")::int AS number FROM "Order" WHERE "shopId" = ${shopId}) r
  WHERE "id" = ${shopId} AND r.number > 0`;

/** Rides and deliveries count the same. */
export const refreshDriverRating = (driverId: string) => prisma.$executeRaw`
  UPDATE "TransportProvider" SET "rating" = r.average
  FROM (SELECT ROUND(AVG(stars), 1)::float8 AS average FROM (
    SELECT "driverRating" AS stars FROM "Order" WHERE "driverId" = ${driverId}
    UNION ALL SELECT "rating" FROM "RideBooking" WHERE "driverId" = ${driverId}) s) r
  WHERE "id" = ${driverId} AND r.average IS NOT NULL`;

/** A worker has the same stars on all services, because customers rate the person. */
export const refreshWorkerRating = (workerId: string) => prisma.$executeRaw`
  UPDATE "Service" SET "rating" = r.average, "reviewCount" = r.number
  FROM (SELECT ROUND(AVG("rating"), 1)::float8 AS average, COUNT("rating")::int AS number FROM "ServiceBooking" WHERE "workerId" = ${workerId}) r
  WHERE "ownerId" = ${workerId} AND r.number > 0`;
