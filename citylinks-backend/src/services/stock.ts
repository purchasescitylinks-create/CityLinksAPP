import { Order, Prisma, Product } from '@prisma/client';
import { prisma } from '../lib/prisma';

/*
 * An accepted order holds its products: the shop still has them, but nobody else can buy them.
 * They leave the stock when the parcel leaves the shop: with the delivery partner, the shop itself or the customer.
 * A cancelled order gives them back.
 */

/** What customers see: the stock without what is held for accepted orders. */
export const forSale = <T extends Pick<Product, 'stock' | 'heldStock'>>({ heldStock, ...product }: T) => ({
  ...product, stock: Math.max(0, product.stock - heldStock),
});

/** Its message is for the shop or the customer. */
export class ShortStock extends Error {}

type Step = Partial<Pick<Order, 'orderStatus' | 'paymentStatus' | 'pickupOtp' | 'driverId' | 'driverName' | 'driverPhone' | 'cancelReason' | 'returnReason'>>;

const money = (value: number) => Math.round(value * 100) / 100;

// The same order for everyone, so that two orders for the same products cannot block each other.
const linesOf = (items: Prisma.JsonValue) =>
  (Array.isArray(items) ? (items as { productId?: string; quantity?: number }[]) : [])
    .filter((i): i is { productId: string; quantity: number } => !!i?.productId && Number(i.quantity) > 0)
    .sort((a, b) => (a.productId < b.productId ? -1 : 1));

/**
 * Changes an order only while it is still in one of the states in `from`, together with the stock.
 * Two taps at once cannot both succeed, so nothing is held or taken twice.
 */
export const moveOrder = (id: string, from: string[], data: Step, driverId?: string | null): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    const [old] = await tx.$queryRaw<Pick<Order, 'orderStatus' | 'items' | 'stockHeld'>[]>`
      SELECT "orderStatus", "items", "stockHeld" FROM "Order" WHERE "id" = ${id} FOR UPDATE`;
    if (!old) return false;
    const hold = data.orderStatus === 'CONFIRMED';
    const leaves = ['DISPATCHED', 'DELIVERED'].includes(data.orderStatus ?? '') && old.orderStatus !== 'DISPATCHED';
    const cancelled = data.orderStatus === 'CANCELLED';
    const { count } = await tx.order.updateMany({
      where: { id, orderStatus: { in: from }, ...(driverId === undefined ? {} : { driverId }) },
      data: { ...data, statusAt: new Date(), remindedAt: null, ...(hold ? { stockHeld: true } : leaves || cancelled ? { stockHeld: false } : {}) },
    });
    if (!count) return false;

    if (hold) {
      for (const { productId, quantity } of linesOf(old.items)) {
        const held = await tx.$executeRaw`
          UPDATE "Product" SET "heldStock" = "heldStock" + ${quantity} WHERE "id" = ${productId} AND "stock" - "heldStock" >= ${quantity}`;
        if (held) continue;
        const product = await tx.product.findUnique({ where: { id: productId } });
        if (product) throw new ShortStock(`This order needs ${quantity} × ${product.name}, but only ${forSale(product).stock} are free. Send what you have, or correct your stock first.`);
      }
    } else if (leaves) {
      for (const { productId, quantity } of linesOf(old.items)) {
        await tx.$executeRaw`
          UPDATE "Product" SET "stock" = GREATEST(0, "stock" - ${quantity}), "heldStock" = GREATEST(0, "heldStock" - ${old.stockHeld ? quantity : 0}) WHERE "id" = ${productId}`;
      }
    } else if (cancelled) {
      const back = old.orderStatus === 'DISPATCHED'; // the parcel came back to the shop
      for (const { productId, quantity } of linesOf(old.items)) {
        await tx.$executeRaw`
          UPDATE "Product" SET "stock" = "stock" + ${back ? quantity : 0}, "heldStock" = GREATEST(0, "heldStock" - ${old.stockHeld ? quantity : 0}) WHERE "id" = ${productId}`;
      }
    }
    return true;
  });

type Item = { productId: string; productName: string; quantity: number; price: number; itemTotal: number };
export type Missing = Pick<Item, 'productId' | 'productName' | 'quantity'>;

/**
 * Leaves out what the shop does not have: `have` holds the new numbers, and other items stay as they are. A new order is
 * accepted by it. The delivery fee does not go up when the order gets smaller.
 * Null when the order has moved on, or when nothing would be left out or nothing would be left.
 */
export const reduceOrder = (id: string, have: Map<string, number>) =>
  prisma.$transaction(async (tx) => {
    const [old] = await tx.$queryRaw<Pick<Order, 'orderStatus' | 'items' | 'stockHeld' | 'missing' | 'deliveryFee'>[]>`
      SELECT "orderStatus", "items", "stockHeld", "missing", "deliveryFee" FROM "Order" WHERE "id" = ${id} FOR UPDATE`;
    if (!old || !['PLACED', 'CONFIRMED'].includes(old.orderStatus)) return null;

    const items = (Array.isArray(old.items) ? old.items : []) as unknown as Item[];
    const left = (i: Item) => Math.min(i.quantity, have.get(i.productId) ?? i.quantity);
    const without = items.filter((i) => left(i) < i.quantity).map((i) => ({ productId: i.productId, productName: i.productName, quantity: i.quantity - left(i) }));
    const kept = items.filter((i) => left(i) > 0).map((i) => ({ ...i, quantity: left(i), itemTotal: money(i.price * left(i)) }));
    if (!without.length || !kept.length) return null;

    // Before the products, like in moveOrder. The hold below fails the whole step when even the rest is not free.
    const missing: Missing[] = [...((old.missing as unknown as Missing[] | null) ?? [])];
    for (const m of without) {
      const before = missing.findIndex((other) => other.productId === m.productId);
      if (before < 0) missing.push(m);
      else missing[before] = { ...m, quantity: missing[before].quantity + m.quantity };
    }
    const subtotal = money(kept.reduce((sum, i) => sum + i.itemTotal, 0));
    const order = await tx.order.update({
      where: { id },
      data: {
        items: kept, missing, subtotal, totalAmount: money(subtotal + old.deliveryFee), orderStatus: 'CONFIRMED', stockHeld: true,
        ...(old.orderStatus === 'PLACED' ? { statusAt: new Date(), remindedAt: null } : {}),
      },
    });

    for (const { productId, quantity } of linesOf(old.items)) {
      const now = kept.find((i) => i.productId === productId)?.quantity ?? 0;
      const more = now - (old.stockHeld ? quantity : 0);
      const held = await tx.$executeRaw`
        UPDATE "Product" SET "heldStock" = GREATEST(0, "heldStock" + ${more}) WHERE "id" = ${productId} AND (${more} <= 0 OR "stock" - "heldStock" >= ${more})`;
      const product = held ? null : await tx.product.findUnique({ where: { id: productId } });
      if (product) throw new ShortStock(`Only ${forSale(product).stock} × ${product.name} are free. Choose a smaller number.`);
      // The shelf is empty, so nobody else can order it until the shop corrects its stock.
      if (now < quantity) await tx.$executeRaw`UPDATE "Product" SET "stock" = LEAST("stock", "heldStock") WHERE "id" = ${productId}`;
    }
    return { order, without };
  });

/** For each new order of a shop: the products of which the new orders together, or this one alone, want more than is free. */
export async function stockWarnings(shopId: string): Promise<Map<string, string[]>> {
  const orders = await prisma.order.findMany({
    where: { shopId, orderStatus: 'PLACED', createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }, select: { id: true, items: true },
  });
  const wanted = new Map<string, { quantity: number; orders: string[] }>();
  for (const order of orders) {
    for (const { productId, quantity } of linesOf(order.items)) {
      const before = wanted.get(productId);
      wanted.set(productId, { quantity: (before?.quantity ?? 0) + quantity, orders: [...(before?.orders ?? []), order.id] });
    }
  }
  const warnings = new Map<string, string[]>();
  for (const product of await prisma.product.findMany({ where: { id: { in: [...wanted.keys()] } } })) {
    const { quantity, orders: ids } = wanted.get(product.id)!;
    const free = forSale(product).stock;
    if (quantity <= free) continue;
    const who = ids.length > 1 ? `${ids.length} new orders together want` : 'This order wants';
    for (const id of ids) warnings.set(id, [...(warnings.get(id) ?? []), `${who} ${quantity} × ${product.name}, but only ${free} ${free === 1 ? 'is' : 'are'} free.`]);
  }
  return warnings;
}
