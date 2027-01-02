import { Counter, Gauge, Registry } from 'prom-client';
import { prisma } from '../lib/prisma';

/** Numbers about the business and the background jobs. They exist once, so the first process has them (see lib/monitor.ts). */
const once = new Registry();
const lastDay = () => ({ createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } });

const orders = new Gauge({ name: 'citylinks_orders_last_day', help: 'Orders of the last 24 hours by their present status', labelNames: ['status'], registers: [once] });
const sales = new Gauge({ name: 'citylinks_sales_last_day_rupees', help: 'Delivered orders of the last 24 hours', registers: [once] });
const rides = new Gauge({ name: 'citylinks_rides_last_day', help: 'Rides of the last 24 hours by their present status', labelNames: ['status'], registers: [once] });
const jobs = new Gauge({ name: 'citylinks_job_last_success_seconds', help: 'When a background job last worked', labelNames: ['task'], registers: [once] });

const ORDERS = ['PLACED', 'CONFIRMED', 'READY', 'DISPATCHED', 'DELIVERED', 'CANCELLED'];
const RIDES = ['REQUESTED', 'ACCEPTED', 'ONGOING', 'DESTINATION_REACHED', 'COMPLETED', 'CANCELLED'];

export async function businessNumbers(): Promise<string> {
  try {
    const [byOrder, byRide] = await Promise.all([
      prisma.order.groupBy({ by: ['orderStatus'], where: lastDay(), _count: true, _sum: { totalAmount: true } }),
      prisma.rideBooking.groupBy({ by: ['status'], where: lastDay(), _count: true }),
    ]);
    for (const status of ORDERS) orders.set({ status }, byOrder.find((o) => o.orderStatus === status)?._count ?? 0);
    for (const status of RIDES) rides.set({ status }, byRide.find((r) => r.status === status)?._count ?? 0);
    sales.set(byOrder.find((o) => o.orderStatus === 'DELIVERED')?._sum.totalAmount ?? 0);
  } catch (err) {
    // The rest of the numbers is needed most when the database is down.
    console.error('[Numbers] Could not count orders and rides:', err);
    for (const gauge of [orders, rides, sales]) gauge.reset();
  }
  return once.metrics();
}

export const jobWorked = (task: string) => jobs.setToCurrentTime({ task });

/** Without these mails nobody can open an account, so Grafana warns when they fail. */
export const mails = new Counter({ name: 'citylinks_mails_total', help: 'Mails with a code', labelNames: ['result'] });
