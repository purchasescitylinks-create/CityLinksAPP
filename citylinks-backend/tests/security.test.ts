/** Tries the attacks the routes must refuse, and the normal way next to each. Needs an empty local database. */
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import jwt from 'jsonwebtoken';

const secret = 'only-for-the-local-security-test';
const port = Number(process.env.TEST_PORT || 5055);
const host = new URL(process.env.DATABASE_URL || 'postgresql://none').hostname;
if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('DATABASE_URL must be a local test database');
// Set even when empty: a .env next to this must not send mails or touch real photos.
Object.assign(process.env, {
  JWT_SECRET: secret, PORT: String(port), WORKERS: process.env.WORKERS || '1', MY_EMAIL: '', MY_PASSWORD: '', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '',
  GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: '', APP_RETURN_URLS: 'https://shop.example.test', FIREBASE_SERVICE_ACCOUNT_KEY: '',
});

let prisma: typeof import('../src/lib/prisma').prisma;
let deduplicate: () => Promise<unknown>;
let link: () => Promise<unknown>;
const run = Date.now().toString(36);
const api = `http://127.0.0.1:${port}/api`;

async function call(token: string | null, method: string, path: string, body?: object, headers: Record<string, string> = {}) {
  const res = await fetch(api + path, {
    method, redirect: 'manual',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, location: res.headers.get('location') };
}
async function want(status: number, ...args: Parameters<typeof call>) {
  const res = await call(...args);
  assert.equal(res.status, status, `${args[1]} ${args[2]} answered ${res.status}: ${JSON.stringify(res.data).slice(0, 300)}`);
  return res.data;
}

interface Person { id: string; email: string; token: string; phone: string; name: string }
let n = 0;
async function person(name: string): Promise<Person> {
  const email = `${name}.${run}@example.test`.toLowerCase();
  // Asking for a staff role has to be ignored.
  await want(200, null, 'POST', '/auth/register', { email, password: 'Test-pass-123', role: 'SUPER_ADMIN' });
  const row = await prisma.user.findUniqueOrThrow({ where: { email } });
  assert.equal(row.role, 'CUSTOMER');
  const { token } = await want(200, null, 'POST', '/auth/verify-otp', { email, otp: row.otp! });
  const phone = `9${String(Date.now()).slice(-7)}${String(n++).padStart(2, '0')}`;
  await want(200, token, 'PUT', '/auth/profile', { fullName: `${name} ${run}`, phone });
  return { id: row.id, email, token, phone, name: `${name} ${run}` };
}
async function partner(name: string, role: string, serviceType = 'Grocery'): Promise<Person & { business: string }> {
  const p = await person(name);
  const business = `${name} Business ${run}`;
  const { joinRequest } = await want(201, p.token, 'POST', '/join-requests', {
    shopName: business, description: 'x', role, location: 'Haveri', phone: p.phone, email: p.email, serviceType,
    ...(role === 'TRANSPORT' ? { aadhaarNumber: '234123412346', drivingLicense: 'KA01', vehicles: [{ vehicleType: 'Car', modelName: 'Swift', plateNumber: `KA${n}`, ratePerKm: 10, baseFare: 20 }] } : {}),
  });
  await want(403, p.token, 'PATCH', `/join-requests/${joinRequest.id}/approve`);
  await want(200, admin.token, 'PATCH', `/join-requests/${joinRequest.id}/approve`);
  return { ...p, business };
}

let admin: Person, customer: Person, stranger: Person;
let shop: Awaited<ReturnType<typeof partner>>, rival: typeof shop, worker: typeof shop, studio: typeof shop, driver: typeof shop, driver2: typeof shop;
let shopId: string, productId: string;

before(async () => {
  ({ prisma } = await import('../src/lib/prisma'));
  await import('../src/server');
  ({ deduplicateDatabase: deduplicate } = await import('../src/services/deduplicationService'));
  ({ prepareDatabase: link } = await import('../src/services/ownership'));
  for (let i = 0; ; i++) {
    const up = await fetch(`${api}/health`).then((r) => r.ok, () => false);
    if (up) break;
    if (i > 100) throw new Error('The server did not start');
    await new Promise((r) => setTimeout(r, 200));
  }
  admin = await person('Admin');
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'SUPER_ADMIN' } });
  customer = await person('Customer');
  stranger = await person('Stranger');
  shop = await partner('Shop', 'MERCHANT');
  rival = await partner('Rival', 'MERCHANT');
  worker = await partner('Worker', 'MANUAL_SERVICE_PROVIDER', 'Plumbing');
  studio = await partner('Studio', 'DIGITAL_SERVICE_PROVIDER', 'Website Creation');
  driver = await partner('Driver', 'TRANSPORT');
  driver2 = await partner('Seconddriver', 'TRANSPORT');
  shopId = (await want(200, shop.token, 'GET', '/shops/my-shop')).shop.id;
  productId = (await want(201, shop.token, 'POST', '/shops/my-shop/products', { name: 'Rice', price: 60, stock: 1000 })).product.id;
});

test('nobody can give themselves a role', async () => {
  for (const role of ['SUPER_ADMIN', 'DEVELOPER']) await want(400, stranger.token, 'POST', '/auth/switch-role', { role });
  await want(403, stranger.token, 'POST', '/auth/switch-role', { role: 'MERCHANT' });
  await want(200, stranger.token, 'PUT', '/auth/profile', { role: 'SUPER_ADMIN', address: 'x' });
  assert.equal((await want(200, stranger.token, 'GET', '/auth/profile')).role, 'CUSTOMER');
  // The approved role can be left and taken up again.
  await want(200, shop.token, 'POST', '/auth/switch-role', { role: 'CUSTOMER' });
  await want(200, shop.token, 'POST', '/auth/switch-role', { role: 'MERCHANT' });
});

test('forged tokens are refused and the role comes from the database', async () => {
  for (const key of ['supersecretjwtkey', 'x']) await want(403, jwt.sign({ id: admin.id, role: 'SUPER_ADMIN' }, key), 'GET', '/admin/gui-analytics');
  const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ id: admin.id })).toString('base64url')}.`;
  await want(403, none, 'GET', '/admin/gui-analytics');
  // Tokens of the phone app that is out now carry a role and never expire: they still work, their role does not count.
  const old = jwt.sign({ id: stranger.id, role: 'SUPER_ADMIN' }, secret);
  await want(200, old, 'GET', '/auth/profile');
  await want(403, old, 'GET', '/admin/gui-analytics');
});

test('Google sign-in takes no unproven identity and returns only to known addresses', async () => {
  await want(401, null, 'POST', '/auth/google', { user: { email: admin.email } });
  await want(401, null, 'POST', '/auth/google', { idToken: jwt.sign({ email: admin.email, sub: '1' }, 'x') });
  await want(404, null, 'POST', '/auth/google/select-account', { email: admin.email });
  const start = (uri: string) => call(null, 'GET', `/auth/google/start?redirect_uri=${encodeURIComponent(uri)}`);
  for (const bad of ['https://evil.example', 'https://shop.example.test.evil.example/x', 'https://shop.example.test@evil.example/', 'javascript://x', 'citylinksapp://x"><script>']) {
    assert.equal((await start(bad)).status, 400, bad);
    const state = Buffer.from(JSON.stringify({ redirect_uri: bad })).toString('base64url');
    await want(400, null, 'GET', `/auth/google/callback?error=x&state=${state}`);
  }
  for (const good of ['citylinksapp://oauthredirect', 'citylinksapp:///oauthredirect', 'https://shop.example.test/auth/google/abc']) {
    assert.equal((await start(good)).status, 302, good);
  }
});

test('codes and passwords cannot be guessed without end', async () => {
  const p = await person('Guess');
  await want(200, null, 'POST', '/auth/forgot-password', { email: p.email });
  const { otp } = await prisma.user.findUniqueOrThrow({ where: { id: p.id } });
  for (let i = 0; i < 8; i++) await want(400, null, 'POST', '/auth/verify-reset-otp', { email: p.email, otp: otp === '10000' ? '10001' : '10000' });
  await want(429, null, 'POST', '/auth/reset-password', { email: p.email, otp: otp!, password: 'Stolen-pass-1' });
  for (let i = 0; i < 10; i++) await want(401, null, 'POST', '/auth/login', { email: p.email, password: 'nope' });
  await want(429, null, 'POST', '/auth/login', { email: p.email, password: 'nope' });
  for (let i = 0; i < 4; i++) await call(null, 'POST', '/auth/forgot-password', { email: p.email });
  await want(429, null, 'POST', '/auth/forgot-password', { email: p.email });
});

test('a new password ends the old sign-ins', async () => {
  const p = await person('Reset');
  await new Promise((r) => setTimeout(r, 1100));
  await want(200, null, 'POST', '/auth/forgot-password', { email: p.email });
  const { otp } = await prisma.user.findUniqueOrThrow({ where: { id: p.id } });
  const { token } = await want(200, null, 'POST', '/auth/reset-password', { email: p.email, otp: otp!, password: 'Other-pass-123' });
  await want(403, p.token, 'GET', '/auth/profile');
  await want(200, token, 'GET', '/auth/profile');
  await want(200, token, 'DELETE', '/auth/account');
  await want(403, token, 'GET', '/auth/profile');
});

test('staff pages answer only staff', async () => {
  const staff: [string, string, object?][] = [
    ['GET', '/admin/gui-analytics'], ['PUT', '/admin/phone-settings', { showShopPhone: true }], ['POST', '/admin/app-release', { updateUrl: 'https://evil.example/a.apk' }],
    ['GET', '/admin/payment-gateway-config'], ['POST', '/admin/payment-gateway-config', { appId: 'a', secretKey: 'b' }],
    ['GET', '/join-requests'], ['POST', '/notifications/admin/send', { title: 'x', message: 'y' }], ['GET', '/notifications/test-firebase'],
    ['POST', '/marketplace/cleanup-duplicates'], ['POST', '/shops/categories', { name: 'x' }], ['PATCH', `/shops/${shopId}/toggle-sponsored`],
    ['PATCH', `/shops/${shopId}/toggle-featured`], ['PATCH', `/shops/${shopId}/toggle-popular`],
  ];
  for (const [method, path, body] of staff) {
    await want(401, null, method, path, body);
    await want(403, shop.token, method, path, body);
  }
  await want(404, null, 'GET', '/users');
  await want(200, admin.token, 'GET', '/admin/gui-analytics');
  assert.ok((await want(200, admin.token, 'GET', '/join-requests')).length >= 6);
});

test('a shop can only be changed by its owner', async () => {
  const product = { name: 'Hacked', price: 1 };
  for (const [token, status] of [[null, 401], [stranger.token, 403], [rival.token, 403]] as const) {
    await want(status, token, 'PUT', '/shops/my-shop', { id: shopId, name: 'Hacked' });
    await want(status, token, 'POST', `/shops/${shopId}/products`, product);
    await want(status, token, 'PUT', `/shops/${shopId}/products/${productId}`, product);
    await want(status, token, 'DELETE', `/shops/${shopId}/products/${productId}`);
    await want(status, token, 'DELETE', `/shops/${shopId}`);
  }
  // Through the own shop to a foreign product
  await want(404, rival.token, 'PUT', `/shops/my-shop/products/${productId}`, product);
  await want(404, rival.token, 'DELETE', `/shops/my-shop/products/${productId}`);
  const rivalShop = (await want(200, rival.token, 'GET', '/shops/my-shop')).shop;
  await want(409, rival.token, 'PUT', '/shops/my-shop', { id: rivalShop.id, name: shop.business.toUpperCase() });
  // Someone with the shop's phone number in the profile
  await want(200, stranger.token, 'PUT', '/auth/profile', { phone: shop.phone, fullName: shop.name });
  await want(404, stranger.token, 'GET', '/shops/my-shop');
  await want(200, shop.token, 'PUT', '/shops/my-shop', { id: shopId, name: shop.business, address: 'New Road' });
  await want(200, shop.token, 'PUT', `/shops/${shopId}/products/${productId}`, { price: 61 });
  await want(200, admin.token, 'PATCH', `/shops/${shopId}/toggle-sponsored`, { isSponsored: true });
});

test('services and offers can only be changed by their owner', async () => {
  const service = { title: 'Fix taps', category: 'Plumbing', providerName: worker.business };
  await want(401, null, 'POST', '/services', service);
  await want(403, stranger.token, 'POST', '/services', service);
  await want(403, shop.token, 'POST', '/services', service);
  const own = (await want(201, worker.token, 'POST', '/services', service)).service;
  assert.ok(!('ownerId' in own));
  await want(409, worker.token, 'POST', '/services', { ...service, providerName: studio.business });
  const digital = { name: studio.business, serviceType: 'Website Creation' };
  await want(403, worker.token, 'POST', '/marketplace/digital-providers', digital);
  const site = (await want(201, studio.token, 'POST', '/marketplace/digital-providers', digital)).provider;
  const deal = { title: `Sale ${run}`, discount: '10%', category: 'Food', merchantName: shop.business };
  await want(403, stranger.token, 'POST', '/deals', deal);
  await want(409, rival.token, 'POST', '/deals', deal);
  const offer = (await want(201, shop.token, 'POST', '/deals', deal)).deal;
  for (const [path, toggle] of [[`/services/${own.id}`, 'availability'], [`/marketplace/digital-providers/${site.id}`, 'availability'], [`/deals/${offer.id}`, 'toggle']]) {
    for (const [token, status] of [[null, 401], [rival.token, 403]] as const) {
      await want(status, token, 'PUT', path, { title: 'x' });
      await want(status, token, 'PATCH', `${path}/${toggle}`, {});
      await want(status, token, 'DELETE', path);
    }
  }
  const changed = await want(200, worker.token, 'PUT', `/services/${own.id}`, { title: 'Fix pipes', isFeatured: true, rating: 1 });
  assert.deepEqual([changed.title, changed.isFeatured, changed.rating], ['Fix pipes', false, 4.9]);
  await want(200, studio.token, 'PATCH', `/marketplace/digital-providers/${site.id}/availability`, { isAvailable: false });
  await want(200, shop.token, 'DELETE', `/deals/${offer.id}`);
  await want(200, admin.token, 'DELETE', `/services/${own.id}`);
});

test('orders cost what the shop says and only the shop and the customer handle them', async () => {
  const cheap = {
    shopId, items: [{ productId, quantity: 2, price: 0.01, itemTotal: 0.02 }], subtotal: 0.02, deliveryFee: -5, totalAmount: 1,
    paymentMethod: 'UPI', paymentStatus: 'PAID', transactionRef: 'WEB-1',
  };
  await want(401, null, 'POST', '/orders', cheap);
  const { order } = await want(201, customer.token, 'POST', '/orders', cheap);
  assert.equal(order.totalAmount, 61 * 2 + 25);
  assert.deepEqual([order.paymentStatus, order.transactionRef], ['PENDING', 'WEB-1']);
  for (const quantity of [-1, 0, 1.5, 'x']) await want(400, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity }] });
  await want(404, customer.token, 'POST', '/orders/verify-payment', cheap);

  await want(401, null, 'GET', `/orders/shop/${shopId}`);
  assert.equal((await want(200, rival.token, 'GET', `/orders/shop/${shopId}`)).orders.length, 0);
  assert.equal((await want(200, customer.token, 'GET', `/orders/shop/${shopId}`)).orders[0].otp, order.otp);
  assert.equal((await want(200, customer.token, 'GET', '/orders/my-orders')).orders[0].otp, order.otp);
  const seen = (await want(200, shop.token, 'GET', '/orders/shop/my-shop')).orders[0];
  assert.equal(seen.id, order.id);
  assert.ok(!('otp' in seen));

  await want(401, null, 'PATCH', `/orders/${order.id}/dispatch`);
  await want(403, rival.token, 'PATCH', `/orders/${order.id}/dispatch`);
  await want(403, customer.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  await want(404, customer.token, 'PATCH', `/orders/${order.id}/receive`);
  await want(200, shop.token, 'PATCH', `/orders/${order.id}/dispatch`);
  await want(404, shop.token, 'PATCH', `/orders/${order.id}/receive`);
  const wrong = order.otp === '1000' ? '1001' : '1000';
  for (let i = 0; i < 7; i++) await want(400, shop.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: wrong });
  await want(200, shop.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  await want(409, shop.token, 'PATCH', `/orders/${order.id}/dispatch`);

  const second = (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 4 }] })).order;
  assert.equal(second.totalAmount, 244); // free delivery above 200
  for (let i = 0; i < 8; i++) await want(400, shop.token, 'POST', `/orders/${second.id}/verify-otp`, { otp: second.otp === '1000' ? '1001' : '1000' });
  await want(429, shop.token, 'POST', `/orders/${second.id}/verify-otp`, { otp: second.otp });
  await want(200, shop.token, 'PATCH', `/orders/${second.id}/dispatch`);
  await want(200, customer.token, 'PATCH', `/orders/${second.id}/receive`);
});

test('a packed order goes to a delivery partner, who gets the address only with the code of the shop', async () => {
  const wrong = (code: string) => (code === '1000' ? '1001' : '1000');
  const place = async (more: object = {}) =>
    (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'Secret Street 7' }, ...more })).order;
  const seenBy = async (who: Person, path: string, id: string) => (await want(200, who.token, 'GET', path)).orders.find((o: any) => o.id === id);
  const inShop = (id: string) => seenBy(shop, '/orders/shop/my-shop', id);
  const carriedBy = (who: Person, id: string) => seenBy(who, '/orders/deliveries', id);
  const pack = async (id: string) => {
    await want(200, shop.token, 'PATCH', `/orders/${id}/accept`);
    await want(200, shop.token, 'PATCH', `/orders/${id}/ready`);
    return inShop(id);
  };
  const lastNotice = async (who: Person) => (await prisma.notification.findFirstOrThrow({ where: { userId: who.id }, orderBy: { createdAt: 'desc' } }));
  const online = (who: Person, isAvailable: boolean) => want(200, who.token, 'POST', '/transport/driver/toggle-online', { isAvailable });
  await prisma.rideBooking.updateMany({ where: { status: { in: ['REQUESTED', 'ACCEPTED', 'ONGOING', 'DESTINATION_REACHED'] } }, data: { status: 'CANCELLED' } });
  await prisma.order.updateMany({ where: { orderStatus: { in: ['READY', 'DISPATCHED'] } }, data: { orderStatus: 'CANCELLED' } });
  await prisma.transportProvider.updateMany({ where: { userId: { not: null, notIn: [driver.id, driver2.id] } }, data: { isAvailable: false } }); // of earlier runs
  await online(driver, true);
  await online(driver2, false);

  // Only the shop, only in this order
  const order = await place();
  assert.match((await lastNotice(shop)).title, /accept and pack/);
  const targetOf = async (who: Person) => (await want(200, who.token, 'GET', '/notifications')).notifications[0].target;
  assert.deepEqual([await targetOf(shop), await targetOf(customer)], ['/received-orders', '/orders']);
  for (const move of ['accept', 'ready', 'dispatch']) {
    await want(403, rival.token, 'PATCH', `/orders/${order.id}/${move}`);
    await want(403, customer.token, 'PATCH', `/orders/${order.id}/${move}`);
  }
  await want(409, shop.token, 'PATCH', `/orders/${order.id}/ready`);
  const packed = await pack(order.id);
  await want(409, shop.token, 'PATCH', `/orders/${order.id}/accept`);

  // The first driver is told, without the code
  assert.deepEqual([packed.orderStatus, packed.driverName], ['READY', driver.business]);
  assert.match(packed.pickupOtp, /^\d{4}$/);
  const notice = await lastNotice(driver);
  assert.match(notice.title, /New delivery/);
  assert.ok(!notice.message.includes(packed.pickupOtp) && !notice.message.includes('Secret Street'));
  const mine = await seenBy(customer, '/orders/my-orders', order.id);
  assert.ok(!('pickupOtp' in mine) && !('phone' in mine.shop));
  const before = JSON.stringify(await carriedBy(driver, order.id));
  assert.ok(!/Secret Street|pickupOtp|"otp"/.test(before) && !before.includes(customer.phone), before);
  assert.ok(!(await want(200, null, 'GET', '/transport/live-vehicles')).some((d: any) => d.name === driver.business));

  // Given back: the next free driver gets it, and never the same one again
  await want(404, driver2.token, 'PATCH', `/orders/${order.id}/release`);
  await online(driver2, true);
  await want(200, driver.token, 'PATCH', `/orders/${order.id}/release`);
  assert.equal((await inShop(order.id)).driverName, driver2.business);
  await want(404, driver.token, 'POST', `/orders/${order.id}/verify-pickup`, { otp: packed.pickupOtp });
  await want(400, driver2.token, 'POST', `/orders/${order.id}/verify-pickup`, { otp: wrong(packed.pickupOtp) });
  await want(409, driver2.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  await want(409, shop.token, 'PATCH', `/orders/${order.id}/dispatch`);
  const taken = (await want(200, driver2.token, 'POST', `/orders/${order.id}/verify-pickup`, { otp: packed.pickupOtp })).order;
  assert.deepEqual([taken.orderStatus, taken.userAddress, taken.userPhone], ['DISPATCHED', 'Secret Street 7', customer.phone]);
  assert.match((await lastNotice(customer)).title, /picked up/);
  await want(409, driver2.token, 'PATCH', `/orders/${order.id}/release`);
  await want(409, shop.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  await want(400, driver2.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: wrong(order.otp) });
  await want(200, driver2.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  const done = await inShop(order.id);
  assert.deepEqual([done.orderStatus, done.paymentStatus], ['DELIVERED', 'PAID']);
  assert.equal((await carriedBy(driver2, order.id)).userAddress, null);

  // The customer rates both, once each
  const rate = (target: string, rating: unknown, feedback?: string) => ['POST', `/orders/${order.id}/rate`, { target, rating, feedback }] as const;
  for (const bad of [0, 6, 2.5, null]) await want(400, customer.token, ...rate('SHOP', bad));
  await want(404, stranger.token, ...rate('SHOP', 1));
  await want(404, shop.token, ...rate('SHOP', 5));
  await want(200, customer.token, ...rate('SHOP', 2, 'Late'));
  await want(200, customer.token, ...rate('DRIVER', 3, 'Kind'));
  await want(409, customer.token, ...rate('SHOP', 5));
  const rated = await prisma.shop.findUniqueOrThrow({ where: { id: shopId } });
  assert.deepEqual([rated.rating, rated.reviewCount], [2, 1]);
  const driverStars = async (who: Person) => (await want(200, who.token, 'GET', '/transport/driver/me')).driver.rating;
  assert.equal(await driverStars(driver2), 3);
  const [byShop, byDriver] = [await inShop(order.id), await carriedBy(driver2, order.id)];
  assert.deepEqual([byShop.shopRating, byShop.shopFeedback, 'driverRating' in byShop], [2, 'Late', false]);
  assert.deepEqual([byDriver.driverRating, byDriver.driverFeedback, 'shopRating' in byDriver], [3, 'Kind', false]);

  // Many at once: one order for each driver, the others wait until a driver is free
  const several = await Promise.all([place(), place(), place()]);
  const states = await Promise.all(several.map((o) => pack(o.id)));
  const now = await Promise.all(states.map((o) => inShop(o.id)));
  assert.deepEqual(now.map((o) => o.driverName).filter(Boolean).sort(), [driver.business, driver2.business].sort());
  assert.equal(new Set(now.map((o) => o.pickupOtp)).size, 3);
  const waiting = now.find((o) => !o.driverName);
  const first = now.find((o) => o.driverName === driver.business);
  await want(200, driver.token, 'POST', `/orders/${first.id}/verify-pickup`, { otp: first.pickupOtp });
  await want(200, customer.token, 'PATCH', `/orders/${first.id}/receive`);
  for (let i = 0; i < 50 && !(await inShop(waiting.id)).driverName; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await inShop(waiting.id)).driverName, driver.business);
  // The shop asks for another driver; without one it can deliver by itself
  await want(200, shop.token, 'PATCH', `/orders/${waiting.id}/release`);
  assert.equal((await inShop(waiting.id)).driverName, null);
  await want(200, shop.token, 'PATCH', `/orders/${waiting.id}/dispatch`);
  await want(200, shop.token, 'POST', `/orders/${waiting.id}/verify-otp`, { otp: several.find((o) => o.id === waiting.id).otp });
});

test('an order the customer collects has no delivery fee and gets no driver', async () => {
  const { order } = await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], deliveryMode: 'PICKUP' });
  assert.deepEqual([order.deliveryFee, order.totalAmount], [0, 61]);
  await want(200, shop.token, 'PATCH', `/orders/${order.id}/accept`);
  await want(200, shop.token, 'PATCH', `/orders/${order.id}/ready`);
  const seen = (await want(200, shop.token, 'GET', '/orders/shop/my-shop')).orders.find((o: any) => o.id === order.id);
  assert.deepEqual([seen.orderStatus, seen.driverId, seen.pickupOtp], ['READY', null, null]);
  await want(409, shop.token, 'PATCH', `/orders/${order.id}/dispatch`);
  await want(409, customer.token, 'POST', `/orders/${order.id}/rate`, { target: 'SHOP', rating: 5 });
  await want(200, shop.token, 'POST', `/orders/${order.id}/verify-otp`, { otp: order.otp });
  await want(409, customer.token, 'POST', `/orders/${order.id}/rate`, { target: 'DRIVER', rating: 5 });
  await want(200, customer.token, 'POST', `/orders/${order.id}/rate`, { target: 'SHOP', rating: 5 });
  assert.equal((await prisma.shop.findUniqueOrThrow({ where: { id: shopId } })).rating, 3.5); // 2 and 5
  assert.match((await prisma.notification.findFirstOrThrow({ where: { userId: customer.id }, orderBy: { createdAt: 'desc' } })).title, /picked up/);
});

test('a cart belongs to one person', async () => {
  const { item } = await want(201, customer.token, 'POST', '/cart/items', { productId, quantity: 2 });
  await want(404, stranger.token, 'PATCH', `/cart/items/${item.id}`, { quantity: 9 });
  await want(200, stranger.token, 'DELETE', `/cart/items/${item.id}`);
  assert.equal((await want(200, customer.token, 'GET', '/cart')).totalCount, 2);
  await want(400, customer.token, 'POST', '/cart/items', { productId, quantity: 0.5 });
  await want(200, customer.token, 'PATCH', `/cart/items/${item.id}`, { quantity: 3 });
  await want(200, customer.token, 'DELETE', `/cart/items/${item.id}`);
  assert.equal((await want(200, customer.token, 'GET', '/cart')).totalCount, 0);
});

test('driver papers stay private and only the driver changes the profile', async () => {
  const { driver: me, vehicles } = await want(200, driver.token, 'GET', '/transport/driver/me');
  for (const path of ['/transport', '/transport/live-vehicles']) {
    const list = await want(200, null, 'GET', path);
    assert.ok(list.some((d: any) => d.id === me.id), path);
    for (const d of list) for (const key of ['aadhaarNumber', 'aadhaarPhoto', 'drivingLicense', 'drivingLicensePhoto', 'emergencyPhone', 'userId']) assert.ok(!(key in d), `${path} shows ${key}`);
  }
  await want(401, null, 'GET', '/transport/driver/me');
  await want(404, stranger.token, 'GET', `/transport/driver/me?phone=${driver.phone}`);
  assert.equal((await want(200, stranger.token, 'GET', `/transport/driver/vehicles?driverId=${me.id}`)).vehicles.length, 0);
  assert.equal((await want(200, stranger.token, 'GET', `/transport/driver/trips?driverId=${me.id}`)).trips.length, 0);
  await want(403, stranger.token, 'POST', '/transport/driver/register', { name: 'x', phone: '1', plateNumber: 'x' });
  await want(403, driver2.token, 'PATCH', `/transport/driver/${me.id}/rate`, { ratePerKm: 1 });
  await want(404, stranger.token, 'PUT', '/transport/driver/profile', { driverId: me.id, name: 'Hacked' });
  await want(200, driver2.token, 'PUT', '/transport/driver/profile', { driverId: me.id, experienceYears: 9 });
  await want(400, stranger.token, 'POST', '/transport/driver/toggle-online', { driverId: me.id, isAvailable: false });
  await want(404, driver2.token, 'PUT', `/transport/driver/vehicles/${vehicles[0].id}`, { ratePerKm: 1 });
  await want(404, driver2.token, 'PUT', `/transport/driver/vehicles/${vehicles[0].id}/set-active`);
  await want(404, driver2.token, 'DELETE', `/transport/driver/vehicles/${vehicles[0].id}`);
  const again = (await want(200, driver.token, 'GET', '/transport/driver/me')).driver;
  assert.deepEqual([again.name, again.experienceYears, again.userId], [me.name, me.experienceYears, driver.id]);
  await want(200, driver.token, 'PUT', `/transport/driver/vehicles/${vehicles[0].id}`, { ratePerKm: 12 });
});

test('a ride belongs to its passenger and its driver', async () => {
  const driverId = (await want(200, driver.token, 'GET', '/transport/driver/me')).driver.id;
  const request = { driverId, distanceKm: 5, pickupAddress: 'A', destinationAddress: 'B', userPhone: customer.phone, userId: stranger.id };
  await want(401, null, 'POST', '/transport/book', request);
  const { booking } = await want(200, customer.token, 'POST', '/transport/book', request);
  assert.equal(booking.otp, null);
  const ride = `/transport/bookings/${booking.id}`;
  await want(200, stranger.token, 'PUT', '/auth/profile', { phone: customer.phone });
  assert.equal((await want(200, stranger.token, 'GET', `/transport/my-rides?phone=${customer.phone}`)).rides.length, 0);
  for (const [token, status] of [[null, 401], [stranger.token, 404], [driver2.token, 404]] as const) {
    await want(status, token, 'GET', ride);
    await want(status, token, 'GET', `${ride}/messages`);
    await want(status, token, 'POST', `${ride}/messages`, { text: 'x', senderRole: 'DRIVER' });
    for (const step of ['accept', 'decline', 'cancel', 'reach-destination', 'complete']) await want(status, token, 'POST', `${ride}/${step}`, {});
    await want(status, token, 'POST', `${ride}/verify-otp`, { otp: '1234' });
  }
  await want(403, customer.token, 'POST', `${ride}/accept`);
  await want(400, customer.token, 'PATCH', `${ride}/status`, { status: 'ONGOING' });
  await want(400, driver.token, 'POST', `${ride}/complete`);
  const accepted = (await want(200, driver.token, 'POST', `${ride}/accept`)).booking;
  assert.equal(accepted.otp, null);
  const { otp } = await want(200, customer.token, 'GET', ride);
  assert.match(otp, /^\d{4}$/);
  const me = await want(200, driver.token, 'GET', '/transport/driver/me');
  const trips = await want(200, driver.token, 'GET', '/transport/driver/trips');
  assert.deepEqual([me.activeTrip.id, me.activeTrip.otp, trips.trips[0].otp, (await want(200, driver.token, 'GET', ride)).otp], [booking.id, null, null, null]);
  // The side of a message comes from the ride, not from the sender.
  assert.equal((await want(200, customer.token, 'POST', `${ride}/messages`, { text: 'hi', senderRole: 'DRIVER', senderName: 'Boss' })).message.senderRole, 'PASSENGER');
  await want(200, driver.token, 'POST', `${ride}/messages`, { text: 'hello' });
  await want(400, driver.token, 'POST', `${ride}/verify-otp`, { otp: otp === '1000' ? '1001' : '1000' });
  await want(200, driver.token, 'POST', `${ride}/verify-otp`, { otp });
  await want(400, customer.token, 'POST', `${ride}/cancel`);
  await want(200, driver.token, 'POST', `${ride}/reach-destination`);
  await want(200, driver.token, 'POST', `${ride}/complete`, { rating: 5 });
  assert.equal((await want(200, customer.token, 'GET', ride)).rating, null);
  await want(400, customer.token, 'POST', `${ride}/complete`, { rating: 9 });
  await want(200, customer.token, 'POST', `${ride}/complete`, { rating: 4 });
  assert.equal((await want(200, customer.token, 'PATCH', `${ride}/status`, { rating: 3, feedback: 'ok' })).booking.rating, 3);
  assert.equal((await want(200, driver.token, 'GET', '/transport/driver/me')).driver.rating, 3); // rides count for the driver

  const next = (await want(200, customer.token, 'POST', '/transport/book', request)).booking;
  await want(200, driver.token, 'POST', `/transport/bookings/${next.id}/accept`);
  const code = (await prisma.rideBooking.findUniqueOrThrow({ where: { id: next.id } })).otp!;
  for (let i = 0; i < 8; i++) await want(400, driver.token, 'POST', `/transport/bookings/${next.id}/verify-otp`, { otp: code === '1000' ? '1001' : '1000' });
  await want(429, driver.token, 'POST', `/transport/bookings/${next.id}/verify-otp`, { otp: code });
  await want(200, customer.token, 'POST', `/transport/bookings/${next.id}/cancel`);
});

test('the unread number matches the list', async () => {
  const who = await person('Bell');
  const add = (type: string, more: object = {}) => prisma.notification.create({ data: { title: 'Bell', message: 'x', type, userId: who.id, ...more } });
  const numbers = async () => {
    const list = (await want(200, who.token, 'GET', '/notifications')).notifications.filter((x: any) => !x.isRead);
    const [all, web] = [await want(200, who.token, 'GET', '/notifications/unread-count'), await want(200, who.token, 'GET', '/notifications/unread-count?without=app_update')];
    assert.deepEqual([all.unreadCount, web.unreadCount], [list.length, list.filter((x: any) => x.type !== 'app_update').length]);
    return web.unreadCount;
  };
  const start = await numbers();
  await add('order', { expiresAt: new Date(Date.now() - 1000) });
  // Asked before the list, which deletes what has expired
  assert.equal((await want(200, who.token, 'GET', '/notifications/unread-count?without=app_update')).unreadCount, start);
  const mine = await add('order');
  const [release, forAll, forShops] = [await add('app_update', { userId: null }), await add('dept:ALL', { userId: null }), await add('dept:MERCHANT', { userId: null })];
  assert.equal(await numbers(), start + 2);
  await want(200, who.token, 'PATCH', `/notifications/${mine.id}/read`);
  assert.equal(await numbers(), start + 1);
  await want(200, who.token, 'DELETE', `/notifications/${forAll.id}`);
  assert.equal(await numbers(), start);
  await prisma.notification.deleteMany({ where: { id: { in: [release.id, forAll.id, forShops.id] } } });
});

test('notifications and photos', async () => {
  const theirs = await prisma.notification.findFirstOrThrow({ where: { userId: customer.id } });
  await want(404, stranger.token, 'PATCH', `/notifications/${theirs.id}/read`);
  await want(404, null, 'PATCH', `/notifications/${theirs.id}/read`);
  await want(200, customer.token, 'PATCH', `/notifications/${theirs.id}/read`);
  await want(401, null, 'POST', '/notifications/test-push', { title: 'x' });
  await want(401, null, 'POST', '/upload', { image: 'x' });
  await want(401, null, 'DELETE', '/upload', { url: 'x' });
  const { imageInUse } = await import('../src/utils/cloudflareImages');
  const id = `picture-${run}`;
  await prisma.shop.update({ where: { id: shopId }, data: { imageUrl: `https://imagedelivery.net/abc/${id}/public` } });
  assert.equal(await imageInUse(id), true);
  assert.equal(await imageInUse(`${id}-other`), false);
});

test('clean-up at the start keeps shops of two owners apart', async () => {
  const rivalShop = (await want(200, rival.token, 'GET', '/shops/my-shop')).shop;
  await prisma.shop.update({ where: { id: rivalShop.id }, data: { name: shop.business } });
  await deduplicate();
  assert.equal(await prisma.shop.count({ where: { id: { in: [shopId, rivalShop.id] } } }), 2);
  await prisma.shop.update({ where: { id: rivalShop.id }, data: { name: rival.business } });
});

test('records from before the owner column get their owner, others get none', async () => {
  await prisma.shop.update({ where: { id: shopId }, data: { ownerId: null } });
  const loose = await prisma.shop.create({ data: { name: `Loose ${run}`, location: 'x', phone: '0', email: null } });
  const offer = await prisma.deal.create({ data: { title: 'Old', discount: '1%', category: 'x', merchantName: shop.business } });
  await prisma.$executeRawUnsafe(`DELETE FROM "SystemSetting" WHERE "key" = 'OWNERS_LINKED'`);
  await link();
  const owner = async (id: string) => (await prisma.shop.findUniqueOrThrow({ where: { id }, select: { ownerId: true } })).ownerId;
  assert.deepEqual([await owner(shopId), await owner(loose.id)], [shop.id, null]);
  assert.equal((await prisma.deal.findUniqueOrThrow({ where: { id: offer.id }, select: { ownerId: true } })).ownerId, shop.id);
});

test('an accepted order holds the stock, and it goes down when the parcel leaves the shop', async () => {
  const tea = (await want(201, shop.token, 'POST', '/shops/my-shop/products', { name: `Tea ${run}`, price: 10, stock: 5 })).product.id;
  const order = async (quantity: number, more = {}) =>
    (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId: tea, quantity }], userLocation: { address: 'A' }, ...more })).order;
  const act = (status: number, id: string, move: string) => want(status, shop.token, 'PATCH', `/orders/${id}/${move}`);
  const stock = async () => {
    const own = (await want(200, shop.token, 'GET', '/shops/my-shop')).shop.products.find((p: any) => p.id === tea);
    const seen = await want(200, null, 'GET', `/shops/products/${tea}`);
    assert.ok(!('heldStock' in seen));
    return [own.stock, own.heldStock, seen.stock];
  };

  const [first, second, third] = [await order(3), await order(3), await order(2, { deliveryMode: 'PICKUP' })];
  assert.deepEqual(await stock(), [5, 0, 5]); // only placed
  // Two orders for more than there is, accepted at once: one gets it
  const both = await Promise.all([first, second].map((o) => call(shop.token, 'PATCH', `/orders/${o.id}/accept`)));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const [won, lost] = both[0].status === 200 ? [first, second] : [second, first];
  assert.match(both.find((r) => r.status === 409)!.data.error, /only 2 are free/);
  assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: lost.id } })).orderStatus, 'PLACED');
  assert.deepEqual(await stock(), [5, 3, 2]);
  await want(409, customer.token, 'POST', '/orders', { shopId, items: [{ productId: tea, quantity: 3 }] });

  // Leaves with the delivery partner: that is what lowers the stock, and the delivery does not lower it again
  await prisma.transportProvider.updateMany({ data: { isAvailable: false } });
  await want(200, driver.token, 'POST', '/transport/driver/toggle-online', { isAvailable: true });
  await act(200, won.id, 'ready');
  assert.deepEqual(await stock(), [5, 3, 2]);
  const { pickupOtp, driverId } = await prisma.order.findUniqueOrThrow({ where: { id: won.id }, omit: { pickupOtp: false } });
  assert.ok(driverId);
  await want(200, driver.token, 'POST', `/orders/${won.id}/verify-pickup`, { otp: pickupOtp });
  assert.deepEqual(await stock(), [2, 0, 2]);
  await want(200, driver.token, 'POST', `/orders/${won.id}/verify-otp`, { otp: won.otp });
  assert.deepEqual(await stock(), [2, 0, 2]);

  // Leaves with the customer
  await act(200, third.id, 'accept');
  assert.deepEqual(await stock(), [2, 2, 0]);
  await act(200, third.id, 'ready');
  await want(200, shop.token, 'POST', `/orders/${third.id}/verify-otp`, { otp: third.otp });
  assert.deepEqual(await stock(), [0, 0, 0]);

  // Sent out by the shop without accepting it first, as the phone app does
  await want(200, shop.token, 'PUT', `/shops/my-shop/products/${tea}`, { stock: 4 });
  await act(200, lost.id, 'dispatch');
  assert.deepEqual(await stock(), [1, 0, 1]);
});

test('an order the shop does not accept within 5 minutes is cancelled', async () => {
  const { cancelUnaccepted } = await import('../src/services/deliveries');
  const place = async (minutesAgo: number) => {
    const { id } = (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A' } })).order;
    await prisma.order.update({ where: { id }, data: { createdAt: new Date(Date.now() - minutesAgo * 60_000) } });
    return id as string;
  };
  const stateOf = async (id: string) => (await prisma.order.findUniqueOrThrow({ where: { id } })).orderStatus;
  const notices = (who: Person, id: string, title: string) => prisma.notification.count({ where: { userId: who.id, message: { contains: id }, title: { contains: title } } });

  const [late, inTime, accepted, ancient] = [await place(4), await place(4), await place(4), await place(25 * 60)];
  await want(200, shop.token, 'PATCH', `/orders/${accepted}/accept`);
  const older = { createdAt: new Date(Date.now() - 6 * 60_000) };
  await prisma.order.updateMany({ where: { id: { in: [late, accepted] } }, data: older });
  assert.equal(await notices(shop, late, 'New order'), 1);
  await Promise.all([cancelUnaccepted(), cancelUnaccepted()]);

  assert.deepEqual([await stateOf(late), await stateOf(inTime), await stateOf(accepted), await stateOf(ancient)], ['CANCELLED', 'PLACED', 'CONFIRMED', 'PLACED']);
  assert.deepEqual([await notices(shop, late, 'New order'), await notices(shop, inTime, 'New order')], [0, 1]);
  assert.deepEqual([await notices(customer, late, 'Order cancelled'), await notices(customer, inTime, 'Order cancelled')], [1, 0]);
  await want(409, shop.token, 'PATCH', `/orders/${late}/accept`);
  await want(409, shop.token, 'PATCH', `/orders/${late}/dispatch`);
});

test('approving never takes a shop from its owner', async () => {
  const copy = await prisma.joinRequest.create({
    data: { userId: stranger.id, shopName: shop.business, description: 'x', role: 'MERCHANT', location: 'x', phone: '1', email: stranger.email },
  });
  await want(409, admin.token, 'PATCH', `/join-requests/${copy.id}/approve`);
  await want(403, rival.token, 'DELETE', `/join-requests/${copy.id}`);
  await want(200, stranger.token, 'DELETE', `/join-requests/${copy.id}`);
});

test('closing a business removes only the own one', async () => {
  // Same phone, name and shop name as the victim
  await want(200, rival.token, 'PUT', '/auth/profile', { phone: shop.phone, fullName: shop.name });
  const { user } = await want(200, rival.token, 'DELETE', '/auth/role-account', { role: 'MERCHANT' });
  assert.equal(user.role, 'CUSTOMER');
  assert.ok(await prisma.shop.findUnique({ where: { id: shopId } }));
  await want(404, rival.token, 'GET', '/shops/my-shop');
  await want(403, admin.token, 'DELETE', '/auth/role-account', {});
  await want(200, driver2.token, 'DELETE', '/auth/account');
  assert.equal(await prisma.transportProvider.count({ where: { name: driver2.business, aadhaarNumber: null, isAvailable: false } }), 1);
});
