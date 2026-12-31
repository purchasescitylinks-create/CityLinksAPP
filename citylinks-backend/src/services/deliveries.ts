import crypto from 'crypto';
import { Order, Prisma, TransportProvider } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createAndSendNotification } from './notificationService';
import { moveOrder } from './stock';

/** Rides that keep a driver busy */
export const RUNNING_RIDES = ['REQUESTED', 'ACCEPTED', 'ONGOING', 'DESTINATION_REACHED'];
/** With a driver set, an order in one of these keeps that driver busy, except on its way back to the shop. */
const RUNNING_DELIVERIES = ['READY', 'DISPATCHED'];
/** Orders that are not finished */
export const OPEN_ORDERS = ['PLACED', 'CONFIRMED', ...RUNNING_DELIVERIES];
/** How far a shop delivers, and how far a driver is sent to a shop */
export const FARTHEST_KM = 25;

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

/** Held while a driver gets an order or a ride, over all processes, so that nobody gets two at once. */
export const lockDrivers = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(727501)`;

/** The drivers with a ride, or with an order they carry or fetch */
export async function busyDriverIds(tx: Pick<typeof prisma, 'rideBooking' | 'order'> = prisma, rides = RUNNING_RIDES): Promise<string[]> {
  const [riding, delivering] = await Promise.all([
    tx.rideBooking.findMany({ where: { driverId: { not: null }, status: { in: rides } }, select: { driverId: true } }),
    tx.order.findMany({ where: { driverId: { not: null }, orderStatus: { in: RUNNING_DELIVERIES }, returnReason: null }, select: { driverId: true } }),
  ]);
  return [...riding, ...delivering].map((r) => r.driverId!);
}

type Place = { latitude: number | null; longitude: number | null };
/** In a straight line. Null when one of the places is not known. */
export function kmBetween(a: Place, b: Place): number | null {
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
    await lockDrivers(tx);
    // Drivers who closed their account
    await tx.$executeRaw`UPDATE "Order" SET "driverId" = NULL, "driverName" = NULL, "driverPhone" = NULL
      WHERE "driverId" IS NOT NULL AND "orderStatus" IN ('READY', 'DISPATCHED')
        AND NOT EXISTS (SELECT 1 FROM "TransportProvider" t WHERE t."id" = "Order"."driverId" AND t."userId" IS NOT NULL)`;

    const waiting = await tx.order.findMany({
      where: { orderStatus: 'READY', deliveryMode: 'DELIVERY', driverId: null }, orderBy: { createdAt: 'asc' }, omit: { declinedBy: false },
    });
    if (!waiting.length) return [];
    const shops = await tx.shop.findMany({ where: { id: { in: waiting.map((o) => o.shopId) } }, omit: { ownerId: false } });
    let free = await tx.transportProvider.findMany({ where: { isAvailable: true, userId: { not: null }, id: { notIn: await busyDriverIds(tx) } } });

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
        data: { driverId: driver.id, driverName: driver.name, driverPhone: driver.phone, driverAt: new Date() },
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

/** How long a shop has to accept an order. The website shows the same time (ACCEPT_MINUTES in its back-end/src/services/shape.ts). */
export const ACCEPT_MINUTES = 5;
export const NEW_ORDER = '🔔 New order: accept and pack';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60 * 1000);

export const ownerOf = async (shopId: string) => (await prisma.shop.findUnique({ where: { id: shopId }, select: { ownerId: true } }))?.ownerId;

/** Cancels an order, frees its stock and tells everyone it concerns. False when the order has moved on. */
export async function cancelOrder(
  order: Pick<Order, 'id' | 'userId' | 'shopId' | 'shopName' | 'driverId'>, from: string[], reason: string, by: 'customer' | 'shop' | 'time', driverId?: string | null,
): Promise<boolean> {
  if (!(await moveOrder(order.id, from, { orderStatus: 'CANCELLED', cancelReason: reason }, driverId))) return false;
  const owner = await ownerOf(order.shopId);
  if (owner) await prisma.notification.deleteMany({ where: { userId: owner, type: 'order', title: NEW_ORDER, message: { startsWith: `Order #${order.id} ` } } });
  if (by !== 'customer') await orderNotice(order.userId, order.id, '❌ Order cancelled', `Your order #${order.id} from ${order.shopName || 'the shop'} is cancelled: ${reason}. You pay nothing.`);
  if (by === 'customer' || (by === 'time' && !from.includes('PLACED'))) await orderNotice(owner, order.id, '❌ Order cancelled', `Order #${order.id} is cancelled: ${reason}.`, '/received-orders');
  if (order.driverId) {
    const driver = await prisma.transportProvider.findUnique({ where: { id: order.driverId } });
    await orderNotice(driver?.userId, order.id, '❌ Delivery cancelled', `Order #${order.id} is cancelled. You do not have to pick it up.`, '/transport-dashboard');
    void assignDriversSoon(); // the driver is free again
  }
  return true;
}

/** Cancels the orders that their shop did not accept in time, takes the notification away from the shop and tells the customer. */
export async function cancelUnaccepted() {
  // shortcut: orders older than a day stay as they are, so that the first run does not cancel old orders the shop handed over without the app.
  const late = await prisma.order.findMany({ where: { orderStatus: 'PLACED', createdAt: { lte: ago(ACCEPT_MINUTES), gte: ago(24 * 60) } } });
  // The shop may accept at this very moment, or another server may have cancelled it: only one of them can win.
  for (const order of late) await cancelOrder(order, ['PLACED'], `the shop did not accept it within ${ACCEPT_MINUTES} minutes`, 'time');
}

/** Minutes after which a reminder goes out, and after which the order is cancelled */
export const WAITING = {
  pack: { remind: 30, cancel: 120 },
  driver: { remind: 15, cancel: 90 },
  collect: { remind: 180, cancel: 24 * 60 },
};
/** How long a driver has to fetch an order before someone else gets it */
export const FETCH_MINUTES = 30;

/** Ends the waiting of accepted orders: nobody packs them, no driver is found or comes, or nobody collects them. */
export async function endWaiting() {
  const slow = await prisma.order.findMany({ where: { orderStatus: 'READY', driverId: { not: null }, driverAt: { lte: ago(FETCH_MINUTES) } } });
  for (const order of slow) {
    if (await releaseDriver(order.id, order.driverId!)) {
      const driver = await prisma.transportProvider.findUnique({ where: { id: order.driverId! } });
      await orderNotice(driver?.userId, order.id, 'Delivery taken back', `You did not pick up order #${order.id} within ${FETCH_MINUTES} minutes, so someone else gets it.`, '/transport-dashboard');
    }
  }
  if (slow.length) await assignDriversSoon();

  const kinds = [
    { ...WAITING.pack, where: { orderStatus: 'CONFIRMED' }, reason: 'the shop did not pack it in time' },
    { ...WAITING.driver, where: { orderStatus: 'READY', deliveryMode: 'DELIVERY', driverId: null }, reason: 'no delivery partner was free' },
    { ...WAITING.collect, where: { orderStatus: 'READY', deliveryMode: 'PICKUP' }, reason: 'it was not collected within a day' },
  ];
  for (const { remind, cancel, where, reason } of kinds) {
    for (const order of await prisma.order.findMany({ where: { ...where, statusAt: { lte: ago(cancel) } } })) {
      await cancelOrder(order, [where.orderStatus], reason, 'time', where.driverId);
    }
    const waiting = { ...where, statusAt: { lte: ago(remind) }, remindedAt: null };
    for (const order of await prisma.order.findMany({ where: waiting })) {
      const { count } = await prisma.order.updateMany({ where: { ...waiting, id: order.id }, data: { remindedAt: new Date() } });
      if (!count) continue;
      const owner = await ownerOf(order.shopId);
      if (where.orderStatus === 'CONFIRMED') {
        await orderNotice(owner, order.id, '⏰ Order waits for packing', `Order #${order.id} is accepted but not packed. After ${cancel / 60} hours it is cancelled.`, '/received-orders');
      } else if (where.deliveryMode === 'PICKUP') {
        await orderNotice(order.userId, order.id, '⏰ Your order is waiting', `Order #${order.id} is packed at ${order.shopName || 'the shop'}. Please collect it within a day.`);
      } else {
        await orderNotice(owner, order.id, '⏰ No delivery partner yet', `Nobody is free for order #${order.id}. Deliver it yourself, or cancel it.`, '/received-orders');
        await orderNotice(order.userId, order.id, '⏰ Looking for a delivery partner', `Order #${order.id} is packed, but nobody is free to bring it yet. You can wait or cancel it.`);
      }
    }
  }
}

/** Takes an order that was not picked up yet away from its driver, who does not get it again. */
export const releaseDriver = async (id: string, driverId: string) =>
  (await prisma.order.updateMany({
    where: { id, orderStatus: 'READY', driverId },
    data: { driverId: null, driverName: null, driverPhone: null, driverAt: null, declinedBy: { push: driverId } },
  })).count > 0;

/** For callers whose own work is already done: a failure here is tried again by the timer. */
export const assignDriversSoon = () => assignDrivers().catch((err) => console.error('[Deliveries] Could not assign drivers:', err));
