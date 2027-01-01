import express from 'express';
import { cacheResponse, invalidateCache } from '../middleware/cache';
import { prisma } from '../lib/prisma';
import { SAMPLE_DATA } from '../lib/sampleData';
import { createAndSendNotification } from '../services/notificationService';
import { deleteCloudflareImage, handleImageReplacement } from '../utils/cloudflareImages';
import { authenticateToken, isAdmin, requireAdmin, AuthenticatedRequest } from '../middleware/auth';
import { allowAttempt, TOO_MANY } from '../middleware/limit';
import { bookableWorkers } from '../services/bookings';
import { refreshWorkerRating } from '../services/ratings';
import { holdsRole, mayChange, nameIsTaken } from '../services/ownership';
import { refusal } from '../services/shopRules';

const router = express.Router();

// Seed initial services if empty
const seedServicesIfEmpty = async () => {
  try {
    const count = await prisma.service.count();
    if (count === 0) {
      const defaultServices = [
        {
          title: "Complete Bathroom & Pipe Leakage Repair",
          category: "Plumbing",
          providerName: "Ramesh Plumbing Works",
          phone: "9845112233",
          rating: 4.8,
          priceLabel: "₹249 onwards",
          location: "Haveri Town",
          description: "Expert leak detection, pipe fixing, and sanitary fittings.",
          isAvailable: true,
        },
        {
          title: "Home Electrical Rewiring & Short Circuit Fix",
          category: "Electrician",
          providerName: "Shiva Electrical Solutions",
          phone: "9980223344",
          rating: 4.9,
          priceLabel: "₹199 onwards",
          location: "Haveri Region",
          description: "Certified wireman for fast switchboard, fan, and MCB installation.",
          isAvailable: true,
        },
        {
          title: "Full House Deep Sanitization & Cleaning",
          category: "Cleaning",
          providerName: "CleanPro Services",
          phone: "9448334455",
          rating: 4.7,
          priceLabel: "₹1,299 onwards",
          location: "Haveri Region",
          description: "Kitchen degreasing, bathroom scrubbing, and floor buffing.",
          isAvailable: true,
        },
        {
          title: "Interior & Exterior Wall Painting",
          category: "Painting",
          providerName: "ColorCraft Home Painters",
          phone: "9731445566",
          rating: 4.8,
          priceLabel: "₹12/sq.ft",
          location: "Haveri Region",
          description: "Waterproofing, putty finish, and premium Asian Paints coats.",
          isAvailable: true,
        },
        {
          title: "Professional Men & Women Grooming at Home",
          category: "Salon",
          providerName: "Glamour Doorstep Salon",
          phone: "9123556677",
          rating: 4.9,
          priceLabel: "₹299 onwards",
          location: "Haveri Town",
          description: "Haircut, facial, massage, and bridal makeover at your doorstep.",
          isAvailable: true,
        },
        {
          title: "Custom Furniture Making & Wood Repair",
          category: "Carpentry",
          providerName: "Vishwakarma Wood Works",
          phone: "9880667788",
          rating: 4.8,
          priceLabel: "₹349 onwards",
          location: "Haveri Region",
          description: "Door lock fixing, modular kitchen repair, and new teak furniture.",
          isAvailable: true,
        },
        {
          title: "Handyman & General Appliance Maintenance",
          category: "General",
          providerName: "QuickFix Handyman",
          phone: "9449778899",
          rating: 4.6,
          priceLabel: "₹149 onwards",
          location: "Haveri Region",
          description: "Drilling, curtain rod fitting, TV mounting, and minor fixes.",
          isAvailable: true,
        },
      ];

      await prisma.service.createMany({
        data: defaultServices,
      });
      console.log("[Services] Seeded initial services into PostgreSQL via Prisma.");
    } else {
      // Ensure 'Others' option exists in Service
      const hasOthers = await prisma.service.findFirst({
        where: { category: { equals: "Others", mode: "insensitive" } },
      });
      if (!hasOthers) {
        await prisma.service.create({
          data: {
            title: "General & Custom Home Services",
            category: "Others",
            providerName: "Linkbek Multi-Task Experts",
            phone: "9845119900",
            rating: 4.8,
            priceLabel: "₹199 onwards",
            location: "Haveri Region",
            description: "Custom household requests, moving help, welding & specialized local repairs.",
            isAvailable: true,
          },
        });
        console.log("[Services] Seeded 'Others' service into PostgreSQL.");
      }
    }
  } catch (err) {
    console.error("[Services Seed Error]:", err);
  }
};

if (SAMPLE_DATA) seedServicesIfEmpty();

// GET /api/services/categories - Fetch distinct service categories dynamically from DB
router.get('/categories', cacheResponse(300), async (req, res) => {
  try {
    const categoriesRaw = await prisma.service.findMany({
      where: { isAvailable: true },
      distinct: ['category'],
      select: { category: true },
      orderBy: { category: 'asc' },
    });

    const categoryList = categoriesRaw
      .map((c) => c.category)
      .filter(Boolean);

    // Ensure 'Others' is at the end
    const withoutOthers = categoryList.filter((c) => c.toLowerCase() !== 'others' && c.toLowerCase() !== 'other');
    const result = ['All', ...withoutOthers, 'Others'];

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch categories' });
  }
});

// GET /api/services - Filter by category or search term
router.get('/', cacheResponse(120), async (req, res) => {
  try {
    const { category, q, providerName, all } = req.query;
    let whereCondition: any = all === 'true' ? {} : { isAvailable: true };

    if (category && typeof category === 'string' && category.toLowerCase() !== 'all') {
      const catTrim = category.trim();
      if (catTrim.toLowerCase() === 'others' || catTrim.toLowerCase() === 'other') {
        whereCondition.OR = [
          { category: { equals: 'Others', mode: 'insensitive' } },
          { category: { equals: 'Other', mode: 'insensitive' } },
        ];
      } else {
        whereCondition.category = { equals: catTrim, mode: 'insensitive' };
      }
    }

    if (providerName && typeof providerName === 'string' && providerName.trim().length > 0) {
      whereCondition.providerName = { equals: providerName.trim(), mode: 'insensitive' };
    }

    if (q && typeof q === 'string' && q.trim().length > 0) {
      const query = q.trim();
      whereCondition.OR = [
        { title: { contains: query, mode: 'insensitive' } },
        { providerName: { contains: query, mode: 'insensitive' } },
        { category: { contains: query, mode: 'insensitive' } },
        { location: { contains: query, mode: 'insensitive' } },
        { description: { contains: query, mode: 'insensitive' } },
      ];
    }

    const services = await prisma.service.findMany({
      where: whereCondition,
      omit: { ownerId: false },
      orderBy: { createdAt: 'desc' },
    });

    // In-memory deduplication by title + providerName
    const uniqueServices: typeof services = [];
    const seen = new Set<string>();
    for (const s of services) {
      const key = `${s.title.trim().toLowerCase()}:${(s.providerName || '').trim().toLowerCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        uniqueServices.push(s);
      }
    }

    const bookable = await bookableWorkers(uniqueServices.map((s) => s.ownerId));
    res.json(uniqueServices.map(({ ownerId, ...s }) => ({ ...s, takesBookings: ownerId !== null && bookable.has(ownerId) })));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch services' });
  }
});

// POST /api/services - Add a new manual service
router.post('/', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const user = req.user!;
    if (!isAdmin(user) && !(await holdsRole(user, 'MANUAL_SERVICE_PROVIDER'))) {
      return res.status(403).json({ error: 'Only approved service providers can publish here.' });
    }
    const {
      title,
      category,
      providerName,
      phone,
      priceLabel,
      location,
      description,
      imageUrl,
      isAvailable = true,
    } = req.body;

    if (!title || !title.trim()) {
      return res.status(400).json({ error: 'Service title is required' });
    }
    if (!category || !category.trim()) {
      return res.status(400).json({ error: 'Service category is required' });
    }
    if (!providerName || !providerName.trim()) {
      return res.status(400).json({ error: 'Provider name is required' });
    }

    const refused = refusal(title, category);
    if (refused) return res.status(400).json({ error: refused });
    if (!isAdmin(user) && (await nameIsTaken(providerName, user.id))) {
      return res.status(409).json({ error: 'Another business already uses this name.' });
    }
    // Every new entry is pushed to all phones.
    if (!isAdmin(user) && !(await allowAttempt(`publish:${user.id}`, 20, 60))) return res.status(429).json({ error: TOO_MANY });

    const newService = await prisma.service.create({
      data: {
        ownerId: isAdmin(user) ? null : user.id,
        title: title.trim(),
        category: category.trim(),
        providerName: providerName.trim(),
        phone: phone ? phone.trim() : null,
        priceLabel: priceLabel ? priceLabel.trim() : 'Contact for quote',
        location: location ? location.trim() : 'Haveri Region',
        description: description ? description.trim() : null,
        imageUrl: imageUrl && typeof imageUrl === 'string' && imageUrl.trim().length > 0 ? imageUrl.trim() : null,
        isAvailable: Boolean(isAvailable),
      },
    });

    if (!isAdmin(user)) await refreshWorkerRating(user.id);
    invalidateCache();

    // Broadcast push notification to all citizens
    createAndSendNotification({
      userId: null,
      title: `🛠️ New Service: ${newService.title}!`,
      message: `${newService.providerName} is now offering ${newService.title} (${newService.category}). Tap to book!`,
      type: 'service',
      route: '/services',
      data: { serviceId: newService.id },
    }).catch((e) => console.warn('[Push Service Error]', e));

    res.status(201).json({
      success: true,
      message: 'Service published to Book Services directory!',
      service: newService,
    });
  } catch (err: any) {
    console.error('Error creating service:', err);
    res.status(500).json({ error: err.message || 'Failed to create service' });
  }
});

/** The service, if this person may change it. Otherwise it answers and returns null. */
async function changeableService(req: AuthenticatedRequest, res: express.Response) {
  const service = await prisma.service.findUnique({ where: { id: String(req.params.id) }, omit: { ownerId: false } });
  if (!service) {
    res.status(404).json({ error: 'Service not found' });
    return null;
  }
  if (!mayChange(req.user!, service)) {
    res.status(403).json({ error: 'You can only change your own services.' });
    return null;
  }
  return service;
}

// DELETE /api/services/:id - Remove a service
router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const existing = await changeableService(req, res);
    if (!existing) return;

    await prisma.service.delete({ where: { id: existing.id } });
    await deleteCloudflareImage(existing.imageUrl);

    invalidateCache();

    res.json({ success: true, message: 'Service removed from directory' });
  } catch (err: any) {
    console.error('Error deleting service:', err);
    res.status(500).json({ error: err.message || 'Failed to delete service' });
  }
});

// PATCH /api/services/:id/availability - Toggle service availability
router.patch('/:id/availability', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const existing = await changeableService(req, res);
    if (!existing) return;

    const nextVal = req.body.isAvailable !== undefined ? Boolean(req.body.isAvailable) : !existing.isAvailable;
    const updated = await prisma.service.update({
      where: { id: existing.id },
      data: { isAvailable: nextVal },
    });

    invalidateCache();

    res.json({ success: true, service: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update availability' });
  }
});

// PATCH /api/services/:id/toggle-sponsored - Super Admin toggle for sponsored listing
router.patch('/:id/toggle-sponsored', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const service = await prisma.service.findUnique({ where: { id: String(id) } });
    if (!service) return res.status(404).json({ error: 'Service not found' });

    const nextVal = req.body.isSponsored !== undefined ? Boolean(req.body.isSponsored) : !service.isSponsored;
    const updated = await prisma.service.update({
      where: { id: String(id) },
      data: { isSponsored: nextVal },
    });

    invalidateCache();

    res.json({ success: true, service: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update service' });
  }
});

// PATCH /api/services/:id/toggle-featured - Super Admin toggle for featured listing
router.patch('/:id/toggle-featured', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const service = await prisma.service.findUnique({ where: { id: String(id) } });
    if (!service) return res.status(404).json({ error: 'Service not found' });

    const nextVal = req.body.isFeatured !== undefined ? Boolean(req.body.isFeatured) : !service.isFeatured;
    const updated = await prisma.service.update({
      where: { id: String(id) },
      data: { isFeatured: nextVal },
    });

    invalidateCache();

    res.json({ success: true, service: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update service' });
  }
});

// PUT /api/services/:id - Super Admin / Provider update service details
router.put('/:id', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const { isFeatured, isPopular, isSponsored, isAvailable, rating, priceLabel, imageUrl, title, description, phone, location } = req.body;

    const existing = await changeableService(req, res);
    if (!existing) return;
    const staff = isAdmin(req.user);
    const refused = refusal(title);
    if (refused) return res.status(400).json({ error: refused });

    const updated = await prisma.service.update({
      where: { id: existing.id },
      data: {
        ...(title ? { title: title.trim() } : {}),
        ...(description !== undefined ? { description: description ? description.trim() : null } : {}),
        ...(phone !== undefined ? { phone: phone ? phone.trim() : null } : {}),
        ...(location ? { location: location.trim() } : {}),
        ...(imageUrl !== undefined ? { imageUrl: imageUrl && imageUrl.trim().length > 0 ? imageUrl.trim() : null } : {}),
        ...(staff && typeof isFeatured === 'boolean' ? { isFeatured } : {}),
        ...(staff && typeof isPopular === 'boolean' ? { isPopular } : {}),
        ...(staff && typeof isSponsored === 'boolean' ? { isSponsored } : {}),
        ...(typeof isAvailable === 'boolean' ? { isAvailable } : {}),
        ...(staff && typeof rating === 'number' ? { rating } : {}),
        ...(priceLabel ? { priceLabel } : {}),
      },
    });
    if (imageUrl !== undefined) await handleImageReplacement(existing.imageUrl, imageUrl);

    invalidateCache();
    res.json(updated);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update service' });
  }
});

export default router;
