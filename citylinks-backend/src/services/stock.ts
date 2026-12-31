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
        if (product) throw new ShortStock(`This order needs ${quantity} × ${product.name}, but only ${forSale(product).stock} are free. Correct your stock first.`);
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
