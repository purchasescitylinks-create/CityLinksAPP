import express from 'express';
import crypto from 'crypto';
import { authenticateToken, AuthenticatedRequest } from '../middleware/auth';
import { allowAttempt, clearAttempts, TOO_MANY } from '../middleware/limit';
import { mayChange, myShop } from '../services/ownership';
import { prisma } from '../lib/prisma';
import { createAndSendNotification } from '../services/notificationService';

const router = express.Router();

const money = (value: number) => Math.round(value * 100) / 100;

/** The order with the owner of its shop, for the steps only the shopkeeper may take. */
async function orderForShop(id: string, req: AuthenticatedRequest) {
  const order = await prisma.order.findUnique({ where: { id }, omit: { otp: false } });
  if (!order) return null;
  const shop = await prisma.shop.findUnique({ where: { id: order.shopId }, select: { ownerId: true } });
  return { order, allowed: mayChange(req.user!, { ownerId: shop?.ownerId ?? null }) };
}

/**
 * POST /api/orders
 * Create new order from selected cart items, paid on delivery.
 * Names and prices come from the shop's products: what the caller sends for them is ignored.
 */
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.user!.id;
    const { shopId, transactionRef, userLocation } = req.body;
    const sent = req.body.items;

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
    const shopName = shop.name;

    // shortcut: the app can put products of several shops into one order, so the shop is not compared here.
    const products = await prisma.product.findMany({ where: { id: { in: [...wanted.keys()] }, isActive: true } });
    if (products.length !== wanted.size) {
      return res.status(409).json({ error: 'A product in your cart is not sold any more. Please remove it' });
    }
    const items = products.map((p) => {
      const quantity = wanted.get(p.id)!;
      return { productId: p.id, productName: p.name, quantity, price: p.price, unit: p.unit, imageUrl: p.imageUrl, itemTotal: money(p.price * quantity) };
    });
    const subtotal = money(items.reduce((sum, i) => sum + i.itemTotal, 0));
    const deliveryFee = subtotal > 200 || subtotal === 0 ? 0 : 25; // the rule the app shows in the cart
    const totalAmount = money(subtotal + deliveryFee);
    const paymentMethod = 'PAY_ON_DELIVERY';
    const paymentStatus = 'PENDING';

    // Get current user details for contact & delivery address
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    const orderId = `ORD-${Date.now().toString(36).toUpperCase()}-${crypto.randomInt(100, 1000)}`;
    const orderOtp = crypto.randomInt(1000, 10000).toString();

    const deliveryAddress =
      userLocation?.address ||
      user?.address ||
      'Customer Location, Haveri, Karnataka';

    const lat = userLocation?.latitude || null;
    const lng = userLocation?.longitude || null;

    const reference = typeof transactionRef === 'string' && transactionRef ? transactionRef.slice(0, 100) : `ORD-${Date.now()}`;
    await prisma.order.create({
      data: {
        id: orderId,
        userId,
        userName: user?.fullName || user?.firstName || 'Customer',
        userPhone: user?.phone || '',
        userAddress: String(deliveryAddress),
        userLatitude: lat === null ? null : Number(lat),
        userLongitude: lng === null ? null : Number(lng),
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
      },
    });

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

    // Create notification & push for customer
    try {
      await createAndSendNotification({
        userId,
        title: '🛍️ Order Confirmed!',
        message: `Your order #${orderId} with ${shopName} has been placed (₹${totalAmount}, pay on delivery).`,
        type: 'order',
        route: '/orders',
        data: { orderId },
      });

      if (shop.ownerId) {
        await createAndSendNotification({
          userId: shop.ownerId,
          title: '🔔 New Customer Order Received!',
          message: `New order #${orderId} placed for ₹${totalAmount} at ${shopName}. Tap to view order.`,
          type: 'order',
          route: '/received-orders',
          data: { orderId },
        });
      }
    } catch (notifErr) {}

    return res.status(201).json({
      success: true,
      order: {
        id: orderId,
        shopId,
        shopName,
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
 * GET /api/orders/my-orders
 * Fetch current user's past and active orders
 */
router.get('/my-orders', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.user!.id;
    // Automatically hide completed/received (DELIVERED) orders after 30 days
    const rows: any = await prisma.$queryRawUnsafe(
      `SELECT * FROM "Order" 
       WHERE "userId" = $1 
         AND NOT ("orderStatus" = 'DELIVERED' AND "updatedAt" < NOW() - INTERVAL '30 days')
       ORDER BY "createdAt" DESC;`,
      userId
    );

    return res.json({ orders: rows || [] });
  } catch (error: any) {
    console.error('Error fetching user orders:', error);
    return res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

/**
 * GET /api/orders/shop/:shopId
 * The shopkeeper gets all orders of the shop, without the delivery codes: the customer reads those out.
 * A customer gets only their own orders with this shop.
 */
router.get('/shop/:shopId', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const shopId = req.params.shopId === 'my-shop' ? (await myShop(req.user!))?.id : String(req.params.shopId);
    const shop = shopId ? await prisma.shop.findUnique({ where: { id: shopId }, select: { id: true, ownerId: true } }) : null;
    if (!shop) return res.json({ orders: [] });

    const orders = mayChange(req.user!, shop)
      ? await prisma.order.findMany({ where: { shopId: shop.id }, orderBy: { createdAt: 'desc' } })
      : await prisma.order.findMany({ where: { shopId: shop.id, userId: req.user!.id }, orderBy: { createdAt: 'desc' }, omit: { otp: false } });

    return res.json({ orders });
  } catch (error: any) {
    console.error('Error fetching shop orders:', error);
    return res.status(500).json({ error: 'Failed to fetch shop orders' });
  }
});

/**
 * PATCH /api/orders/:id/dispatch
 * Shopkeeper marks an order as dispatched
 */
router.patch('/:id/dispatch', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const found = await orderForShop(String(req.params.id), req);
    if (!found) return res.status(404).json({ error: 'Order not found' });
    if (!found.allowed) return res.status(403).json({ error: 'Only the shop can send out this order.' });
    const { order } = found;
    // Checked in the same step as the change, so a delivered order can never go back.
    const { count } = await prisma.order.updateMany({ where: { id: order.id, orderStatus: 'PLACED' }, data: { orderStatus: 'DISPATCHED' } });
    if (count === 0) return res.status(409).json({ error: 'This order was already sent out.' });

    if (order.userId) {
      try {
        await createAndSendNotification({
          userId: order.userId,
          title: '🚚 Order Dispatched!',
          message: `Your order #${order.id} from ${order.shopName || 'the shop'} has been dispatched for delivery.`,
          type: 'order',
          route: '/orders',
          data: { orderId: order.id },
        });
      } catch (e) {}
    }

    return res.json({ success: true, orderStatus: 'DISPATCHED' });
  } catch (error: any) {
    console.error('Error dispatching order:', error);
    return res.status(500).json({ error: 'Failed to dispatch order' });
  }
});

/**
 * PATCH /api/orders/:id/receive
 * Customer marks order as received (delivered)
 */
router.patch('/:id/receive', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const { count } = await prisma.order.updateMany({
      where: { id: String(req.params.id), userId: req.user!.id, orderStatus: 'DISPATCHED' },
      data: { orderStatus: 'DELIVERED' },
    });
    if (count === 0) return res.status(404).json({ error: 'You have no such order on its way.' });

    return res.json({ success: true, orderStatus: 'DELIVERED' });
  } catch (error: any) {
    console.error('Error marking order received:', error);
    return res.status(500).json({ error: 'Failed to mark order as received' });
  }
});

/**
 * POST /api/orders/:id/verify-otp
 * Shopkeeper verifies customer's 4-digit delivery OTP to complete the order
 */
router.post('/:id/verify-otp', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const id = String(req.params.id);
    const otp = String(req.body.otp || '').trim();

    if (otp.length !== 4) {
      return res.status(400).json({ error: 'Please enter the 4-digit OTP provided by the customer' });
    }

    const found = await orderForShop(id, req);
    if (!found) return res.status(404).json({ error: 'Order not found' });
    if (!found.allowed) return res.status(403).json({ error: 'Only the shop can deliver this order.' });
    const { order } = found;
    if (order.orderStatus === 'DELIVERED') {
      return res.status(400).json({ error: 'Order is already marked as DELIVERED' });
    }
    // Without a limit all 9,000 codes can be tried in a minute.
    if (!allowAttempt(`order:${id}`, 8, 60)) return res.status(429).json({ error: TOO_MANY });
    if (!order.otp || order.otp.trim() !== otp) {
      return res.status(400).json({ error: 'Invalid OTP. Please ask the customer for the correct 4-digit OTP.' });
    }
    clearAttempts(`order:${id}`);

    await prisma.order.update({ where: { id }, data: { orderStatus: 'DELIVERED', paymentStatus: 'PAID' } });

    try {
      await createAndSendNotification({
        userId: order.userId,
        title: '✅ Order Delivered!',
        message: `Your order #${id} from ${order.shopName || 'the shop'} has been delivered and verified via OTP.`,
        type: 'order',
        route: '/orders',
        data: { orderId: id },
      });
    } catch (e) {}

    return res.json({ success: true, message: 'OTP verified! Order marked as DELIVERED.' });
  } catch (err: any) {
    console.error('Order OTP verify error:', err);
    return res.status(500).json({ error: err.message || 'Failed to verify order OTP' });
  }
});

export default router;
