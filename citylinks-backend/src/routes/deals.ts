import express from 'express';
import { cacheResponse, invalidateCache } from '../middleware/cache';
import { prisma } from '../lib/prisma';
import { SAMPLE_DATA } from '../lib/sampleData';
import { createAndSendNotification } from '../services/notificationService';
import { deleteCloudflareImage, handleImageReplacement } from '../utils/cloudflareImages';
import { authenticateToken, isAdmin, AuthenticatedRequest } from '../middleware/auth';
import { allowAttempt, TOO_MANY } from '../middleware/limit';
import { emptyWhileOff } from '../services/features';
import { holdsAnyRole, mayChange, nameIsTaken } from '../services/ownership';
import { refusal, SUSPENDED } from '../services/shopRules';

const router = express.Router();

// Seed initial deals if empty
const seedDealsIfEmpty = async () => {
  try {
    const count = await prisma.deal.count();
    if (count === 0) {
      const defaultDeals = [
        {
          title: "Flat 25% Off on All Grocery & Essentials",
          discount: "25% OFF",
          category: "Shopping",
          merchantName: "Sri Lakshmi Supermarket",
          validUntil: "Valid till end of month",
          linkUrl: "/shops",
          isActive: true,
        },
        {
          title: "50% Off First Home Deep Cleaning Service",
          discount: "50% OFF",
          category: "Services",
          merchantName: "CleanPro Services",
          validUntil: "Limited time offer",
          linkUrl: "/services",
          isActive: true,
        },
        {
          title: "Buy 1 Get 1 Free on Select Men & Women Salon Packages",
          discount: "BOGO FREE",
          category: "Salon",
          merchantName: "Glamour Doorstep Salon",
          validUntil: "Weekends only",
          linkUrl: "/services",
          isActive: true,
        },
        {
          title: "Flat ₹50 Off on Any First Auto or Cab Booking",
          discount: "FLAT ₹50 OFF",
          category: "Transport",
          merchantName: "Linkbek Rides",
          validUntil: "Use code: FIRST50",
          linkUrl: "/book-transport",
          isActive: true,
        },
        {
          title: "Up to 40% Off on Home Appliances & Repairs",
          discount: "40% OFF",
          category: "Electronics",
          merchantName: "Renuka Appliances",
          validUntil: "Festive season deal",
          linkUrl: "/shops",
          isActive: true,
        },
      ];

      await prisma.deal.createMany({
        data: defaultDeals,
      });
      console.log("[Deals] Seeded initial deals into PostgreSQL via Prisma.");
    }
  } catch (err) {
    console.error("[Deals Seed Error]:", err);
  }
};

if (SAMPLE_DATA) seedDealsIfEmpty();

// GET /api/deals - Fetch active deals
router.get('/', emptyWhileOff('offers'), cacheResponse(60), async (req, res) => {
  try {
    const { category, q, merchantName, all } = req.query;
    let whereCondition: any = all === 'true' ? {} : { isActive: true };

    if (category && typeof category === 'string' && category.toLowerCase() !== 'all') {
      whereCondition.category = { equals: category, mode: 'insensitive' };
    }

    if (merchantName && typeof merchantName === 'string' && merchantName.trim()) {
      whereCondition.merchantName = { equals: merchantName.trim(), mode: 'insensitive' };
    }

    if (q && typeof q === 'string' && q.trim().length > 0) {
      const query = q.trim();
      whereCondition.OR = [
        { title: { contains: query, mode: 'insensitive' } },
        { merchantName: { contains: query, mode: 'insensitive' } },
        { category: { contains: query, mode: 'insensitive' } },
        { discount: { contains: query, mode: 'insensitive' } },
      ];
    }

    const deals = await prisma.deal.findMany({
      where: whereCondition,
      orderBy: { createdAt: 'desc' },
    });

    if (all === 'true') return res.json(deals);
    const suspended = await prisma.shop.findMany({ where: { status: SUSPENDED }, select: { name: true } });
    const hidden = new Set(suspended.map((s) => s.name.trim().toLowerCase()));
    res.json(deals.filter((d) => !hidden.has(d.merchantName.trim().toLowerCase())));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch deals' });
  }
});

// POST /api/deals - Add a new deal & offer and automatically broadcast a notification to all users
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.user!;
    if (!isAdmin(user) && !(await holdsAnyRole(user, ['MERCHANT', 'MANUAL_SERVICE_PROVIDER', 'DIGITAL_SERVICE_PROVIDER']))) {
      return res.status(403).json({ error: 'Only approved shops and service providers can publish offers.' });
    }
    const {
      title,
      discount,
      category,
      merchantName,
      validUntil,
      linkUrl,
      imageUrl,
      broadcastNotification = true,
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Deal title is required' });
    }

    if (!discount || !discount.trim()) {
      return res.status(400).json({ error: 'Discount badge / offer is required (e.g. 20% OFF)' });
    }

    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'Category is required' });
    }

    if (!merchantName || !merchantName.trim()) {
      return res.status(400).json({ error: 'Merchant / store name is required' });
    }

    const refused = refusal(title, category);
    if (refused) return res.status(400).json({ error: refused });
    if (!isAdmin(user) && (await prisma.shop.count({ where: { ownerId: user.id, status: SUSPENDED, name: { equals: merchantName.trim(), mode: 'insensitive' } } }))) {
      return res.status(403).json({ error: 'Your shop is suspended, so it cannot publish offers.' });
    }
    if (!isAdmin(user) && (await nameIsTaken(merchantName, user.id))) {
      return res.status(409).json({ error: 'Another business already uses this name.' });
    }
    // Every new offer is pushed to all phones.
    if (!isAdmin(user) && !(await allowAttempt(`publish:${user.id}`, 20, 60))) return res.status(429).json({ error: TOO_MANY });

    // 1. Create Deal in database
    const newDeal = await prisma.deal.create({
      data: {
        ownerId: isAdmin(user) ? null : user.id,
        title: title.trim(),
        discount: discount.trim(),
        category: category.trim(),
        merchantName: merchantName.trim(),
        validUntil: validUntil ? validUntil.trim() : 'Limited time offer',
        linkUrl: linkUrl ? linkUrl.trim() : '/deals',
        imageUrl: imageUrl || null,
        isActive: true,
      },
    });

    // 2. Automatically create a broadcast notification to all users
    let createdNotification = null;
    if (broadcastNotification) {
      try {
        const notifTitle = `🎉 ${discount.trim()} at ${merchantName.trim()}!`;
        const notifMessage = `${title.trim()}! ${
          validUntil ? `Valid: ${validUntil.trim()}. ` : ''
        }Check out this special deal in Deals & Offers!`;

        createdNotification = await createAndSendNotification({
          userId: null,
          title: notifTitle,
          message: notifMessage,
          type: 'promo',
          route: '/deals',
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          data: { dealId: newDeal.id },
        });
        console.log(`[Deals] Broadcasted deal notification: "${notifTitle}"`);
      } catch (notifErr) {
        console.error('[Deals] Error creating notification for deal:', notifErr);
      }
    }

    // 3. Invalidate caches so users see the new deal immediately
    invalidateCache();

    res.status(201).json({
      success: true,
      message: 'Deal added and broadcasted to all users successfully!',
      deal: newDeal,
      notification: createdNotification,
    });
  } catch (err: any) {
    console.error('Error creating deal:', err);
    res.status(500).json({ error: err.message || 'Failed to create deal' });
  }
});

/** The offer, if this person may change it. Otherwise it answers and returns null. */
async function changeableDeal(req: AuthenticatedRequest, res: express.Response) {
  const deal = await prisma.deal.findUnique({ where: { id: String(req.params.id) }, omit: { ownerId: false } });
  if (!deal) {
    res.status(404).json({ error: 'Deal not found' });
    return null;
  }
  if (!mayChange(req.user!, deal)) {
    res.status(403).json({ error: 'You can only change your own offers.' });
    return null;
  }
  return deal;
}

// DELETE /api/deals/:id - Remove a deal and its broadcast notification from all listings
router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const deal = await changeableDeal(req, res);
    if (!deal) return;

    await prisma.deal.delete({ where: { id: deal.id } });
    await deleteCloudflareImage(deal.imageUrl);

    // 2. Also remove the announcement of this deal
    try {
      await prisma.notification.deleteMany({
        where: {
          type: 'promo',
          title: { contains: deal.merchantName, mode: 'insensitive' },
          message: { contains: deal.title, mode: 'insensitive' },
        },
      });
    } catch (notifErr) {
      console.error('[Deals] Error cleaning up notifications for deal:', notifErr);
    }

    // 3. Clear server cache so all users get clean listings immediatelyt fbfghfgt  make  dnnrmake
    // in the servidce let the booking be from the manual call based insted of the payment gat way adding because it will give the conflect... that is if in case the coustamer will pay and then the service is not given... then that is the problem 
    
    invalidateCache();

    res.json({ success: true, message: 'Deal and notifications removed successfully' });
  } catch (err: any) {
    console.error('Error deleting deal:', err);
    res.status(500).json({ error: err.message || 'Failed to delete deal' });
  }
});

// PATCH /api/deals/:id/toggle - Toggle deal active status
router.patch('/:id/toggle', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const existing = await changeableDeal(req, res);
    if (!existing) return;

    const updated = await prisma.deal.update({
      where: { id: existing.id },
      data: { isActive: !existing.isActive },
    });

    invalidateCache();
    res.json({ success: true, deal: updated });
  } catch (err: any) {
    console.error('Error toggling deal:', err);
    res.status(500).json({ error: err.message || 'Failed to update deal' });
  }
});

// PUT /api/deals/:id - Update deal details and/or photo
router.put('/:id', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const { title, discount, category, validUntil, linkUrl, imageUrl, isActive } = req.body;

    const existingDeal = await changeableDeal(req, res);
    if (!existingDeal) return;
    const refused = refusal(title, category);
    if (refused) return res.status(400).json({ error: refused });

    const updated = await prisma.deal.update({
      where: { id: existingDeal.id },
      data: {
        ...(title ? { title: title.trim() } : {}),
        ...(discount ? { discount: discount.trim() } : {}),
        ...(category ? { category: category.trim() } : {}),
        ...(validUntil !== undefined ? { validUntil: validUntil ? validUntil.trim() : null } : {}),
        ...(linkUrl !== undefined ? { linkUrl: linkUrl ? linkUrl.trim() : null } : {}),
        ...(imageUrl !== undefined ? { imageUrl: imageUrl && imageUrl.trim().length > 0 ? imageUrl.trim() : null } : {}),
        ...(isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
      },
    });
    if (imageUrl !== undefined) await handleImageReplacement(existingDeal.imageUrl, imageUrl);

    invalidateCache();
    res.json({ success: true, deal: updated });
  } catch (err: any) {
    console.error('Error updating deal:', err);
    res.status(500).json({ error: err.message || 'Failed to update deal' });
  }
});

export default router;
