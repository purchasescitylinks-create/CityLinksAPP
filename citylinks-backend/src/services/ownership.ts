import { Role } from '@prisma/client';
import { SEALED, seal, unseal } from '../lib/identity';
import { prisma } from '../lib/prisma';
import { isAdmin, SignedInUser } from '../middleware/auth';
import { addFirstHomeServices } from './homeServices';

export type PartnerRole = 'MERCHANT' | 'MANUAL_SERVICE_PROVIDER' | 'DIGITAL_SERVICE_PROVIDER' | 'TRANSPORT';
export const PARTNER_ROLES: PartnerRole[] = ['MERCHANT', 'MANUAL_SERVICE_PROVIDER', 'DIGITAL_SERVICE_PROVIDER', 'TRANSPORT'];

/** Staff may change every record, everybody else only their own. */
export const mayChange = (user: SignedInUser, record: { ownerId: string | null }): boolean =>
  isAdmin(user) || record.ownerId === user.id;

/** True when the role is active now, or was approved and can be switched to. */
export async function holdsRole(user: SignedInUser, role: PartnerRole): Promise<boolean> {
  if (user.role === role) return true;
  return (await prisma.joinRequest.count({ where: { userId: user.id, role: role as Role, status: 'APPROVED' } })) > 0;
}

export async function holdsAnyRole(user: SignedInUser, roles: PartnerRole[]): Promise<boolean> {
  for (const role of roles) if (await holdsRole(user, role)) return true;
  return false;
}

/** Providers type their own business name, so it must not be one that another person uses. */
export async function nameIsTaken(name: string, userId: string): Promise<boolean> {
  const same = { equals: name.trim(), mode: 'insensitive' as const };
  const others = { not: userId };
  const [requests, shops, services, digital] = await Promise.all([
    prisma.joinRequest.count({ where: { shopName: same, status: 'APPROVED', userId: others } }),
    prisma.shop.count({ where: { name: same, OR: [{ ownerId: null }, { ownerId: others }] } }),
    prisma.service.count({ where: { providerName: same, ownerId: others } }),
    prisma.digitalServiceProvider.count({ where: { name: same, ownerId: others } }),
  ]);
  return requests + shops + services + digital > 0;
}

/** The merchant's own shop. It is made on the first visit when an approved merchant has none yet. */
export async function myShop(user: SignedInUser) {
  const shops = await prisma.shop.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: 'asc' } });
  const request = await prisma.joinRequest.findFirst({ where: { userId: user.id, role: 'MERCHANT', status: 'APPROVED' }, orderBy: { createdAt: 'desc' } });
  const named = shops.find((s) => norm(s.name) === norm(request?.shopName)) || shops[0];
  if (named) return named;
  if (!(await holdsRole(user, 'MERCHANT'))) return null;

  const name = request?.shopName.trim() || `${user.fullName || 'My'} Store`;
  // A shop of that name without an owner may be this one, but only staff can tell.
  if (await nameIsTaken(name, user.id)) return null;
  const location = request?.location.trim() || 'Haveri, Karnataka';
  return prisma.shop.create({
    data: {
      ownerId: user.id,
      name,
      category: request?.serviceType?.trim() || 'Retail',
      location,
      address: location,
      phone: request?.phone || user.phone || '',
      email: request?.email || user.email,
      imageUrl: request?.imageUrl || null,
      status: 'ACTIVE',
      foodLicence: request?.foodLicence,
      foodLicenceExpiry: request?.foodLicenceExpiry,
      foodLicencePhoto: request?.foodLicencePhoto,
    },
  });
}

const norm = (value?: string | null) => (value || '').trim().toLowerCase();
const digits = (value?: string | null) => (value || '').replace(/\D/g, '').slice(-10);

/**
 * Adds the owner columns and, once, fills them for records made before they existed.
 * A record is given to a person only when an approved application or their login e-mail proves it.
 */
export async function prepareDatabase() {
  for (const table of ['Shop', 'Service', 'DigitalServiceProvider', 'Deal']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "ownerId" TEXT`);
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "${table}_ownerId_idx" ON "${table}" ("ownerId")`);
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "passwordChangedAt" TIMESTAMP(3)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "otp" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Order"
    ADD COLUMN IF NOT EXISTS "deliveryMode" TEXT NOT NULL DEFAULT 'DELIVERY',
    ADD COLUMN IF NOT EXISTS "pickupOtp" TEXT,
    ADD COLUMN IF NOT EXISTS "driverId" TEXT,
    ADD COLUMN IF NOT EXISTS "driverName" TEXT,
    ADD COLUMN IF NOT EXISTS "driverPhone" TEXT,
    ADD COLUMN IF NOT EXISTS "shopRating" INTEGER,
    ADD COLUMN IF NOT EXISTS "shopFeedback" TEXT,
    ADD COLUMN IF NOT EXISTS "driverRating" INTEGER,
    ADD COLUMN IF NOT EXISTS "driverFeedback" TEXT,
    ADD COLUMN IF NOT EXISTS "declinedBy" TEXT[] DEFAULT ARRAY[]::TEXT[]`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "stockHeld" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Order"
    ADD COLUMN IF NOT EXISTS "statusAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "driverAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "remindedAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "cancelReason" TEXT,
    ADD COLUMN IF NOT EXISTS "returnReason" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "RideBooking" ADD COLUMN IF NOT EXISTS "acceptedAt" TIMESTAMP(3), ADD COLUMN IF NOT EXISTS "cancelReason" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Notification" ADD COLUMN IF NOT EXISTS "target" TEXT`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "heldStock" INTEGER NOT NULL DEFAULT 0`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "Order_driverId_idx" ON "Order" ("driverId")`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "SystemSetting" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL, "updatedAt" TIMESTAMP NOT NULL DEFAULT NOW())`);
  // Unlogged: fast to write, and after a crash of the database it only starts counting again.
  await prisma.$executeRawUnsafe(`CREATE UNLOGGED TABLE IF NOT EXISTS "Attempt" ("key" TEXT PRIMARY KEY, "count" INTEGER NOT NULL, "resetAt" TIMESTAMPTZ NOT NULL)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "openingHours" JSONB, ADD COLUMN IF NOT EXISTS "isPaused" BOOLEAN NOT NULL DEFAULT false`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Order" ADD COLUMN IF NOT EXISTS "missing" JSONB`);
  for (const table of ['Shop', 'JoinRequest']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "foodLicence" TEXT, ADD COLUMN IF NOT EXISTS "foodLicenceExpiry" TEXT, ADD COLUMN IF NOT EXISTS "foodLicencePhoto" TEXT`);
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "suspendReason" TEXT, ADD COLUMN IF NOT EXISTS "licenceReminded" TEXT, ADD COLUMN IF NOT EXISTS "pendingChange" JSONB`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "reviewReason" TEXT`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "WorkerProfile" (
    "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "hours" JSONB, "latitude" DOUBLE PRECISION, "longitude" DOUBLE PRECISION, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ServiceBooking" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL, "userName" TEXT NOT NULL, "userPhone" TEXT NOT NULL,
    "workerId" TEXT NOT NULL, "workerName" TEXT NOT NULL, "workerPhone" TEXT,
    "serviceId" TEXT NOT NULL, "serviceTitle" TEXT NOT NULL, "category" TEXT NOT NULL, "priceLabel" TEXT NOT NULL,
    "address" TEXT NOT NULL, "latitude" DOUBLE PRECISION NOT NULL, "longitude" DOUBLE PRECISION NOT NULL, "distanceKm" DOUBLE PRECISION NOT NULL, "note" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL, "answerBy" TIMESTAMP(3) NOT NULL, "status" TEXT NOT NULL, "startOtp" TEXT NOT NULL, "finishOtp" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3), "startedAt" TIMESTAMP(3), "endedAt" TIMESTAMP(3), "endReason" TEXT, "rating" INTEGER, "feedback" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServiceBooking_userId_idx" ON "ServiceBooking" ("userId")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServiceBooking_workerId_startsAt_idx" ON "ServiceBooking" ("workerId", "startsAt")`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ServiceBooking_status_idx" ON "ServiceBooking" ("status")`);
  // The database itself keeps two customers from getting the same hour of a worker. Prisma's schema cannot say this.
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ServiceBooking_slot_key" ON "ServiceBooking" ("workerId", "startsAt") WHERE "status" IN ('REQUESTED', 'ACCEPTED', 'STARTED')`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "ServiceBooking"
    ADD COLUMN IF NOT EXISTS "workerRating" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "asked" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "homeServiceId" TEXT,
    ADD COLUMN IF NOT EXISTS "hours" INTEGER NOT NULL DEFAULT 1`);
  // Two taps on "Book" at once must not send two workers.
  await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "ServiceBooking_same_key" ON "ServiceBooking" ("userId", "homeServiceId", "startsAt") WHERE "status" IN ('REQUESTED', 'ACCEPTED', 'STARTED')`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "HomeService" (
    "id" TEXT PRIMARY KEY, "skill" TEXT NOT NULL, "name" TEXT NOT NULL, "description" TEXT NOT NULL, "price" INTEGER NOT NULL, "priceFrom" BOOLEAN NOT NULL DEFAULT false,
    "hours" INTEGER NOT NULL DEFAULT 1, "isActive" BOOLEAN NOT NULL DEFAULT true, "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await prisma.$executeRawUnsafe(`ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "ownerEmail" TEXT`);
  await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "SavedAddress" (
    "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "name" TEXT NOT NULL, "address" TEXT NOT NULL, "latitude" DOUBLE PRECISION NOT NULL, "longitude" DOUBLE PRECISION NOT NULL, "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "SavedAddress_userId_idx" ON "SavedAddress" ("userId")`);
  await addFirstHomeServices();
  await sealAadhaarNumbers();
  await dropInventedRatings();
  const done: any[] = await prisma.$queryRawUnsafe(`SELECT 1 FROM "SystemSetting" WHERE "key" = 'OWNERS_LINKED'`);
  if (done.length === 0) {
    await linkOwners();
    await prisma.$executeRawUnsafe(`INSERT INTO "SystemSetting" ("key", "value") VALUES ('OWNERS_LINKED', 'true') ON CONFLICT DO NOTHING`);
  }
}

/** Encrypts the numbers from before the encryption. With another key than before it stops the start, before anything is saved with it. */
async function sealAadhaarNumbers() {
  for (const table of ['User', 'TransportProvider', 'JoinRequest']) {
    const [sealed] = await prisma.$queryRawUnsafe<{ value: string }[]>(`SELECT "aadhaarNumber" AS value FROM "${table}" WHERE "aadhaarNumber" LIKE '${SEALED}%' LIMIT 1`);
    try {
      if (sealed) unseal(sealed.value);
    } catch {
      throw new Error('IDENTITY_KEY is not the one the saved Aadhaar numbers were encrypted with. Put the old one back.');
    }
    const plain = await prisma.$queryRawUnsafe<{ id: string; value: string }[]>(
      `SELECT "id", "aadhaarNumber" AS value FROM "${table}" WHERE "aadhaarNumber" <> '' AND "aadhaarNumber" NOT LIKE '${SEALED}%'`);
    for (const { id, value } of plain) await prisma.$executeRawUnsafe(`UPDATE "${table}" SET "aadhaarNumber" = $1 WHERE "id" = $2 AND "aadhaarNumber" = $3`, seal(value), id, value);
    if (plain.length) console.log(`[Identity] Encrypted ${plain.length} Aadhaar numbers in ${table}.`);
  }
}

/** Nobody has stars before the first rating. Once, takes away the ones that earlier versions gave to every new business. */
async function dropInventedRatings() {
  for (const table of ['Shop', 'Service', 'TransportProvider', 'DigitalServiceProvider']) {
    await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ALTER COLUMN "rating" DROP DEFAULT`);
  }
  await prisma.$executeRawUnsafe(`ALTER TABLE "RideBooking" ALTER COLUMN "driverRating" DROP DEFAULT`);
  for (const table of ['Shop', 'Service']) await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ALTER COLUMN "reviewCount" SET DEFAULT 0`);
  const claimed = await prisma.$executeRawUnsafe(`INSERT INTO "SystemSetting" ("key", "value") VALUES ('REAL_RATINGS', 'true') ON CONFLICT DO NOTHING`);
  if (!claimed) return;
  // Only the start values of real businesses. Stars that staff or customers gave stay.
  await prisma.$transaction([
    prisma.$executeRaw`UPDATE "Shop" SET "rating" = NULL, "reviewCount" = 0 WHERE "ownerId" IS NOT NULL AND "rating" = 4.5 AND "reviewCount" = 120`,
    prisma.$executeRaw`UPDATE "Service" SET "rating" = NULL, "reviewCount" = 0 WHERE "ownerId" IS NOT NULL AND (("rating" = 4.9 AND "reviewCount" = 1) OR ("rating" = 4.8 AND "reviewCount" = 150))`,
    prisma.$executeRaw`UPDATE "DigitalServiceProvider" SET "rating" = NULL WHERE "ownerId" IS NOT NULL AND "rating" = 4.9`,
    prisma.$executeRaw`UPDATE "TransportProvider" t SET "rating" = NULL WHERE "userId" IS NOT NULL AND "rating" = 4.7
      AND NOT EXISTS (SELECT 1 FROM "RideBooking" WHERE "driverId" = t."id" AND "rating" IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM "Order" WHERE "driverId" = t."id" AND "driverRating" IS NOT NULL)`,
  ]);
}

async function linkOwners() {
  const approved = await prisma.joinRequest.findMany({ where: { status: 'APPROVED' }, include: { user: true }, orderBy: { createdAt: 'asc' } });
  const merchants = await prisma.user.findMany({ where: { role: 'MERCHANT' } });
  const of = (role: PartnerRole) => approved.filter((r) => r.role === role);
  // Two people with the same phone or e-mail prove nothing.
  const onlyOne = (ids: string[]) => (new Set(ids).size === 1 ? ids[0] : null);
  const linked = { shops: 0, services: 0, digital: 0, deals: 0, drivers: 0 };

  for (const shop of await prisma.shop.findMany({ where: { ownerId: null } })) {
    const requests = of('MERCHANT');
    const byName = onlyOne(requests.filter((r) => norm(r.shopName) === norm(shop.name)).map((r) => r.userId));
    const email = norm(shop.email);
    const byEmail = email ? onlyOne([
      ...requests.filter((r) => norm(r.email) === email || norm(r.user.email) === email).map((r) => r.userId),
      ...merchants.filter((u) => norm(u.email) === email).map((u) => u.id),
    ]) : null;
    const byPhone = digits(shop.phone) ? onlyOne(requests.filter((r) => digits(r.phone) === digits(shop.phone)).map((r) => r.userId)) : null;
    const ownerId = byName || byEmail || byPhone;
    if (ownerId) {
      await prisma.shop.update({ where: { id: shop.id }, data: { ownerId } });
      linked.shops++;
    }
  }

  const provider = (role: PartnerRole, suffix: string, name: string, phone: string | null) => {
    const requests = of(role);
    return onlyOne(requests.filter((r) => norm(r.shopName) === norm(name)).map((r) => r.userId))
      || onlyOne(requests.filter((r) => r.user.fullName && norm(`${r.user.fullName} ${suffix}`) === norm(name)).map((r) => r.userId))
      || (digits(phone) ? onlyOne(requests.filter((r) => digits(r.phone) === digits(phone) || digits(r.user.phone) === digits(phone)).map((r) => r.userId)) : null);
  };
  for (const s of await prisma.service.findMany({ where: { ownerId: null } })) {
    const ownerId = provider('MANUAL_SERVICE_PROVIDER', 'Services', s.providerName, s.phone);
    if (ownerId) {
      await prisma.service.update({ where: { id: s.id }, data: { ownerId } });
      linked.services++;
    }
  }
  for (const p of await prisma.digitalServiceProvider.findMany({ where: { ownerId: null } })) {
    const ownerId = provider('DIGITAL_SERVICE_PROVIDER', 'Digital Studio', p.name, p.phone);
    if (ownerId) {
      await prisma.digitalServiceProvider.update({ where: { id: p.id }, data: { ownerId } });
      linked.digital++;
    }
  }

  const ownedShops = await prisma.shop.findMany({ where: { ownerId: { not: null } }, select: { name: true, ownerId: true } });
  for (const d of await prisma.deal.findMany({ where: { ownerId: null } })) {
    const ownerId = onlyOne(ownedShops.filter((s) => norm(s.name) === norm(d.merchantName)).map((s) => s.ownerId!))
      || provider('MANUAL_SERVICE_PROVIDER', 'Services', d.merchantName, null)
      || provider('DIGITAL_SERVICE_PROVIDER', 'Digital Studio', d.merchantName, null);
    if (ownerId) {
      await prisma.deal.update({ where: { id: d.id }, data: { ownerId } });
      linked.deals++;
    }
  }

  for (const driver of await prisma.transportProvider.findMany({ where: { userId: null } })) {
    const userId = digits(driver.phone) ? onlyOne(of('TRANSPORT').filter((r) => digits(r.phone) === digits(driver.phone)).map((r) => r.userId)) : null;
    if (userId) {
      await prisma.transportProvider.update({ where: { id: driver.id }, data: { userId } });
      linked.drivers++;
    }
  }
  console.log('[Owners] Linked existing records to their owners:', linked);
}
