import { prisma } from '../lib/prisma';
import { OPEN_BOOKINGS } from './bookings';
import { OPEN_ORDERS, RUNNING_RIDES } from './deliveries';

// Older ones were forgotten. They must not keep anybody from closing an account.
const recent = () => ({ gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) });

export const shopOpenOrders = (shopIds: string[]) =>
  prisma.order.count({ where: { shopId: { in: shopIds }, orderStatus: { in: OPEN_ORDERS }, createdAt: recent() } });

/** Why this person cannot close the shop, the driver profile or the home services now, or null. Other people are waiting for it. */
export async function openPartnerWork(userId: string, { shop, driver, worker }: { shop: boolean; driver: boolean; worker: boolean }): Promise<string | null> {
  if (shop) {
    const shops = await prisma.shop.findMany({ where: { ownerId: userId }, select: { id: true } });
    const orders = await shopOpenOrders(shops.map((s) => s.id));
    if (orders) return `Your shop still has ${orders} open ${orders === 1 ? 'order' : 'orders'}. Deliver or cancel them first.`;
  }
  if (driver) {
    const drivers = await prisma.transportProvider.findMany({ where: { userId }, select: { id: true } });
    const mine = { driverId: { in: drivers.map((d) => d.id) }, createdAt: recent() };
    const [rides, deliveries] = await Promise.all([
      prisma.rideBooking.count({ where: { ...mine, status: { in: RUNNING_RIDES } } }),
      prisma.order.count({ where: { ...mine, orderStatus: { in: ['READY', 'DISPATCHED'] }, returnReason: null } }),
    ]);
    if (rides + deliveries) return 'You still have a ride or a delivery. Finish it or give it back first.';
  }
  if (worker && (await prisma.serviceBooking.count({ where: { workerId: userId, status: { in: OPEN_BOOKINGS } } }))) {
    return 'You still have work that customers booked. Finish or decline it first.';
  }
  return null;
}

/** The same for the whole account */
export async function openWork(userId: string): Promise<string | null> {
  const [orders, rides, bookings] = await Promise.all([
    prisma.order.count({ where: { userId, orderStatus: { in: OPEN_ORDERS }, createdAt: recent() } }),
    prisma.rideBooking.count({ where: { userId, status: { in: RUNNING_RIDES }, createdAt: recent() } }),
    prisma.serviceBooking.count({ where: { userId, status: { in: OPEN_BOOKINGS } } }), // these always end by themselves
  ]);
  if (orders) return `You still have ${orders} open ${orders === 1 ? 'order' : 'orders'}. Receive or cancel ${orders === 1 ? 'it' : 'them'} first.`;
  if (rides) return 'You still have a ride. Finish or cancel it first.';
  if (bookings) return 'You still have a booked service. Finish or cancel it first.';
  return openPartnerWork(userId, { shop: true, driver: true, worker: true });
}
