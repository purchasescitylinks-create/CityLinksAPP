/** Tries the attacks the routes must refuse, and the normal way next to each. Needs an empty local database. */
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';

const secret = 'only-for-the-local-security-test';
const port = Number(process.env.TEST_PORT || 5055);
const host = new URL(process.env.DATABASE_URL || 'postgresql://none').hostname;
if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('DATABASE_URL must be a local test database');
// Set even when empty: a .env next to this must not send mails or touch real photos.
Object.assign(process.env, {
  JWT_SECRET: secret, PORT: String(port), WORKERS: process.env.WORKERS || '1', MY_EMAIL: '', MY_PASSWORD: '', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '',
  GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: '', APP_RETURN_URLS: 'https://shop.example.test', FIREBASE_SERVICE_ACCOUNT_KEY: '',
  MIDDLEWARE_KEY: 'only-for-the-local-middleware-test',
});
const mails: { to: string; html: string }[] = [];
nodemailer.createTransport = (() => ({ sendMail: async (mail: any) => { mails.push(mail); return { messageId: 'test' }; } })) as any;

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
  return { status: res.status, data, location: res.headers.get('location'), headers: res.headers };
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

// ---- What attackers try on every website ----

/** An address nobody used before. Nginx on this machine is trusted, and so are these requests from it. */
const newAddress = () => `198.18.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 254) + 1}`;
const from = (address: string) => ({ 'X-Forwarded-For': address });
const asWebsite = (visitor: string, key = process.env.MIDDLEWARE_KEY!) => ({ 'X-Middleware-Key': key, 'X-Visitor-Address': visitor });
const INTERNALS = /prisma|node_modules|syntax error|invocation|[A-Z]:\\|\.ts:|at .+\(|\$2[aby]\$/i;

test('SQL in a search, an id or a form is only text', async () => {
  const attacks = [
    `'`, `' OR '1'='1`, `' OR 1=1 --`, `'; DROP TABLE "Product"; --`, `' UNION SELECT id,email,password FROM "User" --`, `'; SELECT pg_sleep(3); --`,
    `1) OR (SELECT pg_sleep(3)) IS NULL --`, `\\'; --`, `%27%20OR%201=1`, `"; SELECT 1; --`,
  ];
  const paths = [
    '/shops?q=@', '/shops?category=@', '/shops/@', '/shops/@/products?q=x', '/shops/products/@', '/services?q=@', '/services?category=@', '/deals?q=@',
    '/marketplace/digital-providers?q=@', '/transport?q=@', '/transport?vehicleType=@', '/transport/bookings/@', '/orders/shop/@',
  ];
  const products = await prisma.product.count();
  for (const path of paths) {
    await Promise.all(attacks.map(async (attack) => {
      const started = Date.now();
      const { status, data } = await call(stranger.token, 'GET', path.replace('@', encodeURIComponent(attack)));
      const what = `${path} with ${attack}: ${status} ${JSON.stringify(data).slice(0, 200)}`;
      assert.ok(status < 500 && !INTERNALS.test(JSON.stringify(data)), what);
      assert.ok(Date.now() - started < 2500, `${what} ran the pg_sleep`);
      if (Array.isArray(data) && attack.length > 1) assert.equal(data.length, 0, what);
    }));
  }
  for (const attack of attacks) {
    await want(400, null, 'POST', '/auth/login', { email: attack, password: attack });
    const { user } = await want(200, stranger.token, 'PUT', '/auth/profile', { address: attack });
    assert.equal(user.address, attack);
  }
  assert.equal(await prisma.product.count(), products);
});

test('objects and lists in place of text open nothing, and errors tell nothing', async () => {
  const p = await person('Objects');
  await want(200, p.token, 'POST', '/notifications/register-token', { token: `device-${run}` });
  for (const odd of [{ not: '' }, { contains: '' }, ['a', 'b'], { $ne: null }]) {
    await want(400, null, 'POST', '/auth/login', { email: odd, password: odd });
    await want(400, null, 'POST', '/auth/reset-password', { email: p.email, otp: odd, password: 'Stolen-pass-1' });
    await want(400, p.token, 'POST', '/orders', { shopId: odd, items: [{ productId: odd, quantity: 1 }] });
    await want(200, null, 'POST', '/notifications/unregister-token', { token: odd });
    for (const [path, body] of [
      ['/notifications/register-token', { token: 't', platform: odd }], ['/transport/book', { rideType: odd, distanceKm: 2 }], ['/join-requests', { shopName: odd, role: odd }],
    ] as const) {
      const { status, data } = await call(p.token, 'POST', path, body);
      assert.ok(status >= 400 && !INTERNALS.test(JSON.stringify(data)), `${path}: ${status} ${JSON.stringify(data).slice(0, 300)}`);
    }
  }
  assert.equal(await prisma.userDeviceToken.count({ where: { token: `device-${run}` } }), 1);

  const broken = await fetch(`${api}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":' });
  assert.deepEqual([broken.status, await broken.json()], [400, { error: 'This request could not be read.' }]);
  const form = new FormData();
  form.append('image', new Blob(['<script>'], { type: 'text/html' }), 'x.html');
  const upload = await fetch(`${api}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${p.token}` }, body: form });
  assert.deepEqual([upload.status, await upload.json()], [400, { error: 'Only image files (JPEG, PNG, WebP) are allowed.' }]);
});

test('one address cannot try many accounts or open many', async () => {
  const [address, neighbour] = [newAddress(), newAddress()];
  // Cloudflare adds the visitor's address, and Nginx adds Cloudflare's. What the visitor claims stands before both.
  const login = (i: number, headers: Record<string, string>) => call(null, 'POST', '/auth/login', { email: `spray${i}.${run}@example.test`, password: 'Password1' }, headers);
  for (let i = 0; i < 40; i++) assert.equal((await login(i, from(`10.9.8.${i}, ${address}, 172.67.130.${i}`))).status, 401, `try ${i + 1}`);
  assert.equal((await login(40, from(`${address}, 104.21.3.150`))).status, 429);
  assert.equal((await login(41, from(`${neighbour}, 104.21.3.150`))).status, 401);
  // Sign-ins that work do not count
  for (let i = 0; i < 45; i++) await want(200, null, 'POST', '/auth/login', { email: customer.email, password: 'Test-pass-123' }, from(neighbour));

  const signUp = (i: number) => call(null, 'POST', '/auth/register', { email: `bulk${i}.${run}@example.test`, password: 'Test-pass-123' }, from(neighbour));
  const answers = await Promise.all(Array.from({ length: 35 }, (_, i) => signUp(i)));
  assert.equal(answers.filter((a) => a.status === 200).length, 30);
  assert.equal(answers.filter((a) => a.status === 429).length, 5);
});

test('an address with IPv6 cannot escape by changing its last half', async () => {
  const net = `2001:db8:${run.slice(-4).replace(/[^0-9a-f]/g, '0')}:${Math.floor(Math.random() * 65535).toString(16)}`;
  for (let i = 0; i < 40; i++) await call(null, 'POST', '/auth/login', { email: `six${i}.${run}@example.test`, password: 'x' }, from(`${net}::${i + 1}`));
  await want(429, null, 'POST', '/auth/login', { email: `six.${run}@example.test`, password: 'x' }, from(`${net}:a:b:c:d`));
});

test('a flood from one address is stopped', async () => {
  const address = newAddress();
  let stopped = 0;
  for (let i = 0; i < 125 && !stopped; i++) { // more than a minute's worth, in case the minute ends in between
    const all = await Promise.all(Array.from({ length: 50 }, () => call(null, 'GET', '/health', undefined, from(address))));
    if (all.some((a) => a.status === 429)) stopped = (i + 1) * 50;
  }
  assert.ok(stopped >= 3000, `stopped after ${stopped}`);
  await want(200, null, 'GET', '/health', undefined, from(newAddress()));
});

test('only the middleware of the website speaks for its visitors', async () => {
  const visitor = newAddress();
  const spray = (i: number, headers: Record<string, string>) => call(null, 'POST', '/auth/login', { email: `web${i}.${run}@example.test`, password: 'x' }, headers);
  for (let i = 0; i < 40; i++) await spray(i, asWebsite(visitor));
  assert.equal((await spray(40, asWebsite(visitor))).status, 429);
  assert.equal((await spray(41, asWebsite(newAddress()))).status, 401);
  // With a wrong key the named address is ignored
  const liar = newAddress();
  for (let i = 0; i < 40; i++) await spray(i, { ...asWebsite(newAddress(), 'guess'), ...from(liar) });
  assert.equal((await spray(40, { ...asWebsite(newAddress(), 'guess'), ...from(liar) })).status, 429);

  const body = { key: `test:${run}`, max: 2, minutes: 5 };
  await want(404, admin.token, 'POST', '/limits', body);
  await want(404, admin.token, 'POST', '/limits', body, asWebsite(visitor, 'guess'));
  const count = async () => (await want(200, null, 'POST', '/limits', body, asWebsite(visitor))).allowed;
  assert.deepEqual([await count(), await count(), await count()], [true, true, false]);
  for (let i = 0; i < 2; i++) await want(200, null, 'POST', '/limits', { key: body.key, undo: true }, asWebsite(visitor));
  assert.equal(await count(), true);
  await want(400, null, 'POST', '/limits', { key: 'x', max: '1; DROP', minutes: 1 }, asWebsite(visitor));

  const days = async (headers = {}) => {
    const { token } = await want(200, null, 'POST', '/auth/login', { email: customer.email, password: 'Test-pass-123' }, headers);
    const { exp, iat } = jwt.decode(token) as jwt.JwtPayload;
    return (exp! - iat!) / 86400;
  };
  assert.deepEqual([await days(), await days(asWebsite(newAddress()))], [180, 30]);
});

test('nobody learns who has an account', async () => {
  const nobody = `nobody.${run}@example.test`;
  const same = async (path: string, more = {}) => {
    const [known, unknown] = [await call(null, 'POST', path, { email: stranger.email, ...more }), await call(null, 'POST', path, { email: nobody, ...more })];
    assert.deepEqual([unknown.status, { ...unknown.data, email: 0 }], [known.status, { ...known.data, email: 0 }], path);
  };
  await same('/auth/forgot-password');
  await same('/auth/resend-otp');
  await same('/auth/verify-otp', { otp: '00000' });
  await same('/auth/verify-reset-otp', { otp: '00000' });
  await same('/auth/reset-password', { otp: '00000', password: 'Other-pass-123' });
  await same('/auth/login', { password: 'nope' });
  for (let i = 0; i < 4; i++) await call(null, 'POST', '/auth/forgot-password', { email: nobody });
  await want(429, null, 'POST', '/auth/forgot-password', { email: nobody });
  assert.equal(mails.some((mail) => mail.to === nobody), false);
});

test('a name cannot put its own content into our mails', async () => {
  const email = `mail.${run}@example.test`;
  await want(200, null, 'POST', '/auth/register', { email, password: 'Test-pass-123', fullName: `<a href="https://evil.example">Click</a>` });
  await want(200, null, 'POST', '/auth/forgot-password', { email });
  const { html } = mails.filter((mail) => mail.to === email).at(-1)!;
  assert.ok(html.includes('Hello &#60;a href=&#34;https://evil.example&#34;&#62;Click'), html.slice(0, 900));
  assert.ok(!html.includes('<a '));
});

test('made-up searches do not fill the memory', async () => {
  const cached = async (q: string) => (await call(null, 'GET', `/deals?q=${q}`)).headers.get('x-cache');
  assert.deepEqual([await cached(`first${run}`), await cached(`first${run}`)], ['MISS', 'HIT']);
  for (let i = 0; i < 510; i += 30) await Promise.all(Array.from({ length: 30 }, (_, n) => cached(`${run}-${i + n}`)));
  assert.equal(await cached(`first${run}`), 'MISS'); // pushed out by newer ones
  const long = 'z'.repeat(400);
  assert.deepEqual([await cached(long), await cached(long)], ['MISS', 'MISS']);
});

test('answers carry the security headers', async () => {
  const { headers } = await call(null, 'GET', '/health');
  assert.deepEqual(
    ['x-powered-by', 'x-content-type-options', 'x-frame-options', 'strict-transport-security'].map((name) => headers.get(name)),
    [null, 'nosniff', 'DENY', 'max-age=15552000'],
  );
});
