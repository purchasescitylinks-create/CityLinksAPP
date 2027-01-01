import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateCache } from '../middleware/cache';
import { deleteMultipleCloudflareImages } from '../utils/cloudflareImages';
import { createAndSendNotification } from './notificationService';
import { nameIsTaken } from './ownership';
import { daysLeft, isExpired, LISTED, needsFoodLicence, pendingOf, PRIVATE, refusal, SUSPENDED } from './shopRules';

/** What staff decide about shops that are already approved: changes, doubtful products and suspensions. */

export const tellStaff = (title: string, message: string) =>
  createAndSendNotification({ userId: null, department: 'SUPER_ADMIN', title, message, type: 'admin_only', route: '/admin-approvals' });
const tellOwner = (userId: string | null, title: string, message: string) =>
  userId ? createAndSendNotification({ userId, title, message, type: 'alert', route: '/dashboard' }) : null;

/** An answer for the person, with its HTTP status */
export class Refused extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Puts a category into the filters. Only for shops that staff approved. */
export async function addCategory(name: string) {
  const known = await prisma.categoryTile.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, type: 'shop_category' } });
  if (!known) await prisma.categoryTile.create({ data: { name, type: 'shop_category', color: '#ea580c', iconName: 'Store' } });
}

const find = async (id: string) => {
  const shop = await prisma.shop.findUnique({ where: { id }, omit: PRIVATE });
  if (!shop) throw new Refused(404, 'Shop not found');
  return shop;
};

export async function reviewList() {
  const [shops, products] = await Promise.all([
    prisma.shop.findMany({ omit: PRIVATE, orderBy: { createdAt: 'desc' } }),
    prisma.product.findMany({ where: { reviewReason: { not: null } }, include: { shop: { select: { id: true, name: true } } }, orderBy: { updatedAt: 'asc' } }),
  ]);
  return {
    changes: shops.filter((s) => s.pendingChange),
    products,
    suspended: shops.filter((s) => s.status === SUSPENDED),
    withoutLicence: shops.filter((s) => s.status !== SUSPENDED && needsFoodLicence(s.category, s.name) && (!s.foodLicence || isExpired(s.foodLicenceExpiry))),
  };
}

/** `sentAt` is the change staff saw. A newer one needs a new look. */
export async function decideChange(id: string, approve: boolean, sentAt: unknown, reason: string) {
  const shop = await find(id);
  const change = pendingOf(shop);
  if (!change || change.sentAt !== sentAt) throw new Refused(409, 'This change was replaced or is already decided. Refresh to see what is open.');
  const { sentAt: _, ...wanted } = change;
  const owner = shop.ownerId;
  const mine = { id, pendingChange: { path: ['sentAt'], equals: change.sentAt } };

  if (!approve) {
    await prisma.shop.updateMany({ where: mine, data: { pendingChange: Prisma.DbNull } });
    await deleteMultipleCloudflareImages([wanted.foodLicencePhoto]);
    await tellOwner(owner, 'Change not approved', `The change of ${shop.name} was not approved. Reason: ${reason}`);
    return;
  }
  const refused = refusal(wanted.name, wanted.category);
  if (refused) throw new Refused(409, refused);
  if (wanted.name && (await nameIsTaken(wanted.name, owner || ''))) throw new Refused(409, 'Another business already uses this name.');
  if (isExpired(wanted.foodLicenceExpiry)) throw new Refused(409, 'This licence has expired. Ask for the new one.');

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.shop.updateMany({ where: mine, data: { ...wanted, pendingChange: Prisma.DbNull, ...(wanted.foodLicence ? { licenceReminded: null } : {}) } });
    if (!count) throw new Refused(409, 'This change was replaced or is already decided. Refresh to see what is open.');
    if (wanted.name && owner) {
      // The application and the offers find the shop by its name.
      const same = { equals: shop.name, mode: 'insensitive' as const };
      await tx.joinRequest.updateMany({ where: { userId: owner, role: 'MERCHANT', status: 'APPROVED', shopName: same }, data: { shopName: wanted.name } });
      await tx.deal.updateMany({ where: { ownerId: owner, merchantName: same }, data: { merchantName: wanted.name } });
    }
  });
  if (wanted.category) await addCategory(wanted.category);
  if (wanted.foodLicencePhoto) await deleteMultipleCloudflareImages([shop.foodLicencePhoto]);
  invalidateCache();
  await tellOwner(owner, '✅ Change approved', `The change of ${wanted.name || shop.name} is approved and customers see it now.`);
}

export async function decideProduct(shopId: string, productId: string, approve: boolean, reason: string) {
  const shop = await find(shopId);
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (product?.shopId !== shopId || !product.reviewReason) throw new Refused(409, 'This product is already decided.');
  // Only the text that staff saw: the owner may be changing it right now.
  const seen = { id: productId, updatedAt: product.updatedAt, reviewReason: { not: null } };
  if (approve) {
    const { count } = await prisma.product.updateMany({ where: seen, data: { reviewReason: null, isActive: true } });
    if (!count) throw new Refused(409, 'This product has just been changed. Look at it again.');
    await tellOwner(shop.ownerId, '✅ Product approved', `Customers can order ${product.name} now.`);
  } else {
    await prisma.product.deleteMany({ where: seen });
    await deleteMultipleCloudflareImages([product.imageUrl]);
    await tellOwner(shop.ownerId, 'Product not allowed', `${product.name} was removed from your shop. Reason: ${reason}`);
  }
  invalidateCache();
}

/** A suspended shop is hidden and takes no orders. What was ordered before goes on. */
export async function suspend(id: string, on: boolean, reason: string) {
  const shop = await find(id);
  if ((shop.status === SUSPENDED) === on) throw new Refused(409, on ? 'This shop is already suspended.' : 'This shop is not suspended.');
  await prisma.shop.update({ where: { id }, data: on ? { status: SUSPENDED, suspendReason: reason } : { status: 'Approved', suspendReason: null } });
  invalidateCache();
  if (on) await tellOwner(shop.ownerId, '⛔ Your shop is suspended', `${shop.name} is hidden and takes no new orders. Reason: ${reason}. Please finish the open orders and contact us.`);
  else await tellOwner(shop.ownerId, '✅ Your shop is back', `${shop.name} is visible again and takes orders.`);
}

/**
 * Staff removed a shop. Without this, the approved application would open it again at the next visit of the owner,
 * who can now apply again instead.
 */
export async function endApproval(ownerId: string, name: string) {
  if (await prisma.shop.count({ where: { ownerId } })) return;
  await prisma.$transaction([
    prisma.joinRequest.updateMany({ where: { userId: ownerId, role: 'MERCHANT', status: 'APPROVED' }, data: { status: 'REJECTED' } }),
    prisma.user.updateMany({ where: { id: ownerId, role: 'MERCHANT' }, data: { role: 'CUSTOMER' } }),
  ]);
  await tellOwner(ownerId, 'Your shop was removed', `${name} was removed by our team. You can apply again or contact us.`);
}

/** Reminds owners 30 and 7 days before their food licence ends. After its last day the shop takes no orders, see openState. */
export async function remindLicences(now = new Date()) {
  const shops = await prisma.shop.findMany({ where: { ...LISTED, foodLicenceExpiry: { not: null } }, omit: { ownerId: false, licenceReminded: false } });
  for (const shop of shops) {
    const left = daysLeft(shop.foodLicenceExpiry!, now);
    const stage = left < 0 ? 'expired' : left <= 7 ? '7' : left <= 30 ? '30' : null;
    const mark = `${shop.foodLicenceExpiry}:${stage}`;
    if (!stage || shop.licenceReminded === mark) continue;
    const { count } = await prisma.shop.updateMany({ where: { id: shop.id, licenceReminded: shop.licenceReminded }, data: { licenceReminded: mark } });
    if (!count) continue;
    if (stage === 'expired') {
      invalidateCache();
      await tellOwner(shop.ownerId, '⛔ Food licence expired', `${shop.name} takes no orders until you send your new FSSAI licence under Store Profile on our website and we approve it.`);
    } else {
      await tellOwner(shop.ownerId, '⏰ Renew your food licence', `The FSSAI licence of ${shop.name} ends on ${shop.foodLicenceExpiry}. Send the new one under Store Profile on our website, or the shop takes no orders after that day.`);
    }
  }
}
