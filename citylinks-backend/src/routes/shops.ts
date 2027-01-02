import express from 'express';
import { Prisma } from '@prisma/client';
import { cacheResponse, invalidateCache } from '../middleware/cache';
import { prisma } from '../lib/prisma';
import { getShopPhoneDisplayEnabled } from './admin';
import { deleteMultipleCloudflareImages, handleImageReplacement } from '../utils/cloudflareImages';
import { authenticateToken, isAdmin, requireAdmin, AuthenticatedRequest } from '../middleware/auth';
import { limitTo } from '../middleware/limit';
import { mayChange, myShop, nameIsTaken } from '../services/ownership';
import { shopOpenOrders } from '../services/openWork';
import { readHours, withOpenState } from '../services/hours';
import { forSale } from '../services/stock';
import { addCategory, addShop, decideChange, decideProduct, endApproval, Refused, reviewList, suspend, tellStaff } from '../services/shopReview';
import { doubt, isExpired, LICENCE_MISSING, LISTED, needsFoodLicence, PendingChange, pendingOf, PRIVATE, readLicence, refusal, SUSPENDED } from '../services/shopRules';

const router = express.Router();

// GET /api/shops/categories - Fetch distinct shop categories from DB (CategoryTile + Shop)
router.get('/categories', async (req, res) => {
  try {
    const rawCategories = await prisma.shop.findMany({
      where: LISTED,
      select: { category: true },
      distinct: ['category'],
    });
    const dbCats = rawCategories.map((c) => c.category).filter(Boolean);

    // Also get all registered shop categories from CategoryTile
    const tileCats = await prisma.categoryTile.findMany({
      where: { type: 'shop_category' },
      select: { name: true },
    });
    const tileCatNames = tileCats.map((t) => t.name).filter(Boolean);

    const standardCats = ['All', 'Apparel', 'Automobile', 'Electronics', 'Groceries', 'Retail', 'Hardware'];
    const merged = Array.from(new Set([...standardCats, ...tileCatNames, ...dbCats]));
    res.json(merged.filter((name) => !refusal(name)));
  } catch (err: any) {
    res.json(['All', 'Apparel', 'Automobile', 'Electronics', 'Groceries', 'Retail', 'Hardware']);
  }
});

// POST /api/shops/categories - Register a newly entered shop category into DB
router.post('/categories', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Category name is required' });
    }
    const trimmed = name.trim();
    const refused = refusal(trimmed);
    if (refused) return res.status(400).json({ error: refused });

    // Check if CategoryTile already exists
    const existing = await prisma.categoryTile.findFirst({
      where: {
        name: { equals: trimmed, mode: 'insensitive' },
        type: 'shop_category',
      },
    });

    if (!existing) {
      await prisma.categoryTile.create({
        data: {
          name: trimmed,
          type: 'shop_category',
          color: '#3b82f6',
          iconName: 'Store',
        },
      });
    }

    res.status(201).json({ success: true, name: trimmed });
  } catch (err: any) {
    console.error('Error adding category:', err);
    res.status(500).json({ error: 'Failed to add category' });
  }
});

// GET /api/shops - Fetch all nearby shops with optional search and category filter
router.get('/', cacheResponse(60), async (req, res) => {
  try {
    const { q, category } = req.query;
    const conditions: any[] = [LISTED];

    // Filter by Category
    if (category && typeof category === 'string' && category.trim().length > 0 && category.trim().toLowerCase() !== 'all') {
      const cat = category.trim();
      const catConditions: any[] = [
        { category: { contains: cat, mode: 'insensitive' } },
        { name: { contains: cat, mode: 'insensitive' } },
      ];

      const lowerCat = cat.toLowerCase();
      if (lowerCat.includes('apparel') || lowerCat.includes('cloth') || lowerCat.includes('fashion') || lowerCat.includes('textile')) {
        catConditions.push({ category: { contains: 'Retail', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Fashion', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Textile', mode: 'insensitive' } });
      } else if (lowerCat.startsWith('grocer') || lowerCat.includes('food')) {
        catConditions.push({ category: { contains: 'Grocer', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Bazaar', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Grocer', mode: 'insensitive' } });
      } else if (lowerCat.includes('electronic') || lowerCat.includes('appliance') || lowerCat.includes('mobile')) {
        catConditions.push({ category: { contains: 'Electronic', mode: 'insensitive' } });
        catConditions.push({ category: { contains: 'Retail', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Appliances', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Mobile', mode: 'insensitive' } });
      } else if (lowerCat.includes('auto')) {
        catConditions.push({ category: { contains: 'Automobile', mode: 'insensitive' } });
        catConditions.push({ name: { contains: 'Automobile', mode: 'insensitive' } });
      }

      conditions.push({ OR: catConditions });
    }

    // Filter by Search query
    if (q && typeof q === 'string' && q.trim().length > 0) {
      const query = q.trim();
      conditions.push({
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { category: { contains: query, mode: 'insensitive' } },
          { location: { contains: query, mode: 'insensitive' } },
          { address: { contains: query, mode: 'insensitive' } },
          { phone: { contains: query } },
        ],
      });
    }

    const whereCondition: any = { AND: conditions };

    const shops = await prisma.shop.findMany({
      where: whereCondition,
      include: {
        _count: { select: { products: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // In-memory deduplication by shop name
    const uniqueShops: typeof shops = [];
    const seenShops = new Set<string>();
    for (const s of shops) {
      const key = s.name.trim().toLowerCase();
      if (!seenShops.has(key)) {
        seenShops.add(key);
        uniqueShops.push(s);
      }
    }

    const isPhoneDisplayAllowed = getShopPhoneDisplayEnabled();

    const enrichedShops = uniqueShops.map((shop, idx) => {
      const locStr = `${shop.location || ''} ${shop.address || ''}`.toLowerCase();
      let baseLat = 14.7960 + ((idx % 7) * 0.0014);
      let baseLng = 75.3995 + (((idx * 3) % 8) * 0.0012);

      if (locStr.includes('kachenahalli') || locStr.includes('571434')) {
        baseLat = 12.8676 + ((idx % 5) * 0.0012);
        baseLng = 76.7548 + (((idx * 2) % 6) * 0.0012);
      } else if (locStr.includes('mysore') || locStr.includes('mysuru')) {
        baseLat = 12.2958 + ((idx % 5) * 0.0012);
        baseLng = 76.6394 + (((idx * 2) % 6) * 0.0012);
      } else if (locStr.includes('mandya')) {
        baseLat = 12.5222 + ((idx % 5) * 0.0012);
        baseLng = 76.8974 + (((idx * 2) % 6) * 0.0012);
      } else if (locStr.includes('bangalore') || locStr.includes('bengaluru')) {
        baseLat = 12.9716 + ((idx % 5) * 0.0012);
        baseLng = 77.5946 + (((idx * 2) % 6) * 0.0012);
      } else if (locStr.includes('hubli') || locStr.includes('dharwad')) {
        baseLat = 15.3647 + ((idx % 5) * 0.0012);
        baseLng = 75.1240 + (((idx * 2) % 6) * 0.0012);
      }

      return {
        ...withOpenState(shop),
        phone: isPhoneDisplayAllowed ? shop.phone : null,
        showPhone: isPhoneDisplayAllowed,
        latitude: shop.latitude != null ? shop.latitude : Number(baseLat.toFixed(5)),
        longitude: shop.longitude != null ? shop.longitude : Number(baseLng.toFixed(5)),
      };
    });

    res.json(enrichedShops);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch shops' });
  }
});

/** What staff have to decide, see services/shopReview.ts */
router.get('/review', authenticateToken, requireAdmin, async (_req, res) => {
  try {
    res.json(await reviewList());
  } catch (err) {
    console.error('Error fetching the shop review:', err);
    res.status(500).json({ error: 'Failed to fetch what is open' });
  }
});

// POST /api/shops - Staff add a shop for an owner who did not apply
router.post('/', authenticateToken, requireAdmin, async (req, res) => {
  try {
    res.status(201).json(await addShop(req.body));
  } catch (err) {
    if (err instanceof Refused) return res.status(err.status).json({ error: err.message });
    console.error('Error adding a shop:', err);
    res.status(500).json({ error: 'The shop could not be saved' });
  }
});

/** A decision of staff. Saying no needs a reason, which the owner gets. */
const decision = (decide: (req: AuthenticatedRequest, yes: boolean, reason: string) => Promise<void>, field: string, needsReason: boolean) =>
  async (req: AuthenticatedRequest, res: express.Response) => {
    const yes = req.body?.[field];
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
    if (typeof yes !== 'boolean') return res.status(400).json({ error: `${field} must be true or false` });
    if (yes === needsReason && !reason) return res.status(400).json({ error: 'Write a reason, so that the owner knows what to change.' });
    try {
      await decide(req, yes, reason);
      return res.json({ success: true });
    } catch (err) {
      if (err instanceof Refused) return res.status(err.status).json({ error: err.message });
      console.error('Error deciding about a shop:', err);
      return res.status(500).json({ error: 'This could not be saved' });
    }
  };
const param = (req: AuthenticatedRequest, name: string) => String(req.params[name]);
router.patch('/:id/change', authenticateToken, requireAdmin, decision((req, yes, reason) => decideChange(param(req, 'id'), yes, req.body.sentAt, reason), 'approve', false));
router.patch('/:id/products/:productId/review', authenticateToken, requireAdmin, decision((req, yes, reason) => decideProduct(param(req, 'id'), param(req, 'productId'), yes, reason), 'approve', false));
router.patch('/:id/suspend', authenticateToken, requireAdmin, decision((req, yes, reason) => suspend(param(req, 'id'), yes, reason), 'suspended', true));

// GET /api/shops/my-shop - Fetch the logged-in Shop Keeper's storefront details
router.get('/my-shop', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const own = await myShop(req.user!);
    if (!own) return res.status(404).json({ error: 'No shop belongs to this account' });
    const [shop, joinRequest] = await Promise.all([
      prisma.shop.findUnique({ where: { id: own.id }, include: { products: true }, omit: { foodLicencePhoto: false, pendingChange: false, suspendReason: false } }),
      prisma.joinRequest.findFirst({ where: { userId: req.user!.id, role: 'MERCHANT' }, orderBy: { createdAt: 'desc' } }),
    ]);

    res.json({ shop: shop && { ...withOpenState(shop), needsFoodLicence: needsFoodLicence(shop.category, shop.name) }, joinRequest });
  } catch (err: any) {
    console.error('Error fetching my shop:', err);
    res.status(500).json({ error: 'Failed to fetch shop details' });
  }
});

/** The shop named in the request, if this person may change it. Otherwise it answers and returns null. */
async function changeableShop(req: AuthenticatedRequest, res: express.Response, shopId: string) {
  // The app says 'my-shop' or 'temp-shop' while it does not know the id yet.
  const id = ['my-shop', 'temp-shop'].includes(shopId) ? (await myShop(req.user!))?.id : shopId;
  const shop = id ? await prisma.shop.findUnique({ where: { id }, omit: PRIVATE }) : null;
  if (!shop) {
    res.status(404).json({ error: 'Shop not found' });
    return null;
  }
  if (!mayChange(req.user!, shop)) {
    res.status(403).json({ error: 'You can only change your own shop.' });
    return null;
  }
  return shop;
}

// PUT /api/shops/my-shop - Update the logged-in Shop Keeper's storefront details
router.put('/my-shop', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const { id, name, category, location, address, phone, email, imageUrl, latitude, longitude, isPaused } = req.body;
    const openingHours = req.body.openingHours === undefined ? undefined : readHours(req.body.openingHours);
    if (req.body.openingHours !== undefined && openingHours === undefined) {
      return res.status(400).json({ error: 'Opening hours need seven days from Sunday, each with an opening and a closing time like 09:00, or closed.' });
    }

    if (!id) return res.status(400).json({ error: 'Shop ID is required' });
    const existingShop = await changeableShop(req, res, String(id));
    if (!existingShop) return;
    // The lists show one shop per name, so a copied name would hide the other shop.
    if (name && name.trim().toLowerCase() !== existingShop.name.trim().toLowerCase() && (await nameIsTaken(name, existingShop.ownerId || ''))) {
      return res.status(409).json({ error: 'Another business already uses this name.' });
    }

    // Staff approved this name, category and licence. The owner can ask for others, and until staff agree the shop stays as it is.
    const differs = (next: unknown, now: string) => typeof next === 'string' && next.trim() !== '' && next.trim().toLowerCase() !== now.trim().toLowerCase();
    const wanted: Omit<PendingChange, 'sentAt'> = {
      ...(differs(name, existingShop.name) ? { name: name.trim() } : {}),
      ...(differs(category, existingShop.category) ? { category: category.trim() } : {}),
    };
    const refused = refusal(wanted.name, wanted.category);
    if (refused) return res.status(400).json({ error: refused });
    const licence = readLicence(req.body);
    if (typeof licence === 'string') return res.status(400).json({ error: licence });
    if (licence && ['foodLicence', 'foodLicenceExpiry', 'foodLicencePhoto'].some((key) => licence[key as keyof typeof licence] !== existingShop[key as keyof typeof licence])) Object.assign(wanted, licence);

    const staff = isAdmin(req.user);
    const before = pendingOf(existingShop);
    const hasLicence = (existingShop.foodLicence && !isExpired(existingShop.foodLicenceExpiry)) || wanted.foodLicence || before?.foodLicence;
    if (!staff && (wanted.name || wanted.category) && !hasLicence && needsFoodLicence(wanted.category, wanted.name)) return res.status(400).json({ error: LICENCE_MISSING });
    const { sentAt, ...open } = before ?? { sentAt: '' };
    const next = { ...open, ...wanted };
    const asks = !staff && Object.keys(wanted).length > 0 && JSON.stringify(next) !== JSON.stringify(open);
    if (staff && wanted.category) await addCategory(wanted.category);

    const updated = await prisma.shop.update({
      where: { id: existingShop.id },
      data: {
        ...(staff ? wanted : asks ? { pendingChange: { ...next, sentAt: new Date().toISOString() } } : {}),
        ...(location ? { location: location.trim() } : {}),
        ...(address ? { address: address.trim() } : {}),
        ...(phone ? { phone: phone.trim() } : {}),
        ...(email ? { email: email.trim() } : {}),
        ...(imageUrl !== undefined ? { imageUrl: imageUrl && imageUrl.trim().length > 0 ? imageUrl.trim() : null } : {}),
        ...(latitude !== undefined && latitude !== null ? { latitude: Number(latitude) } : {}),
        ...(longitude !== undefined && longitude !== null ? { longitude: Number(longitude) } : {}),
        ...(openingHours !== undefined ? { openingHours: openingHours ?? Prisma.DbNull } : {}),
        ...(typeof isPaused === 'boolean' ? { isPaused } : {}),
      },
    });
    if (imageUrl !== undefined) await handleImageReplacement(existingShop.imageUrl, imageUrl);

    invalidateCache();
    if (asks) {
      const what = [wanted.name && `the name "${wanted.name}"`, wanted.category && `the category "${wanted.category}"`, wanted.foodLicence && 'a new food licence'].filter(Boolean).join(', ');
      await tellStaff('📝 A shop wants a change', `${existingShop.name} asks for ${what}.`);
    }
    res.json({ success: true, shop: withOpenState(updated), waitsForStaff: asks, ...(asks ? { message: 'Saved. The new name, category or licence shows after our team has approved it.' } : {}) });
  } catch (err: any) {
    console.error('Error updating my shop:', err);
    res.status(500).json({ error: 'Failed to update shop details' });
  }
});

// POST /api/shops/:id/products - Add product to shop ('my-shop' for the own one)
router.post('/:id/products', authenticateToken, limitTo('product', 300, 60), async (req: AuthenticatedRequest, res) => {
  try {
    const targetShop = await changeableShop(req, res, String(req.params.id));
    if (!targetShop) return;

    const { name, price, unit, stock, description, imageUrl } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Product name is required' });
    }
    const refused = refusal(name);
    if (refused) return res.status(400).json({ error: refused });
    const reviewReason = isAdmin(req.user) ? null : doubt(name, description);

    const product = await prisma.product.create({
      data: {
        shopId: targetShop.id,
        name: name.trim(),
        description: description ? description.trim() : name.trim(),
        price: Number(price) >= 0 ? Number(price) : 0,
        unit: unit ? unit.trim() : 'piece',
        stock: stock !== undefined ? Number(stock) : 100,
        imageUrl: imageUrl || null,
        isActive: !reviewReason,
        reviewReason,
      },
    });

    invalidateCache();
    if (reviewReason) await tellStaff('🔎 Product to check', `${targetShop.name} added ${product.name} ("${reviewReason}"). Customers see it after you approve it.`);
    res.status(201).json({ success: true, product });
  } catch (err: any) {
    console.error('Error adding product:', err);
    res.status(500).json({ error: err.message || 'Failed to add product' });
  }
});

// PUT /api/shops/:id/products/:productId - Update product details and/or photo
router.put('/:id/products/:productId', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const { productId } = req.params;
    const { name, price, unit, stock, description, imageUrl, isActive } = req.body;

    const shop = await changeableShop(req, res, String(req.params.id));
    if (!shop) return;
    const existingProduct = await prisma.product.findUnique({
      where: { id: String(productId) },
    });
    if (existingProduct?.shopId !== shop.id) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Checked again only when the text is another one, so an approved product stays approved when its price changes.
    const text = { name: name ? name.trim() : existingProduct.name, description: description === undefined ? existingProduct.description : description?.trim() || null };
    const rewritten = text.name !== existingProduct.name || (text.description ?? '') !== (existingProduct.description ?? '');
    const refused = rewritten && refusal(text.name);
    if (refused) return res.status(400).json({ error: refused });
    const reviewReason = !rewritten ? existingProduct.reviewReason : isAdmin(req.user) ? null : doubt(text.name, text.description);

    const updated = await prisma.product.update({
      where: { id: String(productId) },
      data: {
        ...(name ? { name: name.trim() } : {}),
        ...(description !== undefined ? { description: description ? description.trim() : null } : {}),
        ...(price !== undefined ? { price: Number(price) >= 0 ? Number(price) : 0 } : {}),
        ...(unit ? { unit: unit.trim() } : {}),
        ...(stock !== undefined ? { stock: Number(stock) } : {}),
        ...(imageUrl !== undefined ? { imageUrl: imageUrl && imageUrl.trim().length > 0 ? imageUrl.trim() : null } : {}),
        // A product that waits is hidden. It shows again when its new text is fine.
        ...(reviewReason ? { isActive: false } : existingProduct.reviewReason ? { isActive: true } : isActive !== undefined ? { isActive: Boolean(isActive) } : {}),
        reviewReason,
      },
    });
    if (reviewReason && rewritten) await tellStaff('🔎 Product to check', `${shop.name} changed ${updated.name} ("${reviewReason}"). Customers see it after you approve it.`);
    if (imageUrl !== undefined) await handleImageReplacement(existingProduct.imageUrl, imageUrl);

    invalidateCache();
    res.json({ success: true, product: updated });
  } catch (err: any) {
    console.error('Error updating product:', err);
    res.status(500).json({ error: err.message || 'Failed to update product' });
  }
});

// DELETE /api/shops/:id/products/:productId - Delete product
router.delete('/:id/products/:productId', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const shop = await changeableShop(req, res, String(req.params.id));
    if (!shop) return;
    const product = await prisma.product.findUnique({ where: { id: String(req.params.productId) } });
    if (product?.shopId !== shop.id) {
      return res.status(404).json({ error: 'Product not found' });
    }

    await prisma.product.delete({ where: { id: product.id } });
    await deleteMultipleCloudflareImages([product.imageUrl]);
    invalidateCache();
    res.json({ success: true, message: 'Product deleted successfully' });
  } catch (err: any) {
    console.error('Error deleting product:', err);
    res.status(500).json({ error: err.message || 'Failed to delete product' });
  }
});

// DELETE /api/shops/:id - Delete a shop and all its products & Cloudflare images
router.delete('/:id', authenticateToken, async (req: AuthenticatedRequest, res) => {
  try {
    const shop = await changeableShop(req, res, String(req.params.id));
    if (!shop) return;
    // Otherwise the owner could open it again without the suspension.
    if (shop.status === SUSPENDED && !isAdmin(req.user)) return res.status(403).json({ error: 'This shop is suspended. Please contact us.' });
    if (await shopOpenOrders([shop.id])) return res.status(409).json({ error: 'This shop still has open orders. Deliver or cancel them first.' });
    const products = await prisma.product.findMany({ where: { shopId: shop.id }, select: { imageUrl: true } });

    await prisma.shop.delete({ where: { id: shop.id } });
    if (shop.ownerId && shop.ownerId !== req.user!.id) await endApproval(shop.ownerId, shop.name);
    await deleteMultipleCloudflareImages([shop.imageUrl, shop.foodLicencePhoto, pendingOf(shop)?.foodLicencePhoto, ...products.map((p) => p.imageUrl)]);

    invalidateCache();
    res.json({ success: true, message: 'Shop and all associated items deleted successfully' });
  } catch (err: any) {
    console.error('Error deleting shop:', err);
    res.status(500).json({ error: err.message || 'Failed to delete shop' });
  }
});

// GET /api/shops/products/:productId - Fetch single product with shop details
router.get('/products/:productId', async (req, res) => {
  try {
    const { productId } = req.params;
    const product = await prisma.product.findUnique({
      where: { id: String(productId) },
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            category: true,
            location: true,
            address: true,
            phone: true,
            email: true,
            rating: true,
            imageUrl: true,
            status: true,
            latitude: true,
            longitude: true,
            openingHours: true,
            isPaused: true,
            foodLicenceExpiry: true,
          },
        },
      },
    });

    if (!product || product.reviewReason || product.shop.status === SUSPENDED) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const shop = { ...withOpenState(product.shop), ...(getShopPhoneDisplayEnabled() ? {} : { phone: null }) };
    res.json({ ...forSale(product), shop });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch product details' });
  }
});

// GET /api/shops/:id - Fetch single shop details including products
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const shop = await prisma.shop.findUnique({
      where: { id: String(id) },
      include: {
        products: {
          where: { isActive: true },
          orderBy: { price: 'asc' },
        },
      },
    });

    if (!shop || shop.status === SUSPENDED) {
      return res.status(404).json({ error: 'Shop not found' });
    }

    // Deduplicate products by name
    const uniqueProducts: typeof shop.products = [];
    const seenProd = new Set<string>();
    for (const prod of shop.products) {
      const pKey = prod.name.trim().toLowerCase();
      if (!seenProd.has(pKey)) {
        seenProd.add(pKey);
        uniqueProducts.push(prod);
      }
    }

    const isPhoneDisplayAllowed = getShopPhoneDisplayEnabled();

    res.json({
      ...withOpenState(shop),
      products: uniqueProducts.map(forSale),
      phone: isPhoneDisplayAllowed ? shop.phone : null,
      showPhone: isPhoneDisplayAllowed,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch shop details' });
  }
});

// GET /api/shops/:id/products - Fetch products of a single shop with optional search
router.get('/:id/products', cacheResponse(60), async (req, res) => {
  try {
    const { id } = req.params;
    const { q } = req.query;

    let whereCondition: any = {
      shopId: String(id),
      shop: LISTED,
      isActive: true,
    };

    if (q && typeof q === 'string' && q.trim().length > 0) {
      const query = q.trim();
      whereCondition.OR = [
        { name: { contains: query, mode: 'insensitive' } },
        { description: { contains: query, mode: 'insensitive' } },
        { unit: { contains: query, mode: 'insensitive' } },
      ];
    }

    const products = await prisma.product.findMany({
      where: whereCondition,
      orderBy: { price: 'asc' },
    });

    res.json(products.map(forSale));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch products' });
  }
});

// PATCH /api/shops/:id/toggle-popular - Super Admin toggle for popular listing
router.patch('/:id/toggle-popular', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const shop = await prisma.shop.findUnique({ where: { id: String(id) } });
    if (!shop) return res.status(404).json({ error: 'Shop not found' });

    const updated = await prisma.shop.update({
      where: { id: String(id) },
      data: { isPopular: !shop.isPopular },
    });
    res.json({ success: true, shop: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update shop' });
  }
});

// PATCH /api/shops/:id/toggle-sponsored - Super Admin toggle for sponsored listing
router.patch('/:id/toggle-sponsored', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const shop = await prisma.shop.findUnique({ where: { id: String(id) } });
    if (!shop) return res.status(404).json({ error: 'Shop not found' });

    const nextVal = req.body.isSponsored !== undefined ? Boolean(req.body.isSponsored) : !shop.isSponsored;
    const updated = await prisma.shop.update({
      where: { id: String(id) },
      data: { isSponsored: nextVal, isPopular: nextVal },
    });

    invalidateCache();

    res.json({ success: true, shop: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update shop' });
  }
});

// PATCH /api/shops/:id/toggle-featured - Super Admin toggle for featured listing
router.patch('/:id/toggle-featured', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const shop = await prisma.shop.findUnique({ where: { id: String(id) } });
    if (!shop) return res.status(404).json({ error: 'Shop not found' });

    const updated = await prisma.shop.update({
      where: { id: String(id) },
      data: { isFeatured: !shop.isFeatured },
    });
    res.json({ success: true, shop: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update shop' });
  }
});

export default router;
