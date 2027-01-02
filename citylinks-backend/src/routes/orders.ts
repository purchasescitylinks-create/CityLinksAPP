import express from 'express';
import crypto from 'crypto';
import { Order, Prisma } from '@prisma/client';
import { authenticateToken, AuthenticatedRequest } from '../middleware/auth';
import { allowAttempt, clearAttempts, limitTo, TOO_MANY } from '../middleware/limit';
import { requireFeature } from '../services/features';
import { refreshDriverRating, refreshShopRating, reviewOf } from '../services/ratings';
import { mayChange, myShop } from '../services/ownership';
import { FEE_RULE, flatFee, quote } from '../services/fees';
import { openState } from '../services/hours';
import { LISTED } from '../services/shopRules';
import { forSale, moveOrder, reduceOrder, ShortStock, stockWarnings } from '../services/stock';
import { prisma } from '../lib/prisma';
import {
  ACCEPT_MINUTES, assignDriversSoon, cancelOrder, NEW_ORDER, newCode, newPickupCode, OPEN_ORDERS, orderNotice, ownerOf, releaseDriver,
} from '../services/deliveries';

const router = express.Router();

const sameItems = (a: unknown, b: unknown) => {
  const key = (items: any) => (items as { productId: string; quantity: number }[]).map((i) => `${i.productId}:${i.quantity}`).sort().join();
  return key(a) === key(b);
};

const money = (value: number) => Math.round(value * 100) / 100;

/** The order with the owner of its shop, for the steps only the shopkeeper may take. */
async function orderForShop(id: string, req: AuthenticatedRequest) {
  const order = await prisma.order.findUnique({ where: { id }, omit: { otp: false } });
  if (!order) return null;
  const shop = await prisma.shop.findUnique({ where: { id: order.shopId }, select: { ownerId: true } });
  return { order, allowed: mayChange(req.user!, { ownerId: shop?.ownerId ?? null }) };
}

const MOVED_ON = 'This order has moved on. Refresh to see where it stands.';

/** The driver profile of the caller. */
const driverOf = (req: AuthenticatedRequest) =>
  prisma.transportProvider.findFirst({ where: { userId: req.user!.id }, orderBy: { createdAt: 'asc' } });

/** Adds where the shop is. Its phone number is only for the driver: staff can hide the numbers of shops from customers. */
const withShops = async <T extends { shopId: string }>(orders: T[], phone: boolean) => {
  const shops = await prisma.shop.findMany({
    where: { id: { in: orders.map((o) => o.shopId) } }, select: { id: true, address: true, location: true, phone, latitude: true, longitude: true },
  });
  return orders.map((o) => ({ ...o, shop: shops.find((s) => s.id === o.shopId) ?? null }));
};

/** What a driver gets. Who the customer is and where they live is shown only between the pickup and the delivery. */
const forDriver = <T extends { orderStatus: string }>(order: T) =>
  order.orderStatus === 'DISPATCHED'
    ? order
    : { ...order, userId: null, userName: null, userPhone: null, userAddress: null, userLatitude: null, userLongitude: null };

const placeOf = (body: any) => ({ latitude: Number(body?.latitude) || null, longitude: Number(body?.longitude) || null });

/** What a customer gets who sends the same order again. */
const receipt = ({ id, shopId, shopName, deliveryMode, deliveryFee, totalAmount, paymentStatus, transactionRef, orderStatus, otp }: Order) =>
  ({ success: true, order: { id, shopId, shopName, deliveryMode, deliveryFee, totalAmount, paymentStatus, transactionRef, orderStatus, otp } });

/**
 * POST /api/orders/quote { shopId, subtotal, latitude, longitude }
 * What the delivery to a place costs, to show it before the order. `error` says why the shop does not deliver there,
 * `closedNote` that it takes no orders at all now.
 */
router.post('/quote', async (req, res) => {
  try {
    const subtotal = Number(req.body?.subtotal);
    if (typeof req.body?.shopId !== 'string' || !(subtotal >= 0 && subtotal < 1e9)) return res.status(400).json({ error: 'Shop ID and subtotal are required' });
    const shop = await prisma.shop.findUnique({ where: { id: req.body.shopId } });
    if (!shop) return res.status(404).json({ error: 'Shop not found' });
    return res.json({ ...quote(shop, placeOf(req.body), subtotal), rule: FEE_RULE, closedNote: openState(shop).closedNote });
  } catch (error) {
    console.error('Error quoting a delivery:', error);
    return res.status(500).json({ error: 'Could not work out the delivery fee' });
  }
});

/**
 * POST /api/orders
 * Create new order from selected cart items, paid on delivery.
 * Names and prices come from the shop's products: what the caller sends for them is ignored.
 * With feeByDistance the caller also sends the deliveryFee it showed, and is refused when that is not the fee any more.
 */
// Every order rings a shop's phone.
router.post('/', requireFeature('store_orders'), authenticateToken, limitTo('order-new', 30, 60), async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.user!.id;
    const { shopId, transactionRef, userLocation } = req.body;
    const sent = req.body.items;
    const deliveryMode = req.body.deliveryMode === 'PICKUP' ? 'PICKUP' : 'DELIVERY';

    if (typeof shopId !== 'string' || !Array.isArray(sent) || sent.length === 0 || sent.length > 100) {
      return res.status(400).json({ error: 'Shop ID and order items are required' });
    }

    const wanted = new Map<string, number>();
    for (const item of sent) {
      const quantity = Number(item?.quantity);
      if (typeof item?.productId !== 'string' || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
        return res.status(400).json({ error: 'Every item needs a product and a whole quantity from 1 to 1000' });
      }
      wanted.set(item.productId, (wanted.get(item.productId) || 0) + quantity);
    }

    const shop = await prisma.shop.findUnique({ where: { id: shopId }, omit: { ownerId: false } });
    if (!shop) return res.status(404).json({ error: 'Shop not found' });
    if (shop.ownerId === userId) return res.status(409).json({ error: 'You cannot order from your own shop.' });
    const shopName = shop.name;

    // Sent again, for example after a lost answer. It must not fail because the first one took the last item or the shop has closed.
    const named = typeof transactionRef === 'string' && transactionRef ? transactionRef.slice(0, 100) : null;
    const sentBefore = named && (await prisma.order.findFirst({ where: { userId, transactionRef: named }, omit: { otp: false } }));
    if (sentBefore) return res.status(201).json(receipt(sentBefore as Order));

    const { isOpen, closedNote } = openState(shop);
    if (!isOpen) return res.status(409).json({ error: `${shopName}: ${closedNote}.` });

    // shortcut: the app can put products of several shops into one order, so the shop is not compared here.
    const products = await prisma.product.findMany({ where: { id: { in: [...wanted.keys()] }, isActive: true, reviewReason: null, shop: LISTED } });
    if (products.length !== wanted.size) {
      return res.status(409).json({ error: 'A product in your cart is not sold any more. Please remove it' });
    }
    // The database answers in any order. The order lists them like the cart.
    const places = [...wanted.keys()];
    products.sort((a, b) => places.indexOf(a.id) - places.indexOf(b.id));
    const short = products.find((p) => forSale(p).stock < wanted.get(p.id)!);
    if (short) {
      const left = forSale(short).stock;
      return res.status(409).json({ error: left ? `Only ${left} left of ${short.name}` : `${short.name} is out of stock` });
    }
    const items = products.map((p) => {
      const quantity = wanted.get(p.id)!;
      return { productId: p.id, productName: p.name, quantity, price: p.price, unit: p.unit, imageUrl: p.imageUrl, itemTotal: money(p.price * quantity) };
    });
    const subtotal = money(items.reduce((sum, i) => sum + i.itemTotal, 0));
    const place = placeOf(userLocation);
    const delivery = deliveryMode === 'PICKUP' ? null : quote(shop, place, subtotal);
    if (delivery?.error) return res.status(409).json({ error: delivery.error });
    const byDistance = req.body.feeByDistance === true;
    const deliveryFee = !delivery ? 0 : byDistance ? delivery.deliveryFee : flatFee(subtotal);
    if (byDistance && Number(req.body.deliveryFee) !== deliveryFee) {
      return res.status(409).json({ error: `The delivery fee is now ₹${deliveryFee}. Check the total and place the order again.` });
    }
    const totalAmount = money(subtotal + deliveryFee);
    const paymentMethod = 'PAY_ON_DELIVERY';
    const paymentStatus = 'PENDING';

    // Get current user details for contact & delivery address
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 1000)}`;
    const orderOtp = newCode();

    if ((user?.phone || '').replace(/\D/g, '').length < 10) {
      return res.status(400).json({ error: 'Add your phone number to your profile first, so that the shop can reach you.' });
    }
    const typed = String(userLocation?.address || user?.address || '').trim().slice(0, 300);
    if (deliveryMode === 'DELIVERY' && !typed) return res.status(400).json({ error: 'Enter the address for the delivery.' });
    const deliveryAddress = deliveryMode === 'PICKUP' ? 'Self-pickup: the customer collects it at the shop' : typed;

    const reference = named ?? `ORD-${Date.now()}`;
    // The same order sent twice is made once. The phone app sends no reference, so there it is the same order within a minute.
    const twin = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`order:${userId}`}))`;
      const same = named
        ? await tx.order.findFirst({ where: { userId, transactionRef: named }, omit: { otp: false } })
        : (await tx.order.findMany({ where: { userId, shopId, deliveryMode, totalAmount, userAddress: deliveryAddress, orderStatus: 'PLACED', createdAt: { gte: new Date(Date.now() - 60_000) } }, omit: { otp: false } }))
            .find((o) => sameItems(o.items, items));
      if (same) return same;
      await tx.order.create({
      data: {
        id: orderId,
        userId,
        userName: user?.fullName || user?.firstName || 'Customer',
        userPhone: user!.phone!,
        userAddress: deliveryAddress,
        userLatitude: place.latitude,
        userLongitude: place.longitude,
        shopId,
        shopName,
        items,
        subtotal,
        deliveryFee,
        totalAmount,
        paymentMethod,
        paymentStatus,
        transactionRef: reference,
        orderStatus: 'PLACED',
        otp: orderOtp,
        deliveryMode,
        statusAt: new Date(),
      },
      });
      return null;
    });
    if (twin) return res.status(201).json(receipt(twin as Order));

    // Remove ordered items from the user's Cart
    try {
      const cart = await prisma.cart.findUnique({ where: { userId } });
      if (cart) {
        const productIds = items.map((i: any) => i.productId).filter(Boolean);
        if (productIds.length > 0) {
          await prisma.cartItem.deleteMany({
            where: {
              cartId: cart.id,
              productId: { in: productIds },
            },
          });
        }
      }
    } catch (cartErr) {
      console.warn('Could not remove ordered items from cart:', cartErr);
    }

    await orderNotice(
      userId, orderId, '🛍️ Order placed',
      `Your order #${orderId} went to ${shopName} (₹${totalAmount}, ${deliveryMode === 'PICKUP' ? 'pay at the shop' : 'pay on delivery'}). We tell you when the shop confirms it.`
    );
    const shortage = (await stockWarnings(shopId)).get(orderId);
    await orderNotice(
      shop.ownerId, orderId, NEW_ORDER,
      `Order #${orderId} for ₹${totalAmount} at ${shopName}${deliveryMode === 'PICKUP' ? '. The customer collects it' : ''}. Accept it within ${ACCEPT_MINUTES} minutes and start packing.${shortage ? ` ⚠️ ${shortage.join(' ')}` : ''}`, '/received-orders'
    );

    return res.status(201).json({
      success: true,
      order: {
        id: orderId,
        shopId,
        shopName,
        deliveryMode,
        deliveryFee,
        totalAmount,
        paymentStatus,
        transactionRef: reference,
        orderStatus: 'PLACED',
        otp: orderOtp,
      },
    });
  } catch (error: any) {
    console.error('Error creating order:', error);
    return res.status(500).json({ error: error.message || 'Failed to place order' });
  }
});

/**
 * With ?limit=20: all open orders, then the 20 newest closed ones, and whether there are `more` of those.
 * Without it everything: the phone app from before the limit asks like that, and so do reports.
 */
async function listed<T extends { orderStatus: string }>(
  req: express.Request, where: Prisma.OrderWhereInput, read: (args: { where: Prisma.OrderWhereInput; orderBy: Prisma.OrderOrderByWithRelationInput; take?: number }) => Promise<T[]>,
): Promise<{ orders: T[]; more: boolean }> {
  const orderBy = { createdAt: 'desc' as const };
  const limit = Math.min(1000, Math.floor(Number(req.query.limit)));
  if (!(limit > 0)) return { orders: await read({ where, orderBy }), more: false };
  const [open, closed] = await Promise.all([
    read({ where: { AND: [where, { orderStatus: { in: OPEN_ORDERS } }] }, orderBy }),
    read({ where: { AND: [where, { orderStatus: { notIn: OPEN_ORDERS } }] }, orderBy, take: limit + 1 }),
  ]);
  return { orders: [...open, ...closed.slice(0, limit)], more: closed.length > limit && limit < 1000 };
}

const withWarnings = async <T extends { id: string; orderStatus: string }>(shopId: string, orders: T[]) => {
  const warnings = orders.some((o) => o.orderStatus === 'PLACED') ? await stockWarnings(shopId) : null;
  return orders.map((o) => ({ ...o, stockWarnings: warnings?.get(o.id) ?? [] }));
};

/** Each side sees its own codes and ratings only. */
const FOR_CUSTOMER = { otp: false } as const;
const FOR_SHOP = { pickupOtp: false, driverRating: true, driverFeedback: true } as const;
const FOR_DRIVER = { shopRating: true, shopFeedback: true } as const;

/**
 * GET /api/orders/my-orders?limit=&ref=
 * `ref` finds the order that was sent with this transactionRef.
 * Fetch current user's past and active orders
 */
router.get('/my-orders', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    // Automatically hide completed/received (DELIVERED) orders after 30 days
    const ref = typeof req.query.ref === 'string' ? { transactionRef: req.query.ref } : {};
    const mine = { ...ref, userId: req.user!.id, NOT: { orderStatus: 'DELIVERED', updatedAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } } };
    const { orders, more } = await listed(req, mine, (args) => prisma.order.findMany({ ...args, omit: FOR_CUSTOMER }));

    return res.json({ orders: await withShops(orders, false), more });
  } catch (error: any) {
    console.error('Error fetching user orders:', error);
    return res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

/**
 * GET /api/orders/shop/:shopId?limit=
 * The shopkeeper gets all orders of the shop with the pickup codes for the drivers, without the delivery codes: the customer reads those out.
 * A customer gets only their own orders with this shop.
 */
router.get('/shop/:shopId', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const shopId = req.params.shopId === 'my-shop' ? (await myShop(req.user!))?.id : String(req.params.shopId);
    const shop = shopId ? await prisma.shop.findUnique({ where: { id: shopId }, select: { id: true, ownerId: true } }) : null;
    if (!shop) return res.json({ orders: [] });

    if (mayChange(req.user!, shop)) {
      const { orders, more } = await listed(req, { shopId: shop.id }, (args) => prisma.order.findMany({ ...args, omit: FOR_SHOP }));
      return res.json({ orders: await withWarnings(shop.id, orders), more });
    }
    return res.json(await listed(req, { shopId: shop.id, userId: req.user!.id }, (args) => prisma.order.findMany({ ...args, omit: FOR_CUSTOMER })));
  } catch (error: any) {
    console.error('Error fetching shop orders:', error);
    return res.status(500).json({ error: 'Failed to fetch shop orders' });
  }
});

/** Runs a step of an order: finds it, and answers for the errors all steps share. */
const step = (name: string, run: (id: string, req: AuthenticatedRequest, res: express.Response) => Promise<unknown>) =>
  async (req: AuthenticatedRequest, res: express.Response) => {
    try {
      await run(String(req.params.id), req, res);
    } catch (error: any) {
      if (error instanceof ShortStock) return void res.status(409).json({ error: error.message });
      console.error(`Order step "${name}" failed:`, error);
      res.status(500).json({ error: 'This did not work. Please try again.' });
    }
  };

/** The same for the steps only the shop may take. */
const shopStep = (name: string, run: (order: Order, req: AuthenticatedRequest, res: express.Response) => Promise<unknown>) =>
  step(name, async (id, req, res) => {
    const found = await orderForShop(id, req);
    if (!found) return res.status(404).json({ error: 'Order not found' });
    if (!found.allowed) return res.status(403).json({ error: 'Only the shop can do this.' });
    return run(found.order as Order, req, res);
  });

/** PATCH /api/orders/:id/accept - The shop accepts the order and starts packing */
router.patch('/:id/accept', authenticateToken, shopStep('accept', async (order, _req, res) => {
  if (!(await moveOrder(order.id, ['PLACED'], { orderStatus: 'CONFIRMED' }))) return res.status(409).json({ error: MOVED_ON });
  await orderNotice(order.userId, order.id, '✅ Order confirmed', `${order.shopName || 'The shop'} accepted your order #${order.id} and is packing it.`);
  return res.json({ success: true, orderStatus: 'CONFIRMED' });
}));

/**
 * PATCH /api/orders/:id/items { items: [{ productId, quantity }] }
 * The shop does not have everything: it names what it has instead, and 0 leaves the item out. It also accepts a new order.
 * The customer hears the new total and can cancel, as with any order that no delivery partner comes for yet.
 */
router.patch('/:id/items', authenticateToken, shopStep('items', async (order, req, res) => {
  const sent = Array.isArray(req.body?.items) ? req.body.items : [];
  const ordered = new Map((order.items as { productId: string; quantity: number }[]).map((i) => [i.productId, i.quantity]));
  const have = new Map<string, number>();
  for (const item of sent) {
    const quantity = Number(item?.quantity);
    if (!ordered.has(item?.productId) || !Number.isInteger(quantity) || quantity < 0 || quantity > ordered.get(item.productId)!) {
      return res.status(400).json({ error: 'Name items of this order, each with a number from 0 to what was ordered.' });
    }
    have.set(item.productId, quantity);
  }
  if ([...ordered].every(([id, quantity]) => (have.get(id) ?? quantity) === quantity)) return res.status(400).json({ error: 'Lower the number of at least one item.' });
  if ([...ordered].every(([id, quantity]) => (have.get(id) ?? quantity) === 0)) return res.status(400).json({ error: 'Nothing would be left of this order. Reject it instead.' });

  const changed = await reduceOrder(order.id, have);
  if (!changed) return res.status(409).json({ error: MOVED_ON });
  const what = changed.without.map((m) => `${m.quantity} × ${m.productName}`).join(', ');
  await orderNotice(
    order.userId, order.id, '✂️ Your order is smaller now',
    `${order.shopName || 'The shop'} does not have ${what} of order #${order.id} and packs the rest. The new total is ₹${changed.order.totalAmount}. You can cancel the order if you do not want it like this.`
  );
  return res.json({ success: true, orderStatus: 'CONFIRMED', totalAmount: changed.order.totalAmount });
}));

/** PATCH /api/orders/:id/ready - The order is packed: the customer collects it, or a delivery partner is assigned */
router.patch('/:id/ready', authenticateToken, shopStep('ready', async (order, _req, res) => {
  const delivery = order.deliveryMode !== 'PICKUP';
  if (!(await moveOrder(order.id, ['CONFIRMED'], { orderStatus: 'READY', pickupOtp: delivery ? await newPickupCode(order) : null }))) {
    return res.status(409).json({ error: MOVED_ON });
  }
  if (delivery) {
    await assignDriversSoon();
  } else {
    const shop = await prisma.shop.findUnique({ where: { id: order.shopId } });
    await orderNotice(
      order.userId, order.id, '🛍️ Ready for pickup',
      `Your order #${order.id} is packed. Collect it at ${order.shopName || 'the shop'}, ${shop?.address || shop?.location || ''}, and tell the shop the code of your order.`
    );
  }
  return res.json({ success: true, orderStatus: 'READY' });
}));

/**
 * PATCH /api/orders/:id/release
 * The driver gives a delivery back, or the shop asks for another driver, before the pickup.
 */
router.patch('/:id/release', authenticateToken, step('release', async (id, req, res) => {
  const [found, driver] = await Promise.all([orderForShop(id, req), driverOf(req)]);
  const order = found?.order;
  const byDriver = !!driver && order?.driverId === driver.id;
  if (!order || (!byDriver && !found.allowed)) return res.status(404).json({ error: 'Order not found' });
  if (!order.driverId) return res.status(409).json({ error: MOVED_ON });
  if (!(await releaseDriver(id, order.driverId))) return res.status(409).json({ error: MOVED_ON });
  if (!byDriver) {
    const old = await prisma.transportProvider.findUnique({ where: { id: order.driverId } });
    await orderNotice(old?.userId, id, 'Delivery taken back', `The shop gave order #${id} to someone else. You do not have to pick it up.`, '/transport-dashboard');
  }
  await assignDriversSoon();
  return res.json({ success: true });
}));

/** GET /api/orders/deliveries?limit= - The orders the calling driver delivers or delivered */
router.get('/deliveries', authenticateToken, step('deliveries', async (_id, req, res) => {
  const driver = await driverOf(req);
  if (!driver) return res.json({ orders: [], more: false });
  const { orders, more } = await listed(req, { driverId: driver.id }, (args) => prisma.order.findMany({ take: 200, ...args, omit: FOR_DRIVER }));
  return res.json({ orders: (await withShops(orders, true)).map(forDriver), more });
}));

/** GET /api/orders/:id?as=customer|shop|driver - One order, as the lists above show it to that side */
router.get('/:id', authenticateToken, step('read', async (id, req, res) => {
  const gone = () => res.status(404).json({ error: 'Order not found' });
  if (req.query.as === 'shop') {
    const order = await prisma.order.findUnique({ where: { id }, omit: FOR_SHOP });
    const shop = order && (await prisma.shop.findUnique({ where: { id: order.shopId }, select: { ownerId: true } }));
    if (!order || !mayChange(req.user!, { ownerId: shop?.ownerId ?? null })) return gone();
    return res.json({ order: (await withWarnings(order.shopId, [order]))[0] });
  }
  if (req.query.as === 'driver') {
    const driver = await driverOf(req);
    const order = driver && (await prisma.order.findFirst({ where: { id, driverId: driver.id }, omit: FOR_DRIVER }));
    return order ? res.json({ order: forDriver((await withShops([order], true))[0]) }) : gone();
  }
  const order = await prisma.order.findFirst({ where: { id, userId: req.user!.id }, omit: FOR_CUSTOMER });
  return order ? res.json({ order: (await withShops([order], false))[0] }) : gone();
}));

/** POST /api/orders/:id/verify-pickup - The driver enters the code the shop shows, takes over the order and gets the address */
router.post('/:id/verify-pickup', authenticateToken, step('verify-pickup', async (id, req, res) => {
  const driver = await driverOf(req);
  const order = driver ? await prisma.order.findFirst({ where: { id, driverId: driver.id }, omit: { pickupOtp: false } }) : null;
  if (!driver || !order) return res.status(404).json({ error: 'Order not found' });
  if (order.orderStatus !== 'READY') return res.status(409).json({ error: MOVED_ON });
  if (!(await allowAttempt(`pickup:${id}`, 8, 60))) return res.status(429).json({ error: TOO_MANY });
  if (!order.pickupOtp || order.pickupOtp !== String(req.body?.otp ?? '').trim()) {
    return res.status(400).json({ error: 'Wrong OTP. Ask the shop for the 4-digit pickup OTP of this order.' });
  }
  if (!(await moveOrder(id, ['READY'], { orderStatus: 'DISPATCHED' }, driver.id))) return res.status(409).json({ error: MOVED_ON });
  await clearAttempts(`pickup:${id}`);
  await orderNotice(
    order.userId, id, '🛵 Order picked up',
    `${driver.name} (${driver.phone}) picked up your order #${id} from ${order.shopName || 'the shop'} and is on the way. Give them your delivery code when you have your items.`
  );
  const [now] = await withShops([await prisma.order.findUniqueOrThrow({ where: { id } })], true);
  return res.json({ success: true, order: forDriver(now) });
}));

/**
 * PATCH /api/orders/:id/dispatch
 * The shop delivers the order itself
 */
router.patch('/:id/dispatch', authenticateToken, shopStep('dispatch', async (order, _req, res) => {
  if (order.deliveryMode === 'PICKUP') return res.status(409).json({ error: 'The customer collects this order at the shop.' });
  // Checked in the same step as the change, so a delivered order can never go back.
  if (!(await moveOrder(order.id, ['PLACED', 'CONFIRMED', 'READY'], { orderStatus: 'DISPATCHED' }, null))) {
    return res.status(409).json({ error: order.driverId ? 'A delivery partner has this order.' : 'This order was already sent out.' });
  }
  await orderNotice(order.userId, order.id, '🚚 Order on its way', `Your order #${order.id} from ${order.shopName || 'the shop'} has been picked up for delivery.`);
  return res.json({ success: true, orderStatus: 'DISPATCHED' });
}));

const reasonOf = (req: AuthenticatedRequest) => String(req.body?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

/** PATCH /api/orders/:id/cancel - The customer cancels, as long as no delivery partner comes for the order */
router.patch('/:id/cancel', authenticateToken, step('cancel', async (id, req, res) => {
  const order = await prisma.order.findFirst({ where: { id, userId: req.user!.id } });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  const reason = reasonOf(req);
  if (!(await cancelOrder(order, ['PLACED', 'CONFIRMED', 'READY'], `the customer cancelled it${reason ? ` (${reason})` : ''}`, 'customer', null))) {
    return res.status(409).json({ error: 'This order is already on its way or closed. It cannot be cancelled any more.' });
  }
  return res.json({ success: true, orderStatus: 'CANCELLED' });
}));

/** PATCH /api/orders/:id/reject - The shop turns an order down, or cancels it before it leaves the shop */
router.patch('/:id/reject', authenticateToken, shopStep('reject', async (order, req, res) => {
  const reason = reasonOf(req) || 'the shop cannot fulfil it';
  if (!(await cancelOrder(order, ['PLACED', 'CONFIRMED', 'READY'], reason, 'shop'))) return res.status(409).json({ error: MOVED_ON });
  return res.json({ success: true, orderStatus: 'CANCELLED' });
}));

/** PATCH /api/orders/:id/return - The driver could not deliver and brings the order back. The driver is free for other work. */
router.patch('/:id/return', authenticateToken, step('return', async (id, req, res) => {
  const driver = await driverOf(req);
  const returnReason = reasonOf(req);
  if (!returnReason) return res.status(400).json({ error: 'Say why the order could not be delivered.' });
  const order = driver ? await prisma.order.findFirst({ where: { id, driverId: driver.id } }) : null;
  if (!driver || !order) return res.status(404).json({ error: 'Order not found' });
  const { count } = await prisma.order.updateMany({ where: { id, driverId: driver.id, orderStatus: 'DISPATCHED', returnReason: null }, data: { returnReason } });
  if (!count) return res.status(409).json({ error: MOVED_ON });
  await orderNotice(order.userId, id, '↩️ Delivery did not work', `Order #${id} could not be delivered: ${returnReason}. It goes back to ${order.shopName || 'the shop'}. You pay nothing.`);
  await orderNotice(await ownerOf(order.shopId), id, '↩️ Order comes back', `${driver.name} (${driver.phone}) could not deliver order #${id}: ${returnReason}. Confirm when you have it back.`, '/received-orders');
  void assignDriversSoon();
  return res.json({ success: true });
}));

/** PATCH /api/orders/:id/returned - The shop has the parcel back: the order ends and its items are in the stock again */
router.patch('/:id/returned', authenticateToken, shopStep('returned', async (order, req, res) => {
  if (order.driverId && !order.returnReason) return res.status(409).json({ error: 'The delivery partner still has this order.' });
  const reason = order.returnReason || reasonOf(req) || 'it could not be delivered';
  if (!(await moveOrder(order.id, ['DISPATCHED'], { orderStatus: 'CANCELLED', cancelReason: reason }))) return res.status(409).json({ error: MOVED_ON });
  if (!order.driverId) await orderNotice(order.userId, order.id, '❌ Order cancelled', `Order #${order.id} is cancelled: ${reason}. You pay nothing.`);
  return res.json({ success: true, orderStatus: 'CANCELLED' });
}));

/**
 * PATCH /api/orders/:id/receive
 * Customer marks order as received (delivered)
 */
router.patch('/:id/receive', authenticateToken, step('receive', async (id, req, res) => {
  const mine = await prisma.order.findFirst({ where: { id, userId: req.user!.id, returnReason: null } });
  // Whoever says that the order is here also paid for it.
  if (!mine || !(await moveOrder(id, ['DISPATCHED'], { orderStatus: 'DELIVERED', paymentStatus: 'PAID' }))) return res.status(404).json({ error: 'You have no such order on its way.' });
  void assignDriversSoon(); // its driver is free again
  return res.json({ success: true, orderStatus: 'DELIVERED' });
}));

/**
 * POST /api/orders/:id/verify-otp
 * Whoever hands the order over (the delivery partner, or the shop when it has none) enters the customer's 4-digit code
 */
router.post('/:id/verify-otp', authenticateToken, step('verify-otp', async (id, req, res) => {
  const otp = String(req.body?.otp || '').trim();
  if (otp.length !== 4) {
    return res.status(400).json({ error: 'Please enter the 4-digit OTP provided by the customer' });
  }

  const [found, driver] = await Promise.all([orderForShop(id, req), driverOf(req)]);
  if (!found) return res.status(404).json({ error: 'Order not found' });
  const { order } = found;
  const byDriver = !!driver && order.driverId === driver.id;
  if (!byDriver && !found.allowed) return res.status(403).json({ error: 'Only the shop or its delivery partner can deliver this order.' });
  if (!byDriver && order.driverId) return res.status(409).json({ error: 'The delivery partner enters the code of this order.' });
  if (order.orderStatus === 'DELIVERED') {
    return res.status(400).json({ error: 'Order is already marked as DELIVERED' });
  }
  if (byDriver && order.orderStatus !== 'DISPATCHED') return res.status(409).json({ error: 'Pick up the order with the OTP of the shop first.' });
  // Without a limit all 9,000 codes can be tried in a minute.
  if (!(await allowAttempt(`order:${id}`, 8, 60))) return res.status(429).json({ error: TOO_MANY });
  if (!order.otp || order.otp.trim() !== otp) {
    return res.status(400).json({ error: 'Invalid OTP. Please ask the customer for the correct 4-digit OTP.' });
  }

  const from = byDriver ? ['DISPATCHED'] : ['PLACED', 'CONFIRMED', 'READY', 'DISPATCHED'];
  if (!(await moveOrder(id, from, { orderStatus: 'DELIVERED', paymentStatus: 'PAID', returnReason: null }, order.driverId))) return res.status(409).json({ error: MOVED_ON });
  await clearAttempts(`order:${id}`);

  const pickup = order.deliveryMode === 'PICKUP';
  await orderNotice(
    order.userId, id, pickup ? '✅ Order picked up' : '✅ Order delivered',
    `Your order #${id} from ${order.shopName || 'the shop'} has been ${pickup ? 'handed to you' : 'delivered'}. Thank you!`
  );
  if (byDriver) {
    const shop = await prisma.shop.findUnique({ where: { id: order.shopId }, select: { ownerId: true } });
    await orderNotice(shop?.ownerId, id, '✅ Order delivered', `${driver.name} delivered order #${id} and collected ₹${order.totalAmount}.`, '/received-orders');
    void assignDriversSoon();
  }

  return res.json({ success: true, message: 'OTP verified! Order marked as DELIVERED.' });
}));

/**
 * POST /api/orders/:id/rate
 * The customer rates the shop or the delivery partner of a delivered order, each of them once
 */
router.post('/:id/rate', authenticateToken, step('rate', async (id, req, res) => {
  const review = reviewOf(req.body);
  const target = req.body?.target;
  if (!review?.rating || (target !== 'SHOP' && target !== 'DRIVER')) return res.status(400).json({ error: 'The rating must be 1 to 5 stars' });
  const order = await prisma.order.findFirst({ where: { id, userId: req.user!.id } });
  if (!order) return res.status(404).json({ error: 'Order not found' });
  if (order.orderStatus !== 'DELIVERED') return res.status(409).json({ error: 'You can rate an order when you have it.' });
  if (target === 'DRIVER' && !order.driverId) return res.status(409).json({ error: 'This order had no delivery partner.' });

  const { rating, feedback = null } = review;
  const { count } = target === 'SHOP'
    ? await prisma.order.updateMany({ where: { id, shopRating: null }, data: { shopRating: rating, shopFeedback: feedback } })
    : await prisma.order.updateMany({ where: { id, driverRating: null }, data: { driverRating: rating, driverFeedback: feedback } });
  if (!count) return res.status(409).json({ error: 'You already gave this rating.' });

  const message = `${rating} of 5 stars for order #${id}${feedback ? `: ${feedback}` : ''}`;
  if (target === 'SHOP') {
    await refreshShopRating(order.shopId);
    const shop = await prisma.shop.findUnique({ where: { id: order.shopId }, select: { ownerId: true } });
    await orderNotice(shop?.ownerId, id, '⭐ New rating', message, '/received-orders');
  } else {
    await refreshDriverRating(order.driverId!);
    const driver = await prisma.transportProvider.findUnique({ where: { id: order.driverId! } });
    await orderNotice(driver?.userId, id, '⭐ New rating', message, '/transport-dashboard');
  }
  return res.json({ success: true });
}));

export default router;
