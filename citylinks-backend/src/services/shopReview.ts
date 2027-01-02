import { Prisma, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateCache } from '../middleware/cache';
import { deleteMultipleCloudflareImages } from '../utils/cloudflareImages';
import { createAndSendNotification } from './notificationService';
import { nameIsTaken } from './ownership';
import { daysLeft, isExpired, LICENCE_MISSING, LISTED, needsFoodLicence, pendingOf, PRIVATE, readLicence, refusal, SUSPENDED } from './shopRules';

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

// --- Shops that staff add themselves ---

/**
 * For owners who did not apply. The shop belongs to the account with their e-mail address. Without such an account it
 * waits, closed for orders, until somebody proves the address by signing in with it.
 */
export async function addShop(body: any) {
  const text = (value: unknown, name: string, max: number) => {
    const clean = typeof value === 'string' ? value.trim() : '';
    if (!clean || clean.length > max) throw new Refused(400, clean ? `${name} is too long` : `${name} is missing`);
    return clean;
  };
  const name = text(body?.name, 'The name of the shop', 100);
  const category = text(body.category, 'The category', 60);
  const address = text(body.address, 'The address', 300);
  const phone = text(body.phone, 'The phone number', 20).replace(/[\s()-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '');
  const email = text(body.ownerEmail, 'The e-mail address of the owner', 200).toLowerCase();
  if (!/^[6-9]\d{9}$/.test(phone)) throw new Refused(400, 'Enter a valid 10-digit mobile number');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Refused(400, 'Enter a valid e-mail address of the owner');
  const imageUrl = body.imageUrl ? text(body.imageUrl, 'The photo', 1000) : null;
  if (imageUrl && !/^https?:\/\/\S+$/.test(imageUrl)) throw new Refused(400, 'The photo must be a link');
  const [latitude, longitude] = [body.latitude ?? null, body.longitude ?? null];
  const onMap = typeof latitude === 'number' && Math.abs(latitude) <= 90 && typeof longitude === 'number' && Math.abs(longitude) <= 180;
  if (!onMap && (latitude !== null || longitude !== null)) throw new Refused(400, 'The place on the map is not valid');

  const refused = refusal(name, category);
  if (refused) throw new Refused(400, refused);
  const licence = readLicence(body);
  if (typeof licence === 'string') throw new Refused(400, licence);
  if (!licence && needsFoodLicence(category, name)) throw new Refused(400, LICENCE_MISSING);

  const same = { equals: name, mode: 'insensitive' as const };
  const [named, applied, waiting] = await Promise.all([
    nameIsTaken(name, ''), prisma.joinRequest.count({ where: { shopName: same, role: 'MERCHANT', status: 'PENDING' } }), prisma.shop.count({ where: { ownerEmail: email } }),
  ]);
  if (named) throw new Refused(409, 'Another business already uses this name.');
  if (applied) throw new Refused(409, 'This shop has applied already. Approve its application instead.');
  if (waiting) throw new Refused(409, 'Another shop waits for the same owner already.');

  const owner = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, isVerified: true } });
  if (owner) await mayOwn(owner);
  const shop = await prisma.shop.create({
    data: { name, category, address, location: address, phone, email, ownerEmail: email, imageUrl, latitude, longitude, status: 'Approved', isPaused: true, ...(licence ?? {}) }, omit: PRIVATE,
  });
  await addCategory(category);
  if (owner) await handOver(owner);
  invalidateCache();
  return { shop: { id: shop.id, name }, hasOwner: !!owner };
}

/** Each person has one shop, and a new role would lock staff out. */
async function mayOwn(user: { id: string; role: Role }) {
  if (user.role === 'SUPER_ADMIN' || user.role === 'DEVELOPER') throw new Refused(409, 'This e-mail address belongs to staff. The owner needs their own account.');
  const has = (await prisma.shop.count({ where: { ownerId: user.id } })) + (await prisma.joinRequest.count({ where: { userId: user.id, role: 'MERCHANT', status: { in: ['PENDING', 'APPROVED'] } } }));
  if (has) throw new Refused(409, 'The person with this e-mail address already has a shop or has applied for one.');
}

/** Gives a shop that staff added to its owner, who has just proved the address. Returns the person with the role they have now. */
export async function handOver<T extends { id: string; email: string; role: Role; phone: string | null }>(user: T): Promise<T> {
  const shop = await prisma.shop.findFirst({ where: { ownerEmail: user.email.toLowerCase(), ownerId: null }, omit: PRIVATE });
  if (!shop) return user;
  try {
    await mayOwn(user);
  } catch (err) {
    if (err instanceof Refused) return user; // staff see the shop without an owner
    throw err;
  }
  const { foodLicence, foodLicenceExpiry, foodLicencePhoto, imageUrl, category, phone, name } = shop;
  const given = await prisma.$transaction(async (tx) => {
    const { count } = await tx.shop.updateMany({ where: { id: shop.id, ownerId: null, ownerEmail: shop.ownerEmail }, data: { ownerId: user.id, ownerEmail: null, isPaused: false } });
    if (!count) return false; // another sign-in at the same moment
    await tx.joinRequest.create({
      data: {
        userId: user.id, shopName: name, description: 'Added by our team', role: 'MERCHANT', serviceType: category, location: shop.address || shop.location, phone, email: user.email, imageUrl,
        foodLicence, foodLicenceExpiry, foodLicencePhoto, status: 'APPROVED', approvedAt: new Date(),
      },
    });
    await tx.user.update({ where: { id: user.id }, data: { role: 'MERCHANT', ...(user.phone ? {} : { phone }) } });
    return true;
  });
  if (!given) return user;
  invalidateCache();
  await tellOwner(user.id, '🎉 Your shop is ready', `Our team added ${name} for you. Add your products and opening hours, and customers can order.`);
  return { ...user, role: 'MERCHANT', phone: user.phone || phone };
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
    waiting: shops.filter((s) => s.ownerEmail && !s.ownerId), // added by staff, and the owner has not signed in yet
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
      await tellOwner(shop.ownerId, '⛔ Food licence expired', `${shop.name} takes no orders until you send your new FSSAI licence on your shop page and we approve it.`);
    } else {
      await tellOwner(shop.ownerId, '⏰ Renew your food licence', `The FSSAI licence of ${shop.name} ends on ${shop.foodLicenceExpiry}. Send the new one on your shop page, or the shop takes no orders after that day.`);
    }
  }
}
