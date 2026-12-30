import crypto from 'crypto';
import { Order, TransportProvider } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createAndSendNotification } from './notificationService';

/** Rides that keep a driver busy */
export const RUNNING_RIDES = ['REQUESTED', 'ACCEPTED', 'ONGOING', 'DESTINATION_REACHED'];
/** With a driver set, an order in one of these keeps that driver busy. */
const RUNNING_DELIVERIES = ['READY', 'DISPATCHED'];
const FARTHEST_KM = 25;

export const newCode = () => crypto.randomInt(1000, 10000).toString();

/** A pickup code that no other open order of the shop has, so that it can only fit the right parcel. */
export async function newPickupCode(order: { shopId: string; otp: string | null }) {
  const open = await prisma.order.findMany({ where: { shopId: order.shopId, orderStatus: 'READY' }, select: { pickupOtp: true } });
  const taken = new Set([order.otp, ...open.map((o) => o.pickupOtp)]);
  let code = newCode();
  for (let i = 0; i < 100 && taken.has(code); i++) code = newCode();
  return code;
}

export const orderNotice = (userId: string | null | undefined, orderId: string, title: string, message: string, route = '/orders') =>
  userId ? createAndSendNotification({ userId, title, message, type: 'order', route, data: { orderId } }) : null;

/** The drivers who are carrying an order or on the way to fetch one */
export async function deliveringDriverIds(): Promise<string[]> {
  const orders = await prisma.order.findMany({ where: { driverId: { not: null }, orderStatus: { in: RUNNING_DELIVERIES } }, select: { driverId: true } });
  return orders.map((o) => o.driverId!);
}

type Place = { latitude: number | null; longitude: number | null };
function kmBetween(a: Place, b: Place): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null;
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/**
 * Gives every packed order that waits for a delivery partner the nearest free driver, the oldest order first.
 * Orders without a free driver keep waiting: this runs again when a driver becomes free and twice a minute.
 */
export async function assignDrivers() {
  const assigned = await prisma.$transaction(async (tx) => {
    // One at a time over all processes, so that two orders never get the same driver.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(727501)`;
    // Drivers who closed their account
    await tx.$executeRaw`UPDATE "Order" SET "driverId" = NULL, "driverName" = NULL, "driverPhone" = NULL
      WHERE "driverId" IS NOT NULL AND "orderStatus" IN ('READY', 'DISPATCHED')
        AND NOT EXISTS (SELECT 1 FROM "TransportProvider" t WHERE t."id" = "Order"."driverId" AND t."userId" IS NOT NULL)`;

    const waiting = await tx.order.findMany({
      where: { orderStatus: 'READY', deliveryMode: 'DELIVERY', driverId: null }, orderBy: { createdAt: 'asc' }, omit: { declinedBy: false },
    });
    if (!waiting.length) return [];
    const rides = await tx.rideBooking.findMany({ where: { status: { in: RUNNING_RIDES }, driverId: { not: null } }, select: { driverId: true } });
    const deliveries = await tx.order.findMany({ where: { orderStatus: { in: RUNNING_DELIVERIES }, driverId: { not: null } }, select: { driverId: true } });
    const shops = await tx.shop.findMany({ where: { id: { in: waiting.map((o) => o.shopId) } }, omit: { ownerId: false } });
    const busy = [...rides, ...deliveries].map((r) => r.driverId!);
    let free = await tx.transportProvider.findMany({ where: { isAvailable: true, userId: { not: null }, id: { notIn: busy } } });

    const result: { order: Order; driver: TransportProvider; shop?: (typeof shops)[number] }[] = [];
    for (const order of waiting) {
      const shop = shops.find((s) => s.id === order.shopId);
      const [nearest] = free
        .filter((d) => d.userId !== order.userId && !order.declinedBy.includes(d.id))
        .map((driver) => ({ driver, km: shop ? kmBetween(shop, driver) : null }))
        .filter(({ km }) => km === null || km <= FARTHEST_KM)
        .sort((a, b) => (a.km ?? FARTHEST_KM) - (b.km ?? FARTHEST_KM));
      if (!nearest) continue;
      const { driver } = nearest;
      const { count } = await tx.order.updateMany({
        where: { id: order.id, orderStatus: 'READY', driverId: null },
        data: { driverId: driver.id, driverName: driver.name, driverPhone: driver.phone },
      });
      if (!count) continue;
      free = free.filter((d) => d !== driver);
      result.push({ order: order as Order, driver, shop });
    }
    return result;
  }, { timeout: 20_000, maxWait: 20_000 });

  for (const { order, driver, shop } of assigned) {
    // The code itself stays with the shop. If it were in here, entering it would not prove that the driver is there.
    await orderNotice(
      driver.userId, order.id, '📦 New delivery for you',
      `Pick up order #${order.id} at ${order.shopName || 'the shop'}, ${shop?.address || shop?.location || ''}. Ask the shop for the 4-digit pickup OTP and enter it to see where to deliver.`,
      '/transport-dashboard'
    );
    await orderNotice(
      shop?.ownerId, order.id, '🛵 Delivery partner assigned',
      `${driver.name} (${driver.phone}) comes to pick up order #${order.id}. Show the pickup OTP when you hand it over.`, '/received-orders'
    );
  }
}

/** For callers whose own work is already done: a failure here is tried again by the timer. */
export const assignDriversSoon = () => assignDrivers().catch((err) => console.error('[Deliveries] Could not assign drivers:', err));
