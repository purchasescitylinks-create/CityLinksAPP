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
  JWT_SECRET: secret, IDENTITY_KEY: 'only-for-the-local-test-identity-key', PORT: String(port), WORKERS: process.env.WORKERS || '1', MY_EMAIL: '', MY_PASSWORD: '', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '',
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
    shopName: business, description: 'x', role, location: 'Haveri', phone: p.phone, email: p.email, serviceType, ...(role === 'MERCHANT' ? licence() : {}),
    ...(role === 'TRANSPORT' ? { aadhaarNumber: '234123412346', drivingLicense: 'KA01', vehicles: [{ vehicleType: 'Car', modelName: 'Swift', plateNumber: `KA${n}`, ratePerKm: 10, baseFare: 20 }] } : {}),
  });
  await want(403, p.token, 'PATCH', `/join-requests/${joinRequest.id}/approve`);
  await want(200, admin.token, 'PATCH', `/join-requests/${joinRequest.id}/approve`);
  return { ...p, business };
}

/** A food licence that is valid for another `days` */
const inDays = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
const licence = (days = 400, number = '11223344556677') => ({ foodLicence: number, foodLicenceExpiry: inDays(days), foodLicencePhoto: 'https://photos.example.test/fssai.jpg' });

/** Makes two equal orders two orders */
const ref = () => ({ transactionRef: `T-${run}-${n++}` });
/** About 5 km apart */
const TRIP = { pickupLat: 14.79, pickupLng: 75.4, destinationLat: 14.83, destinationLng: 75.4 };

let admin: Person, customer: Person, stranger: Person, buyer: Person;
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
  buyer = await person('Regular'); // one person may place 30 orders an hour, and the tests need more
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

test('a new full name replaces first and last name too', async () => {
  const { token, name } = await person('Renamed');
  await want(200, token, 'PUT', '/auth/profile', { firstName: 'Old', lastName: 'Name' });
  const { user } = await want(200, token, 'PUT', '/auth/profile', { fullName: 'Asha Rani Patil' });
  assert.deepEqual([user.fullName, user.firstName, user.lastName], ['Asha Rani Patil', 'Asha', 'Rani Patil']);
  const kept = (await want(200, token, 'PUT', '/auth/profile', { address: 'Haveri' })).user;
  assert.deepEqual([kept.fullName, kept.firstName], ['Asha Rani Patil', 'Asha'], name);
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
    ['GET', '/shops/review'], ['PATCH', `/shops/${shopId}/suspend`, { suspended: true, reason: 'x' }], ['PATCH', `/shops/${shopId}/change`, { approve: true }],
    ['PATCH', `/shops/${shopId}/products/${productId}/review`, { approve: true }],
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
  assert.deepEqual([changed.title, changed.isFeatured, changed.rating], ['Fix pipes', false, null]);
  await want(200, studio.token, 'PATCH', `/marketplace/digital-providers/${site.id}/availability`, { isAvailable: false });
  await want(200, shop.token, 'DELETE', `/deals/${offer.id}`);
  await want(200, admin.token, 'DELETE', `/services/${own.id}`);
});

test('orders cost what the shop says and only the shop and the customer handle them', async () => {
  const cheap = {
    userLocation: { address: 'A' }, shopId, items: [{ productId, quantity: 2, price: 0.01, itemTotal: 0.02 }], subtotal: 0.02, deliveryFee: -5, totalAmount: 1,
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

  const second = (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 4 }], userLocation: { address: 'A' } })).order;
  assert.equal(second.totalAmount, 244); // free delivery above 200
  for (let i = 0; i < 8; i++) await want(400, shop.token, 'POST', `/orders/${second.id}/verify-otp`, { otp: second.otp === '1000' ? '1001' : '1000' });
  await want(429, shop.token, 'POST', `/orders/${second.id}/verify-otp`, { otp: second.otp });
  await want(200, shop.token, 'PATCH', `/orders/${second.id}/dispatch`);
  await want(200, customer.token, 'PATCH', `/orders/${second.id}/receive`);
});

test('a packed order goes to a delivery partner, who gets the address only with the code of the shop', async () => {
  const wrong = (code: string) => (code === '1000' ? '1001' : '1000');
  const place = async (more: object = {}) =>
    (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'Secret Street 7' }, ...ref(), ...more })).order;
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
  const request = { driverId, distanceKm: 5, ...TRIP, pickupAddress: 'A', destinationAddress: 'B', userPhone: customer.phone, userId: stranger.id };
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
    (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId: tea, quantity }], userLocation: { address: 'A' }, ...ref(), ...more })).order;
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
    const { id } = (await want(201, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A' }, ...ref() })).order;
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

test('opening hours, also over midnight, in Indian time', async () => {
  const { openState, readHours } = await import('../src/services/hours');
  const day = { open: '09:00', close: '21:00' };
  const week = [null, day, day, day, day, { open: '18:00', close: '02:00' }, day]; // closed on Sunday, open late on Friday
  const at = (utc: string, openingHours: any = week, isPaused = false) => openState({ openingHours, isPaused }, new Date(utc));
  // 2026-01-05 is a Monday. India is 5:30 ahead.
  assert.deepEqual(at('2026-01-05T03:29:00Z'), { isOpen: false, closedNote: 'Closed now, opens today at 9:00 AM' });
  assert.equal(at('2026-01-05T03:30:00Z').isOpen, true);
  assert.equal(at('2026-01-05T15:29:00Z').isOpen, true);
  assert.equal(at('2026-01-05T15:30:00Z').closedNote, 'Closed now, opens tomorrow at 9:00 AM');
  assert.equal(at('2026-01-09T20:29:00Z').isOpen, true); // Saturday 1:59 in the night, still Friday's hours
  assert.equal(at('2026-01-09T20:31:00Z').closedNote, 'Closed now, opens today at 9:00 AM');
  assert.equal(at('2026-01-10T16:00:00Z').closedNote, 'Closed now, opens on Monday at 9:00 AM');
  assert.equal(at('2026-01-05T16:00:00Z', null).isOpen, true);
  assert.equal(at('2026-01-05T16:00:00Z', Array(7).fill({ open: '00:00', close: '00:00' })).isOpen, true);
  assert.equal(at('2026-01-05T16:00:00Z', Array(7).fill(null)).closedNote, 'Closed');
  assert.equal(at('2026-01-05T05:00:00Z', week, true).isOpen, false);
  for (const bad of [[], [day], 'x', {}, Array(7).fill({ open: '9:00', close: '21:00' }), Array(7).fill({ open: '09:00', close: '24:00' }), Array(7).fill(undefined)]) assert.equal(readHours(bad), undefined);
});

test('a closed or paused shop takes no orders', async () => {
  const order = (more = {}) => ({ shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A' }, ...ref(), ...more });
  const set = (body: object, status = 200) => want(status, shop.token, 'PUT', '/shops/my-shop', { id: shopId, ...body });
  const seen = async () => { const s = await want(200, null, 'GET', `/shops/${shopId}`); return [s.isOpen, s.closedNote]; };

  const before = order();
  const { order: placed } = await want(201, customer.token, 'POST', '/orders', before);
  await set({ isPaused: true });
  assert.deepEqual(await seen(), [false, 'The shop takes no orders right now']);
  assert.equal((await want(200, null, 'POST', '/orders/quote', { shopId, subtotal: 1 })).closedNote, 'The shop takes no orders right now');
  assert.deepEqual((await want(200, customer.token, 'GET', `/orders/my-orders?ref=${before.transactionRef}`)).orders.map((o: any) => o.id), [placed.id]);
  assert.equal((await want(200, null, 'GET', '/shops')).find((s: any) => s.id === shopId).isOpen, false);
  assert.match((await want(409, customer.token, 'POST', '/orders', order())).error, /takes no orders right now/);
  assert.equal((await want(201, customer.token, 'POST', '/orders', before)).order.id, placed.id); // the answer to the first one got lost
  await want(200, shop.token, 'PATCH', `/orders/${placed.id}/accept`); // what was ordered goes on
  await want(200, shop.token, 'PATCH', `/orders/${placed.id}/reject`);

  await set({ isPaused: false, openingHours: Array(7).fill(null) });
  assert.deepEqual(await seen(), [false, 'Closed']);
  await want(409, customer.token, 'POST', '/orders', order({ deliveryMode: 'PICKUP' }));
  await set({ openingHours: [{ open: 'x' }] }, 400);
  await want(403, rival.token, 'PUT', '/shops/my-shop', { id: shopId, isPaused: true });
  await set({ openingHours: null });
  assert.deepEqual(await seen(), [true, null]);
  await want(201, customer.token, 'POST', '/orders', order({ deliveryMode: 'PICKUP' }));
});

test('the delivery fee goes by the distance, and nobody pays another one than they saw', async () => {
  await prisma.shop.update({ where: { id: shopId }, data: { latitude: 14.79, longitude: 75.4 } });
  const north = (km: number) => ({ latitude: 14.79 + km / 111.195, longitude: 75.4 });
  const fee = async (subtotal: number, place: object) => (await want(200, null, 'POST', '/orders/quote', { shopId, subtotal, ...place })).deliveryFee;
  assert.deepEqual(
    await Promise.all([fee(100, north(2.9)), fee(100, north(3.5)), fee(100, north(9.5)), fee(200, north(1)), fee(201, north(1)), fee(201, north(9.5)), fee(100, {})]),
    [25, 31, 67, 25, 0, 42, 25],
  );
  assert.match((await want(200, null, 'POST', '/orders/quote', { shopId, subtotal: 100, ...north(30) })).error, /30 km away/);
  await want(400, null, 'POST', '/orders/quote', { shopId, subtotal: -1 });
  await want(404, null, 'POST', '/orders/quote', { shopId: 'x', subtotal: 1 });

  const order = (deliveryFee: number | undefined, more = {}) => ({ shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A', ...north(9.5) }, deliveryFee, feeByDistance: true, ...ref(), ...more });
  for (const shown of [25, 0, -5, undefined]) assert.match((await want(409, buyer.token, 'POST', '/orders', order(shown))).error, /now ₹67/);
  assert.equal((await want(201, buyer.token, 'POST', '/orders', order(67))).order.deliveryFee, 67);
  assert.equal((await want(201, buyer.token, 'POST', '/orders', order(0, { deliveryMode: 'PICKUP' }))).order.deliveryFee, 0);
  assert.equal((await want(201, buyer.token, 'POST', '/orders', order(25, { feeByDistance: undefined }))).order.deliveryFee, 25); // the phone app that is out now
  await want(409, buyer.token, 'POST', '/orders', order(67, { userLocation: { address: 'A', ...north(30) } }));
  await prisma.shop.update({ where: { id: shopId }, data: { latitude: null, longitude: null } });
});

test('the shop sees when new orders want more than there is, and can send a part', async () => {
  const add = async (name: string, stock: number) => (await want(201, shop.token, 'POST', '/shops/my-shop/products', { name: `${name} ${run}`, price: 10, stock })).product.id;
  const [ghee, milk] = [await add('Ghee', 3), await add('Milk', 10)];
  const place = async (g: number, m: number) => (await want(201, buyer.token, 'POST', '/orders', {
    shopId, items: [{ productId: ghee, quantity: g }, ...(m ? [{ productId: milk, quantity: m }] : [])], userLocation: { address: 'A' }, ...ref(),
  })).order;
  const read = async (id: string) => (await want(200, shop.token, 'GET', `/orders/${id}?as=shop`)).order;
  const stock = async (id: string) => { const p = await prisma.product.findUniqueOrThrow({ where: { id } }); return [p.stock, p.heldStock]; };
  const have = (status: number, id: string, items: object[], who = shop) => want(status, who.token, 'PATCH', `/orders/${id}/items`, { items });

  const first = await place(2, 4);
  assert.deepEqual((await read(first.id)).stockWarnings, []);
  const second = await place(2, 0);
  const text = `2 new orders together want 4 × Ghee ${run}, but only 3 are free.`;
  for (const { id } of [first, second]) assert.deepEqual((await read(id)).stockWarnings, [text]);
  const told = await prisma.notification.findFirstOrThrow({ where: { userId: shop.id, message: { startsWith: `Order #${second.id} ` } } });
  assert.ok(told.message.includes(text));

  for (const bad of [[], [{ productId: ghee, quantity: 2 }], [{ productId: ghee, quantity: 3 }], [{ productId: ghee, quantity: -1 }], [{ productId, quantity: 0 }], [{ productId: ghee, quantity: 0 }, { productId: milk, quantity: 0 }]]) await have(400, first.id, bad);
  await have(403, first.id, [{ productId: ghee, quantity: 1 }], rival);
  await have(403, first.id, [{ productId: ghee, quantity: 1 }], buyer);

  // A new order is accepted by it, and the products that were short are not for sale any more
  await have(200, first.id, [{ productId: ghee, quantity: 1 }]);
  const now = (await want(200, buyer.token, 'GET', `/orders/${first.id}`)).order;
  assert.deepEqual([now.orderStatus, now.subtotal, now.deliveryFee, now.totalAmount], ['CONFIRMED', 50, 25, 75]);
  assert.deepEqual(now.items.map((i: any) => [i.productId, i.quantity, i.itemTotal]), [[ghee, 1, 10], [milk, 4, 40]]);
  assert.deepEqual(now.missing, [{ productId: ghee, productName: `Ghee ${run}`, quantity: 1 }]);
  assert.deepEqual([await stock(ghee), await stock(milk)], [[1, 1], [10, 4]]);
  assert.equal(await prisma.notification.count({ where: { userId: buyer.id, title: { contains: 'smaller' }, message: { contains: first.id } } }), 1);

  // While packing, more is missing
  await have(200, first.id, [{ productId: ghee, quantity: 0 }]);
  assert.deepEqual((await read(first.id)).missing.map((m: any) => m.quantity), [2]);
  assert.deepEqual([await stock(ghee), await stock(milk)], [[0, 0], [10, 4]]);
  await have(400, first.id, [{ productId: milk, quantity: 0 }]);

  // Even the smaller number is not there: nothing changes
  assert.match((await have(409, second.id, [{ productId: ghee, quantity: 1 }])).error, /Only 0/);
  assert.equal((await read(second.id)).orderStatus, 'PLACED');
  assert.match((await read(second.id)).stockWarnings[0], /This order wants 2 .* only 0 are free/);

  await want(200, buyer.token, 'PATCH', `/orders/${first.id}/cancel`);
  assert.deepEqual(await stock(milk), [10, 0]);
  await have(409, first.id, [{ productId: milk, quantity: 1 }]);
});

test('Aadhaar numbers are encrypted in the database, and only their owner and staff read them', async () => {
  const number = '234123412346';
  const saved = async (table: string, where: string, id: string) =>
    (await prisma.$queryRawUnsafe<{ value: string }[]>(`SELECT "aadhaarNumber" AS value FROM "${table}" WHERE "${where}" = $1`, id))[0].value;
  const stored = () => Promise.all([saved('User', 'id', driver.id), saved('TransportProvider', 'userId', driver.id), saved('JoinRequest', 'userId', driver.id)]);
  const all = await stored();
  for (const value of all) assert.match(value, /^enc:v1:[\w-]{40,}$/);
  assert.equal(new Set(all).size, 3); // equal numbers do not look equal

  assert.equal((await want(200, driver.token, 'GET', '/auth/profile')).aadhaarNumber, number);
  assert.equal((await want(200, driver.token, 'GET', '/transport/driver/me')).driver.aadhaarNumber, number);
  assert.equal((await want(200, driver.token, 'GET', '/join-requests/my-status')).joinRequest.aadhaarNumber, number);
  assert.equal((await want(200, admin.token, 'GET', '/join-requests')).find((j: any) => j.userId === driver.id).aadhaarNumber, number);

  await want(200, driver.token, 'PUT', '/transport/driver/profile', { aadhaarNumber: '345123412347' });
  assert.match(await saved('TransportProvider', 'userId', driver.id), /^enc:v1:/);
  assert.equal((await want(200, driver.token, 'GET', '/transport/driver/me')).driver.aadhaarNumber, '345123412347');

  // From before the encryption: readable, and encrypted at the next start
  await prisma.$executeRaw`UPDATE "User" SET "aadhaarNumber" = ${number} WHERE "id" = ${driver.id}`;
  assert.equal((await want(200, driver.token, 'GET', '/auth/profile')).aadhaarNumber, number);
  await link();
  assert.match(await saved('User', 'id', driver.id), /^enc:v1:/);
  assert.equal((await want(200, driver.token, 'GET', '/auth/profile')).aadhaarNumber, number);

  // Encrypted with another key: the server must not start
  const odd = await prisma.joinRequest.create({ data: { userId: customer.id, shopName: 'x', description: 'x', role: 'TRANSPORT', location: 'x', phone: '1', email: 'x' } });
  const others = await prisma.$queryRaw<{ id: string; value: string }[]>`SELECT "id", "aadhaarNumber" AS value FROM "JoinRequest" WHERE "aadhaarNumber" IS NOT NULL`;
  await prisma.$executeRaw`UPDATE "JoinRequest" SET "aadhaarNumber" = NULL WHERE "aadhaarNumber" IS NOT NULL`;
  await prisma.$executeRaw`UPDATE "JoinRequest" SET "aadhaarNumber" = ${`enc:v1:${Buffer.alloc(40, 1).toString('base64url')}`} WHERE "id" = ${odd.id}`;
  await assert.rejects(link(), /IDENTITY_KEY is not the one/);
  await prisma.$executeRaw`DELETE FROM "JoinRequest" WHERE "id" = ${odd.id}`;
  for (const { id, value } of others) await prisma.$executeRaw`UPDATE "JoinRequest" SET "aadhaarNumber" = ${value} WHERE "id" = ${id}`;
});

test('long order lists come in parts, with all open orders first, and each side reads one order its own way', async () => {
  const row = (i: number, orderStatus: string) => ({
    id: `PAGE-${run}-${i}`, userId: stranger.id, shopId: rivalShop, items: [], subtotal: 1, deliveryFee: 0, totalAmount: 1, paymentMethod: 'x', paymentStatus: 'x',
    otp: '1234', pickupOtp: '5678', orderStatus, createdAt: new Date(Date.now() - i * 60_000),
  });
  const rivalShop: string = (await want(200, rival.token, 'GET', '/shops/my-shop')).shop.id;
  await prisma.order.createMany({ data: [...Array.from({ length: 25 }, (_, i) => row(i, i % 2 ? 'CANCELLED' : 'DELIVERED')), row(40, 'CONFIRMED')] });
  const numbers = (orders: any[]) => orders.map((o) => Number(o.id.split('-').pop()));

  for (const [who, path] of [[stranger, '/orders/my-orders'], [rival, '/orders/shop/my-shop'], [stranger, `/orders/shop/${rivalShop}`]] as const) {
    const part = await want(200, who.token, 'GET', `${path}?limit=20`);
    assert.deepEqual([numbers(part.orders), part.more], [[40, ...Array(20).keys()], true], path);
    const rest = await want(200, who.token, 'GET', `${path}?limit=40`);
    assert.deepEqual([rest.orders.length, rest.more], [26, false]);
    for (const odd of ['', '?limit=0', '?limit=x', '?limit=-3']) assert.equal((await want(200, who.token, 'GET', path + odd)).orders.length, 26);
  }
  const id = `PAGE-${run}-40`;
  const own = (await want(200, stranger.token, 'GET', `/orders/${id}`)).order;
  assert.deepEqual([own.otp, own.pickupOtp], ['1234', undefined]);
  const theirs = (await want(200, rival.token, 'GET', `/orders/${id}?as=shop`)).order;
  assert.deepEqual([theirs.otp, theirs.pickupOtp], [undefined, '5678']);
  await want(401, null, 'GET', `/orders/${id}`);
  for (const as of ['customer', 'shop', 'driver']) await want(404, shop.token, 'GET', `/orders/${id}?as=${as}`);
  await want(404, driver.token, 'GET', `/orders/${id}?as=driver`);
  await prisma.order.deleteMany({ where: { id: { startsWith: `PAGE-${run}` } } });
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
  await onlyOnline();
  // Same phone, name and shop name as the victim
  await want(200, rival.token, 'PUT', '/auth/profile', { phone: shop.phone, fullName: shop.name });
  const { user } = await want(200, rival.token, 'DELETE', '/auth/role-account', { role: 'MERCHANT' });
  assert.equal(user.role, 'CUSTOMER');
  assert.ok(await prisma.shop.findUnique({ where: { id: shopId } }));
  await want(404, rival.token, 'GET', '/shops/my-shop');
  await want(403, admin.token, 'DELETE', '/auth/role-account', {});
  await want(200, driver2.token, 'DELETE', '/auth/account');
  assert.equal(await prisma.transportProvider.count({ where: { name: driver2.business, aadhaarNumber: null, isAvailable: false } }), 1);
  driver2 = await partner('Thirddriver', 'TRANSPORT'); // for the tests below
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

test('no route takes requests without end', async () => {
  const busy = await person('Busy');
  const address = newAddress();
  const use = (key: string, max: number) => prisma.$executeRaw`INSERT INTO "Attempt" ("key", "count", "resetAt") VALUES (${key}, ${max}, NOW() + INTERVAL '1 hour')`;
  for (const [name, max, method, path] of [
    ['order-new', 30, 'POST', '/orders'], ['apply', 20, 'POST', '/join-requests'], ['product', 300, 'POST', '/shops/my-shop/products'],
    ['driver', 20, 'POST', '/transport/driver/register'], ['vehicle', 20, 'POST', '/transport/driver/vehicles'], ['photo', 60, 'POST', '/upload'],
    ['device', 300, 'POST', '/notifications/register-token'], ['test-push', 5, 'POST', '/notifications/test-push'],
  ] as const) {
    await use(`${name}:${busy.id}`, max - 1);
    assert.notEqual((await call(busy.token, method, path, {})).status, 429, `${path} refuses too early`);
    await want(429, busy.token, method, path, {});
    assert.notEqual((await call(stranger.token, method, path, {})).status, 429, `${path} also stops others`);
  }
  for (const [name, max, path] of [
    ['fare', 300, '/transport/calculate-fare'], ['device', 300, '/notifications/register-token'], ['device-off', 300, '/notifications/unregister-token'], ['login', 40, '/auth/google'],
  ] as const) {
    const google = name === 'login'; // only the refusal: a try that is allowed would ask Google
    await use(google ? `from:login:${address}` : `${name}:from:${address}`, google ? max : max - 1);
    if (!google) assert.notEqual((await call(null, 'POST', path, {}, from(address))).status, 429, `${path} refuses too early`);
    await want(429, null, 'POST', path, { accessToken: 'x' }, from(address));
  }

  // Every other change: cart, profile, ratings and so on. Reading goes on.
  const cart = () => call(busy.token, 'DELETE', '/cart/clear');
  assert.equal((await cart()).status, 200);
  await prisma.$executeRaw`UPDATE "Attempt" SET "count" = 600 WHERE "key" = ${`write:${busy.id}`}`;
  assert.equal((await cart()).status, 429);
  await want(200, busy.token, 'GET', '/auth/profile');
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

// --- Orders and rides that end well also when something goes wrong ---

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);
const newOrder = async (more: object = {}, who = customer) =>
  (await want(201, who.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 2 }], userLocation: { address: 'Main Road 1' }, ...ref(), ...more })).order;
const orderNow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, omit: { pickupOtp: false, stockHeld: false } });
const held = async () => { const { stock, heldStock } = await prisma.product.findUniqueOrThrow({ where: { id: productId } }); return [stock, heldStock]; };
const byShop = (status: number, id: string, move: string, body?: object) => want(status, shop.token, 'PATCH', `/orders/${id}/${move}`, body);
const told = (who: Person, id: string, title: RegExp) =>
  prisma.notification.findMany({ where: { userId: who.id, message: { contains: id } } }).then((all) => all.filter((x) => title.test(x.title)).length);
const profileOf = (who: Person) => prisma.transportProvider.findFirstOrThrow({ where: { userId: who.id } });
/** Ends everything that runs and leaves only these drivers online. */
async function onlyOnline(...who: Person[]) {
  await prisma.rideBooking.updateMany({ where: { status: { notIn: ['COMPLETED', 'CANCELLED'] } }, data: { status: 'CANCELLED' } });
  await prisma.order.updateMany({ where: { orderStatus: { notIn: ['DELIVERED', 'CANCELLED'] } }, data: { orderStatus: 'CANCELLED' } });
  await prisma.product.update({ where: { id: productId }, data: { heldStock: 0 } });
  await prisma.$executeRaw`DELETE FROM "Attempt" WHERE "key" LIKE 'order-new:%'`; // these tests order more than one person does in an hour
  await prisma.transportProvider.updateMany({ data: { isAvailable: false } });
  await prisma.transportProvider.updateMany({ where: { userId: { in: who.map((w) => w.id) } }, data: { isAvailable: true } });
}

test('the customer can cancel and the shop can turn an order down, and the stock is free again', async () => {
  await onlyOnline();
  const [stock] = await held();
  const placed = await newOrder();
  await want(404, stranger.token, 'PATCH', `/orders/${placed.id}/cancel`);
  await want(404, shop.token, 'PATCH', `/orders/${placed.id}/cancel`);
  await want(200, customer.token, 'PATCH', `/orders/${placed.id}/cancel`, { reason: 'Changed my mind' });
  await want(409, customer.token, 'PATCH', `/orders/${placed.id}/cancel`);
  await byShop(409, placed.id, 'accept');
  assert.deepEqual([(await orderNow(placed.id)).cancelReason, await told(shop, placed.id, /New order/), await told(shop, placed.id, /cancelled/)], ['the customer cancelled it (Changed my mind)', 0, 1]);

  const accepted = await newOrder();
  await byShop(200, accepted.id, 'accept');
  assert.deepEqual(await held(), [stock, 2]);
  await want(200, customer.token, 'PATCH', `/orders/${accepted.id}/cancel`);
  assert.deepEqual(await held(), [stock, 0]);

  const refused = await newOrder();
  await want(403, rival.token, 'PATCH', `/orders/${refused.id}/reject`);
  await want(403, customer.token, 'PATCH', `/orders/${refused.id}/reject`);
  await byShop(200, refused.id, 'accept');
  await byShop(200, refused.id, 'ready');
  await byShop(200, refused.id, 'reject', { reason: 'No rice left' });
  assert.deepEqual([await held(), await told(customer, refused.id, /cancelled/)], [[stock, 0], 1]);
  assert.equal((await want(200, customer.token, 'GET', '/orders/my-orders')).orders.find((o: any) => o.id === refused.id).cancelReason, 'No rice left');

  // Not once a delivery partner comes for it; the shop still can, and the driver is told
  await onlyOnline(driver);
  const coming = await newOrder();
  await byShop(200, coming.id, 'accept');
  await byShop(200, coming.id, 'ready');
  await want(409, customer.token, 'PATCH', `/orders/${coming.id}/cancel`);
  await byShop(200, coming.id, 'reject');
  assert.equal(await told(driver, coming.id, /Delivery cancelled/), 1);
  // Both at once: only one wins
  const race = await newOrder();
  const both = await Promise.all([call(customer.token, 'PATCH', `/orders/${race.id}/cancel`), call(shop.token, 'PATCH', `/orders/${race.id}/accept`)]);
  assert.ok(both.some((r) => r.status === 200));
  assert.deepEqual(await held(), [stock, (await orderNow(race.id)).orderStatus === 'CONFIRMED' ? 2 : 0]);
});

test('an accepted order never waits for ever', async () => {
  const { endWaiting, WAITING, FETCH_MINUTES } = await import('../src/services/deliveries');
  await onlyOnline();
  const [stock] = await held();
  const since = (id: string, minutes: number) => prisma.order.update({ where: { id }, data: { statusAt: minutesAgo(minutes) } });
  const make = async (ready: boolean, more = {}) => {
    const { id } = await newOrder(more);
    await byShop(200, id, 'accept');
    if (ready) await byShop(200, id, 'ready');
    return id as string;
  };
  const cases = [
    { id: await make(false), ...WAITING.pack, who: shop, title: /waits for packing/ },
    { id: await make(true), ...WAITING.driver, who: customer, title: /Looking for a delivery partner/ },
    { id: await make(true, { deliveryMode: 'PICKUP' }), ...WAITING.collect, who: customer, title: /is waiting/ },
  ];
  for (const { id, remind } of cases) await since(id, remind + 1);
  await Promise.all([endWaiting(), endWaiting()]);
  await endWaiting();
  for (const { id, who, title } of cases) assert.deepEqual([await told(who, id, title), (await orderNow(id)).orderStatus !== 'CANCELLED'], [1, true]);
  for (const { id, cancel } of cases) await since(id, cancel + 1);
  await Promise.all([endWaiting(), endWaiting()]);
  for (const { id } of cases) assert.deepEqual([(await orderNow(id)).orderStatus, await told(customer, id, /cancelled/)], ['CANCELLED', 1]);
  assert.deepEqual(await held(), [stock, 0]);

  // A driver who does not fetch it loses it to the next one
  await onlyOnline(driver);
  const id = await make(true);
  const me = await profileOf(driver);
  assert.equal((await orderNow(id)).driverId, me.id);
  await prisma.transportProvider.updateMany({ where: { userId: driver2.id }, data: { isAvailable: true } });
  await prisma.order.update({ where: { id }, data: { driverAt: minutesAgo(FETCH_MINUTES + 1) } });
  await endWaiting();
  assert.deepEqual([(await orderNow(id)).driverId, await told(driver, id, /taken back/)], [(await profileOf(driver2)).id, 1]);
});

test('an order that cannot be delivered comes back to the shop', async () => {
  await onlyOnline(driver);
  const [stock] = await held();
  const { id } = await newOrder();
  await byShop(200, id, 'accept');
  await byShop(200, id, 'ready');
  await want(409, driver.token, 'PATCH', `/orders/${id}/return`, { reason: 'x' }); // not picked up yet
  await want(200, driver.token, 'POST', `/orders/${id}/verify-pickup`, { otp: (await orderNow(id)).pickupOtp });
  assert.deepEqual(await held(), [stock - 2, 0]);
  await byShop(409, id, 'returned'); // the driver has it
  await want(400, driver.token, 'PATCH', `/orders/${id}/return`);
  await want(404, driver2.token, 'PATCH', `/orders/${id}/return`, { reason: 'x' });
  await want(200, driver.token, 'PATCH', `/orders/${id}/return`, { reason: 'Nobody at home' });
  await want(409, driver.token, 'PATCH', `/orders/${id}/return`, { reason: 'x' });
  await want(404, customer.token, 'PATCH', `/orders/${id}/receive`);
  assert.deepEqual([await told(customer, id, /did not work/), await told(shop, id, /comes back/)], [1, 1]);
  // The driver is free for the next order meanwhile
  const next = await newOrder();
  await byShop(200, next.id, 'accept');
  await byShop(200, next.id, 'ready');
  assert.equal((await orderNow(next.id)).driverId, (await profileOf(driver)).id);
  await want(403, rival.token, 'PATCH', `/orders/${id}/returned`);
  await byShop(200, id, 'returned');
  await byShop(409, id, 'returned');
  const done = await orderNow(id);
  assert.deepEqual([done.orderStatus, done.cancelReason, await held()], ['CANCELLED', 'Nobody at home', [stock, 2]]);
});

test('the same order sent twice is made once, and impossible orders are refused', async () => {
  await onlyOnline();
  const place = (more: object, who = customer) => call(who.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 3 }], userLocation: { address: 'Main Road 1' }, ...more });
  for (const more of [ref(), {}]) { // the website sends a reference, the app none
    const answers = await Promise.all([place(more), place(more), place(more)]);
    assert.deepEqual([answers.map((a) => a.status), new Set(answers.map((a) => a.data.order.id)).size], [[201, 201, 201], 1]);
    assert.equal(await told(shop, answers[0].data.order.id, /New order/), 1);
  }
  assert.notEqual((await place({})).data.order.id, (await place({ items: [{ productId, quantity: 4 }] })).data.order.id);

  assert.equal((await place({}, shop)).status, 409); // the own shop
  await prisma.user.update({ where: { id: stranger.id }, data: { phone: null, address: null } });
  assert.match((await place({}, stranger)).data.error, /phone number/);
  await prisma.user.update({ where: { id: stranger.id }, data: { phone: stranger.phone } });
  assert.match((await place({ userLocation: {} }, stranger)).data.error, /address/);
  assert.equal((await place({ userLocation: {}, deliveryMode: 'PICKUP' }, stranger)).status, 201);
  await prisma.shop.update({ where: { id: shopId }, data: { latitude: 14.79, longitude: 75.4 } });
  const delhi = { userLocation: { address: 'Delhi', latitude: 28.6, longitude: 77.2 } };
  assert.match((await place(delhi)).data.error, /km away/);
  assert.equal((await place({ ...delhi, deliveryMode: 'PICKUP' })).status, 201);
  assert.equal((await place({ userLocation: { address: 'Near', latitude: 14.8, longitude: 75.41 } })).status, 201);
});

test('"received" also means paid', async () => {
  await onlyOnline();
  const { id } = await newOrder();
  await byShop(200, id, 'dispatch');
  await want(200, customer.token, 'PATCH', `/orders/${id}/receive`);
  assert.deepEqual([(await orderNow(id)).orderStatus, (await orderNow(id)).paymentStatus], ['DELIVERED', 'PAID']);
});

test('only a driver who is free gets a ride, for the fare of the real distance', async () => {
  await onlyOnline(driver);
  const [me, other] = [await profileOf(driver), await profileOf(driver2)];
  const book = (who: Person, more: object = {}) => call(who.token, 'POST', '/transport/book', { driverId: me.id, distanceKm: 0.5, ...TRIP, ...more });
  assert.equal((await book(customer, { driverId: other.id })).status, 409); // offline
  assert.equal((await book(customer, { driverId: 'nobody' })).status, 409);
  assert.equal((await book(driver)).status, 409); // the own car
  for (const bad of [{ pickupLat: undefined }, { destinationLng: 'x' }, { destinationLat: 95 }]) assert.equal((await book(customer, bad)).status, 400);
  assert.equal((await book(customer, { destinationLat: 28.6, destinationLng: 77.2 })).status, 400); // Delhi

  const answers = await Promise.all([customer, stranger, rival].map((who) => book(who)));
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409, 409]);
  const winner = [customer, stranger, rival][answers.findIndex((a) => a.status === 200)];
  const { booking } = answers.find((a) => a.status === 200)!.data;
  assert.deepEqual([booking.distanceKm, booking.totalFare], [4.4, Math.round(4.448 * me.ratePerKm + me.baseFare)]);
  await prisma.transportProvider.updateMany({ where: { userId: driver2.id }, data: { isAvailable: true } });
  assert.match((await book(winner, { driverId: other.id })).data.error, /already have a ride/);

  // A request from before cannot be accepted on top of a running ride or delivery
  const second = await prisma.rideBooking.create({ data: { ...(await prisma.rideBooking.findUniqueOrThrow({ where: { id: booking.id } })), id: undefined, userId: admin.id } });
  const accepted = await Promise.all([booking.id, second.id].map((id) => call(driver.token, 'POST', `/transport/bookings/${id}/accept`)));
  assert.deepEqual(accepted.map((a) => a.status).sort(), [200, 409]);
});

test('a ride never keeps its driver or passenger for ever', async () => {
  const { endUnansweredRides, ANSWER_MINUTES, COME_MINUTES } = await import('../src/services/rides');
  await onlyOnline(driver);
  const driverId = (await profileOf(driver)).id;
  const book = async () => (await want(200, customer.token, 'POST', '/transport/book', { driverId, distanceKm: 5, ...TRIP })).booking.id as string;
  const state = async (id: string) => (await prisma.rideBooking.findUniqueOrThrow({ where: { id } })).status;
  const set = (id: string, data: object) => prisma.rideBooking.update({ where: { id }, data });

  const silent = await book();
  await endUnansweredRides();
  assert.equal(await state(silent), 'REQUESTED');
  await set(silent, { createdAt: minutesAgo(ANSWER_MINUTES + 1) });
  await Promise.all([endUnansweredRides(), endUnansweredRides()]);
  assert.equal(await state(silent), 'CANCELLED');
  assert.equal(await prisma.notification.count({ where: { userId: customer.id, title: { contains: 'No answer' } } }), 1);
  await want(400, driver.token, 'POST', `/transport/bookings/${silent}/accept`);

  const late = await book();
  await want(200, driver.token, 'POST', `/transport/bookings/${late}/accept`);
  const cancel = (status: number, id: string) => want(status, customer.token, 'POST', `/transport/bookings/${id}/cancel`);
  await set(late, { acceptedAt: minutesAgo(5) });
  await cancel(400, late);
  await set(late, { acceptedAt: minutesAgo(COME_MINUTES + 1) });
  await cancel(200, late);

  const never = await book();
  await want(200, driver.token, 'POST', `/transport/bookings/${never}/accept`);
  await prisma.$executeRaw`UPDATE "RideBooking" SET "updatedAt" = NOW() - INTERVAL '2 days' WHERE "id" = ${never}`;
  await endUnansweredRides();
  assert.equal(await state(never), 'CANCELLED');

  // The driver can give up a ride whose passenger does not come
  const given = await book();
  await want(200, driver.token, 'POST', `/transport/bookings/${given}/accept`);
  await want(200, driver.token, 'POST', `/transport/bookings/${given}/decline`);
  assert.equal(await state(given), 'CANCELLED');
});

test('nobody closes an account while others wait for it, and nothing is left behind', async () => {
  const [buyer, seller, rider] = [await person('Buyer'), await partner('Closing', 'MERCHANT'), await partner('Leaving', 'TRANSPORT')];
  const own = (await want(200, seller.token, 'GET', '/shops/my-shop')).shop;
  assert.deepEqual([own.rating, own.reviewCount, (await profileOf(rider)).rating], [null, 0, null]); // no invented stars
  const item = (await want(201, seller.token, 'POST', '/shops/my-shop/products', { name: 'Salt', price: 20, stock: 9 })).product.id;
  await onlyOnline(rider);
  const { id } = (await want(201, buyer.token, 'POST', '/orders', { shopId: own.id, items: [{ productId: item, quantity: 1 }], userLocation: { address: 'A' } })).order;
  const move = (step: string) => want(200, seller.token, 'PATCH', `/orders/${id}/${step}`);
  await move('accept');
  await move('ready');
  for (const who of [buyer, seller, rider]) assert.match((await want(409, who.token, 'DELETE', '/auth/account')).error, /still have|still has/);
  await want(409, seller.token, 'DELETE', '/auth/role-account', { role: 'MERCHANT' });
  await want(409, rider.token, 'DELETE', '/auth/role-account', { role: 'TRANSPORT' });
  await want(409, seller.token, 'DELETE', `/shops/${own.id}`);

  await want(200, rider.token, 'POST', `/orders/${id}/verify-pickup`, { otp: (await orderNow(id)).pickupOtp });
  await want(200, buyer.token, 'PATCH', `/orders/${id}/receive`);
  await want(200, rider.token, 'DELETE', '/auth/account');
  await want(200, seller.token, 'DELETE', '/auth/account');
  await want(404, null, 'GET', `/shops/${own.id}`);
  assert.equal((await call(buyer.token, 'POST', '/orders', { shopId: own.id, items: [{ productId: item, quantity: 1 }] })).status, 404);
  assert.equal((await want(200, buyer.token, 'GET', '/orders/my-orders')).orders[0].shopName, seller.business); // the customer keeps the history
  await want(200, buyer.token, 'DELETE', '/auth/account');
});

// --- What may be sold, and who decides ---

test('forbidden goods are found, and harmless things with similar words are not', async () => {
  const { doubt, needsFoodLicence, readLicence, refusal } = await import('../src/services/shopRules');
  for (const name of ['Ganja', 'GAN\u200bJA', 'Royal Wine Shop', 'Sri Medicals', 'City Pharmacy', 'Dolo 650', 'Cough_Syrup', 'Gold Flake cigarettes', 'e-cigarette', 'Diwali Crackers', 'Online betting', 'ಔಷಧಾಲಯ', 'पटाखे'])
    assert.ok(refusal(name), name);
  for (const name of ['Basmati Rice', 'Car cigarette lighter charger', 'Medicine box', 'Escorts tractor parts', 'Clay matka', 'Bar stool', 'Opiumless', 'ಮಧ್ಯಮ ಅಕ್ಕಿ', 'Sweet Home Furniture', 'Red chilli powder', ''])
    assert.equal(refusal(name), null, name);
  assert.deepEqual([doubt('Weed killer'), doubt('Toy gun'), doubt('Hand wash', 'Free of alcohol'), doubt('Kingfisher Beer'), doubt('Box', 'Keeps medicine box safe'), doubt('Soap', 'Not for cigarettes')], [null, 'gun', 'alcohol', 'beer', null, 'cigarettes']);
  for (const name of ['Grocery', 'Groceries', 'Sri Ganesh Bakery', 'Fast Food', 'Hotel Ashoka', 'ಕಿರಾಣಿ ಅಂಗಡಿ']) assert.ok(needsFoodLicence(name), name);
  for (const name of ['Hardware', 'Electronics', 'Price Point Mobiles', 'Retail']) assert.equal(needsFoodLicence(name), false, name);

  assert.equal(readLicence({}), null);
  assert.deepEqual(readLicence({ ...licence(0), foodLicence: '1122 3344 5566 77' }), licence(0)); // its last day still counts
  for (const bad of [{ foodLicence: '123' }, { foodLicence: '91223344556677' }, { foodLicenceExpiry: inDays(-1) }, { foodLicenceExpiry: '2028-02-31' }, { foodLicenceExpiry: '2099-01-01' }, { foodLicencePhoto: '' }, { foodLicencePhoto: { not: 1 } }])
    assert.equal(typeof readLicence({ ...licence(), ...bad }), 'string', JSON.stringify(bad));
});

test('a shop with forbidden goods cannot apply, and one with food needs a licence', async () => {
  const p = await person('Applicant');
  const form = { shopName: `Applicant Store ${run}`, description: 'x', role: 'MERCHANT', location: 'Haveri', phone: p.phone, email: p.email };
  const apply = (status: number, more: object) => want(status, p.token, 'POST', '/join-requests', { ...form, ...more });
  await apply(400, { serviceType: 'Others', customService: 'Medical Store' });
  await apply(400, { serviceType: 'Retail', shopName: `Wine Shop ${run}` });
  await want(400, p.token, 'POST', '/join-requests', { ...form, role: 'MANUAL_SERVICE_PROVIDER', serviceType: 'Escort service' });
  assert.match((await apply(400, { serviceType: 'Groceries' })).error, /FSSAI/);
  await apply(400, { serviceType: 'Groceries', ...licence(-1) });

  const custom = `Kirana ${run}`;
  const { joinRequest } = await apply(201, { serviceType: 'Others', customService: custom, ...licence(20), description: 'Also beer' });
  const categories = () => want(200, null, 'GET', '/shops/categories');
  assert.ok(!(await categories()).includes(custom)); // public only once staff agree
  const seen = (await want(200, admin.token, 'GET', '/join-requests')).find((r: any) => r.id === joinRequest.id);
  assert.match(seen.warnings.join(), /beer/);
  await want(200, admin.token, 'PATCH', `/join-requests/${joinRequest.id}/approve`);
  assert.ok((await categories()).includes(custom));
  const own = (await want(200, p.token, 'GET', '/shops/my-shop')).shop;
  assert.deepEqual([own.foodLicence, own.foodLicenceExpiry, own.needsFoodLicence, own.isOpen], ['11223344556677', inDays(20), true, true]);
  const open = await want(200, null, 'GET', `/shops/${own.id}`);
  for (const key of ['ownerId', 'foodLicencePhoto', 'pendingChange', 'suspendReason', 'licenceReminded']) assert.ok(!(key in open), key);

  // Applications from before these rules
  const old = (more: object) => prisma.joinRequest.create({ data: { userId: stranger.id, description: 'x', role: 'MERCHANT', location: 'x', phone: '1', email: 'x', shopName: `Old ${run}`, ...more } });
  for (const row of [await old({ serviceType: 'Pharmacy' }), await old({ serviceType: 'Grocery' })]) {
    await want(409, admin.token, 'PATCH', `/join-requests/${row.id}/approve`);
    await want(200, admin.token, 'PATCH', `/join-requests/${row.id}/reject`, { reason: 'x' });
  }
  assert.equal((await want(200, stranger.token, 'GET', '/auth/profile')).role, 'CUSTOMER');
});

test('an approved shop changes its name, category and licence only with staff', async () => {
  const seller = await partner('Changer', 'MERCHANT', 'Hardware');
  const { id } = (await want(200, seller.token, 'GET', '/shops/my-shop')).shop;
  const offer = (await want(201, seller.token, 'POST', '/deals', { title: 'Sale', discount: '5%', category: 'Shopping', merchantName: seller.business, broadcastNotification: false })).deal;
  const save = (status: number, body: object) => want(status, seller.token, 'PUT', '/shops/my-shop', { id, ...body });
  const mine = async () => (await want(200, seller.token, 'GET', '/shops/my-shop')).shop;
  const decide = (status: number, body: object) => want(status, admin.token, 'PATCH', `/shops/${id}/change`, body);
  const listed = async () => (await want(200, admin.token, 'GET', '/shops/review')).changes.some((s: any) => s.id === id);

  await save(400, { category: 'Liquor' });
  const same = await save(200, { name: seller.business, category: 'hardware', address: 'New Road' });
  assert.deepEqual([same.waitsForStaff, same.shop.address, await listed()], [false, 'New Road', false]);
  const name = `Renamed ${run}`;
  assert.equal((await save(200, { name, phone: '9000000000' })).waitsForStaff, true);
  await save(200, { category: 'Electronics', name: seller.business }); // added to the open change
  assert.equal((await save(200, { category: 'Electronics' })).waitsForStaff, false); // the same again
  let now = await mine();
  assert.deepEqual([now.name, now.category, now.phone, now.pendingChange.name, now.pendingChange.category], [seller.business, 'Hardware', '9000000000', name, 'Electronics']);

  await decide(409, { approve: true, sentAt: 'older' });
  await decide(400, { approve: false, sentAt: now.pendingChange.sentAt });
  await want(403, seller.token, 'PATCH', `/shops/${id}/change`, { approve: true, sentAt: now.pendingChange.sentAt });
  const both = await Promise.all([1, 2].map(() => call(admin.token, 'PATCH', `/shops/${id}/change`, { approve: true, sentAt: now.pendingChange.sentAt })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  now = await mine(); // still found by its new name
  assert.deepEqual([now.id, now.name, now.category, now.pendingChange], [id, name, 'Electronics', null]);
  assert.equal((await prisma.deal.findUniqueOrThrow({ where: { id: offer.id } })).merchantName, name);

  const renewed = licence(900, '21223344556677');
  await save(200, renewed);
  assert.equal((await mine()).foodLicence, '11223344556677');
  await decide(200, { approve: false, sentAt: (await mine()).pendingChange.sentAt, reason: 'The photo is blurred' });
  assert.equal(await prisma.notification.count({ where: { userId: seller.id, message: { contains: 'blurred' } } }), 1);
  await save(200, renewed);
  await decide(200, { approve: true, sentAt: (await mine()).pendingChange.sentAt });
  assert.equal((await mine()).foodLicence, '21223344556677');

  // To food without a licence
  await prisma.shop.update({ where: { id }, data: { foodLicence: null, foodLicenceExpiry: null, foodLicencePhoto: null } });
  assert.match((await save(400, { category: 'Bakery' })).error, /FSSAI/);
  await save(200, { category: 'Bakery', ...licence() });
  await want(200, admin.token, 'PUT', '/shops/my-shop', { id, name: seller.business }); // staff change it at once
  assert.equal((await mine()).name, seller.business);
});

test('forbidden products are refused, and doubtful ones wait for staff', async () => {
  const path = '/shops/my-shop/products';
  await want(400, shop.token, 'POST', path, { name: 'Paracetamol 650', price: 10 });
  await want(400, shop.token, 'PUT', `${path}/${productId}`, { name: 'Whisky' });
  const add = async (name: string, description = '') => (await want(201, shop.token, 'POST', path, { name: `${name} ${run}`, price: 10, stock: 5, description })).product;
  const visible = async (id: string) => [(await call(null, 'GET', `/shops/products/${id}`)).status === 200, (await want(200, null, 'GET', `/shops/${shopId}`)).products.some((p: any) => p.id === id)];
  const review = (status: number, id: string, body: object) => want(status, admin.token, 'PATCH', `/shops/${shopId}/products/${id}/review`, body);

  const toy = await add('Toy gun');
  assert.deepEqual([toy.isActive, toy.reviewReason, await visible(toy.id)], [false, 'gun', [false, false]]);
  await want(200, shop.token, 'PUT', `${path}/${toy.id}`, { isActive: true, price: 12 }); // the owner cannot open it
  assert.deepEqual(await visible(toy.id), [false, false]);
  await want(404, customer.token, 'POST', '/cart/items', { productId: toy.id, quantity: 1 });
  await want(409, customer.token, 'POST', '/orders', { shopId, items: [{ productId: toy.id, quantity: 1 }], userLocation: { address: 'A' }, ...ref() });
  assert.ok((await want(200, admin.token, 'GET', '/shops/review')).products.some((p: any) => p.id === toy.id && p.shop.id === shopId));
  await review(200, toy.id, { approve: true });
  await review(409, toy.id, { approve: true });
  await want(200, shop.token, 'PUT', `${path}/${toy.id}`, { price: 15 });
  assert.deepEqual(await visible(toy.id), [true, true]); // a new price needs no new look
  await want(200, shop.token, 'PUT', `${path}/${toy.id}`, { description: 'Real bullets' });
  assert.deepEqual(await visible(toy.id), [false, false]);
  await want(200, shop.token, 'PUT', `${path}/${toy.id}`, { name: `Toy car ${run}`, description: 'Red' });
  assert.deepEqual(await visible(toy.id), [true, true]);

  const bad = await add('Drink', 'Like beer');
  await review(400, bad.id, { approve: false });
  await review(200, bad.id, { approve: false, reason: 'Alcohol' });
  assert.equal(await prisma.product.count({ where: { id: bad.id } }), 0);
  for (const [who, route, body] of [
    [worker, '/services', { title: 'Hookah at home', category: 'Others', providerName: worker.business }],
    [studio, '/marketplace/digital-providers', { name: studio.business, serviceType: 'Betting tips' }],
    [shop, '/deals', { title: 'Free cigarettes', discount: '1', category: 'Shopping', merchantName: shop.business }],
  ] as const) await want(400, who.token, 'POST', route, body);
});

test('a suspended shop is gone for customers, finishes its orders and cannot bring itself back', async () => {
  await onlyOnline();
  const placed = await newOrder();
  const offer = (await want(201, shop.token, 'POST', '/deals', { title: `Hidden ${run}`, discount: '5%', category: 'Shopping', merchantName: shop.business, broadcastNotification: false })).deal;
  const suspend = (status: number, body: object) => want(status, admin.token, 'PATCH', `/shops/${shopId}/suspend`, body);
  const shown = async () => [
    (await want(200, null, 'GET', '/shops')).some((s: any) => s.id === shopId), (await call(null, 'GET', `/shops/${shopId}`)).status === 200,
    (await want(200, null, 'GET', `/shops/${shopId}/products`)).length > 0, (await call(null, 'GET', `/shops/products/${productId}`)).status === 200,
    (await want(200, null, 'GET', '/marketplace/popular?limit=100')).some((s: any) => s.id === shopId), (await want(200, null, 'GET', `/deals?category=Shopping`)).some((d: any) => d.id === offer.id),
  ];
  await prisma.shop.update({ where: { id: shopId }, data: { isSponsored: true } });
  assert.deepEqual(await shown(), Array(6).fill(true));
  await suspend(400, { suspended: true });
  await suspend(200, { suspended: true, reason: 'Sold fakes' });
  await suspend(409, { suspended: true, reason: 'x' });
  assert.deepEqual(await shown(), Array(6).fill(false));
  await want(409, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A' }, ...ref() });
  const own = (await want(200, shop.token, 'GET', '/shops/my-shop')).shop;
  assert.deepEqual([own.status, own.suspendReason, own.isOpen], ['Suspended', 'Sold fakes', false]);
  await byShop(200, placed.id, 'accept');
  await byShop(200, placed.id, 'reject');
  await want(403, shop.token, 'DELETE', `/shops/${shopId}`);
  await want(403, shop.token, 'POST', '/deals', { title: 'x', discount: '5%', category: 'Shopping', merchantName: shop.business });
  await want(200, shop.token, 'PUT', '/shops/my-shop', { id: shopId, isPaused: false, status: 'Approved' });
  assert.equal((await want(200, shop.token, 'GET', '/shops/my-shop')).shop.status, 'Suspended');
  assert.ok((await want(200, admin.token, 'GET', '/shops/review')).suspended.some((s: any) => s.id === shopId));
  await suspend(200, { suspended: false });
  assert.deepEqual(await shown(), Array(6).fill(true));
  await want(200, shop.token, 'DELETE', `/deals/${offer.id}`);
});

test('a food licence that ends is announced, and after its last day the shop takes no orders', async () => {
  const { remindLicences } = await import('../src/services/shopReview');
  const set = (days: number) => prisma.shop.update({ where: { id: shopId }, data: { foodLicenceExpiry: inDays(days) } });
  const notices = (title: RegExp) => prisma.notification.findMany({ where: { userId: shop.id } }).then((all) => all.filter((x) => title.test(x.title)).length);
  const isOpen = async () => (await want(200, null, 'GET', `/shops/${shopId}`)).isOpen;
  await set(31);
  await remindLicences();
  assert.equal(await notices(/Renew your food licence/), 0);
  for (const [days, count] of [[30, 1], [7, 2], [0, 3]] as const) {
    await set(days);
    await Promise.all([remindLicences(), remindLicences()]);
    await remindLicences();
    assert.deepEqual([await notices(/Renew your food licence/), await isOpen()], [count, true], `${days} days`);
  }
  await set(-1);
  await remindLicences();
  assert.deepEqual([await notices(/licence expired/), await isOpen()], [1, false]);
  await want(409, customer.token, 'POST', '/orders', { shopId, items: [{ productId, quantity: 1 }], userLocation: { address: 'A' }, ...ref() });
  assert.ok((await want(200, admin.token, 'GET', '/shops/review')).withoutLicence.some((s: any) => s.id === shopId));
  await set(400);
  assert.equal(await isOpen(), true);
});

test('a shop that staff removed does not come back by itself', async () => {
  const seller = await partner('Removed', 'MERCHANT', 'Hardware');
  const { id } = (await want(200, seller.token, 'GET', '/shops/my-shop')).shop;
  await want(200, admin.token, 'DELETE', `/shops/${id}`);
  await want(404, seller.token, 'GET', '/shops/my-shop');
  await want(403, seller.token, 'POST', '/auth/switch-role', { role: 'MERCHANT' });
  assert.equal((await want(200, seller.token, 'GET', '/auth/profile')).role, 'CUSTOMER');
  assert.equal(await prisma.shop.count({ where: { ownerId: seller.id } }), 0);
});

test('a live server adds no invented shops', async () => {
  assert.equal(await prisma.shop.count({ where: { name: 'Renuka Appliances' } }), 0);
  assert.ok((await prisma.vehicleCategory.count()) > 0); // the lists it needs are there
});

// --- Bookings of home services ---

const HOME = { latitude: 14.7955, longitude: 75.4005 };
const WEEK = (open: string, close: string) => Array.from({ length: 7 }, () => ({ open, close }));
const slotAt = (days: number, time: string) => new Date(`${inDays(days)}T${time}:00+05:30`).toISOString();

/** A worker who can be booked: `north` is how many degrees from the customer, 0.01 is about 1.1 km. */
async function plumber(name: string, skill: string, north = 0, hours: unknown = WEEK('09:00', '17:00')) {
  const p = await partner(name, 'MANUAL_SERVICE_PROVIDER', skill);
  const { service } = await want(201, p.token, 'POST', '/services', { title: `${name} repairs`, category: skill, providerName: p.business, phone: p.phone, priceLabel: '₹200' });
  await want(200, p.token, 'PUT', '/service-bookings/availability', { hours, latitude: HOME.latitude + north, longitude: HOME.longitude });
  return { ...p, serviceId: service.id as string };
}
type Plumber = Awaited<ReturnType<typeof plumber>>;
const request = (w: Plumber, startsAt: string, more: object = {}) => ({ serviceId: w.serviceId, startsAt, address: '12 Temple Road', note: 'Kitchen tap', ...HOME, ...more });
const bookingOf = (status: number, who: Person, w: Plumber, startsAt: string, more: object = {}) =>
  want(status, who.token, 'POST', '/service-bookings', request(w, startsAt, more)).then((r) => r.booking);
const codes = (id: string) => prisma.serviceBooking.findUniqueOrThrow({ where: { id } });
const step = (status: number, who: Person, id: string, name: string, body: object = {}) => want(status, who.token, 'POST', `/service-bookings/${id}/${name}`, body).then((r) => r.booking);

test('customers find workers by skill and free time, the best rated first and then the nearest', async () => {
  const skill = `Roofing ${run}`;
  const find = (date = inDays(1), at: object | null = HOME, category = skill) =>
    want(200, null, 'GET', `/service-bookings/workers?${new URLSearchParams({ category, date, ...(at as any) })}`).then((r) => r.workers as any[]);
  const near = await plumber('Near', skill, 0.01);
  const farther = await plumber('Farther', skill, 0.05, WEEK('10:00', '13:00'));
  const best = await plumber('Best', skill, 0.1);
  await plumber('Away', skill, 0.5); // about 55 km
  await plumber('Painter', `Other ${run}`);
  await prisma.service.update({ where: { id: best.serviceId }, data: { rating: 4.9 } });
  const noHours = await partner('Nohours', 'MANUAL_SERVICE_PROVIDER', skill);
  const silent = (await want(201, noHours.token, 'POST', '/services', { title: 'Silent repairs', category: skill, providerName: noHours.business })).service;

  const found = await find();
  assert.deepEqual(found.map((w) => w.service.id), [best.serviceId, near.serviceId, farther.serviceId]);
  assert.deepEqual(found.map((w) => w.distanceKm), [11, 1, 5.5]);
  assert.deepEqual(found[2].slots, ['10:00', '11:00', '12:00'].map((t) => slotAt(1, t)));
  assert.ok(!/latitude|ownerId|password/.test(JSON.stringify(found)));
  assert.equal((await find(inDays(1), HOME, skill.toUpperCase())).length, 3);
  assert.equal((await find(inDays(1), null)).length, 4); // without a place nobody is too far away
  // Too late for today, or outside the days that can be booked
  for (const slot of (await find(inDays(0))).flatMap((w) => w.slots)) assert.ok(Date.parse(slot) > Date.now() + 59 * 60_000);
  for (const date of [inDays(-1), inDays(7), 'x', '']) await want(400, null, 'GET', `/service-bookings/workers?category=${encodeURIComponent(skill)}&date=${date}`);

  const listed = (await want(200, null, 'GET', `/services?category=${encodeURIComponent(skill)}`)) as any[];
  const takes = (id: string) => listed.find((s) => s.id === id).takesBookings;
  assert.deepEqual([takes(best.serviceId), takes(silent.id)], [true, false]);
  // A closed service and a worker without hours are not offered.
  await want(200, near.token, 'PATCH', `/services/${near.serviceId}/availability`, { isAvailable: false });
  await want(200, farther.token, 'PUT', '/service-bookings/availability', { hours: null });
  assert.deepEqual((await find()).map((w) => w.service.id), [best.serviceId]);
});

test('only an approved worker says when they work', async () => {
  const path = '/service-bookings/availability';
  const good = { hours: WEEK('09:00', '17:00'), ...HOME };
  await want(401, null, 'PUT', path, good);
  for (const p of [customer, shop, studio]) await want(403, p.token, 'PUT', path, good);
  for (const bad of [{ ...good, hours: [1] }, { ...good, hours: WEEK('9', '17:00') }, { hours: good.hours }, { ...good, latitude: 200 }, { ...good, latitude: 'x' }]) await want(400, worker.token, 'PUT', path, bad);
  assert.deepEqual((await want(200, worker.token, 'PUT', path, good)).hours, good.hours);
  assert.equal((await want(200, worker.token, 'GET', path)).latitude, HOME.latitude);
  await want(200, worker.token, 'PUT', path, { hours: null });
});

test('a booking goes from the request to done, with a code for the start and one for the end', async () => {
  const w = await plumber('Codes', `Codes ${run}`);
  const startsAt = slotAt(1, '10:00');
  const asked = await bookingOf(201, customer, w, startsAt);
  assert.deepEqual([asked.status, asked.startOtp, asked.finishOtp, asked.canCancel], ['REQUESTED', null, null, true]);
  const byWorker = async () => (await want(200, w.token, 'GET', '/service-bookings?as=worker')).bookings[0];
  const byCustomer = async () => (await want(200, customer.token, 'GET', '/service-bookings')).bookings.find((b: any) => b.id === asked.id);
  // Before accepting, the worker learns how far it is and not where.
  const request = await byWorker();
  assert.deepEqual([request.address, request.userPhone, request.latitude, request.note], [null, null, null, 'Kitchen tap']);
  await step(409, w, asked.id, 'start', { otp: '1234' });
  for (const name of ['accept', 'decline', 'start', 'finish']) for (const p of [customer, stranger, worker]) await step(404, p, asked.id, name);
  for (const name of ['cancel', 'rate']) for (const p of [w, stranger]) await step(404, p, asked.id, name, { rating: 5 });
  await want(401, null, 'POST', `/service-bookings/${asked.id}/accept`);

  const taken = await step(200, w, asked.id, 'accept');
  assert.deepEqual([taken.status, taken.address, taken.userPhone, taken.startOtp, taken.finishOtp], ['ACCEPTED', '12 Temple Road', customer.phone, null, null]);
  await step(409, w, asked.id, 'accept');
  const { startOtp, finishOtp } = await codes(asked.id);
  assert.notEqual(startOtp, finishOtp);
  assert.deepEqual([(await byCustomer()).startOtp, (await byCustomer()).finishOtp], [startOtp, null]);
  await step(409, w, asked.id, 'finish', { otp: finishOtp });
  await step(400, w, asked.id, 'start', { otp: finishOtp });
  await step(400, w, asked.id, 'start', {});
  assert.equal((await step(200, w, asked.id, 'start', { otp: startOtp })).status, 'STARTED');
  assert.deepEqual([(await byCustomer()).startOtp, (await byCustomer()).finishOtp, (await byCustomer()).canCancel], [null, finishOtp, false]);
  assert.equal((await byWorker()).finishOtp, null);
  await step(409, customer, asked.id, 'cancel');
  await step(409, customer, asked.id, 'rate', { rating: 5 });
  await step(400, w, asked.id, 'finish', { otp: startOtp });
  assert.equal((await step(200, w, asked.id, 'finish', { otp: finishOtp })).status, 'COMPLETED');

  // The stars are on all services of the worker, also on one added later.
  await step(400, customer, asked.id, 'rate', { rating: 6 });
  await step(400, customer, asked.id, 'rate', {});
  await step(200, customer, asked.id, 'rate', { rating: 4, feedback: 'Good' });
  await step(409, customer, asked.id, 'rate', { rating: 1 });
  const later = (await want(201, w.token, 'POST', '/services', { title: 'Later repairs', category: 'Codes', providerName: w.business })).service;
  for (const id of [w.serviceId, later.id]) assert.deepEqual((({ rating, reviewCount }) => [rating, reviewCount])(await prisma.service.findUniqueOrThrow({ where: { id } })), [4, 1]);
  // No code is ever in a message, where the worker could read it without being there.
  const notices = await prisma.notification.findMany({ where: { userId: { in: [w.id, customer.id] }, type: 'service' } });
  assert.ok(notices.length >= 5 && notices.every((x) => !x.message.includes(startOtp) && !x.message.includes(finishOtp)));
});

test('two customers never get the same hour of a worker', async () => {
  const skill = `Race ${run}`;
  const w = await plumber('Race', skill);
  const startsAt = slotAt(2, '11:00');
  const answers = await Promise.all([customer, stranger, buyer, customer, stranger, buyer].map((p) => call(p.token, 'POST', '/service-bookings', request(w, startsAt, { userPhone: '9000000000' }))));
  const open = await prisma.serviceBooking.findMany({ where: { workerId: w.id } });
  assert.equal(open.length, 1);
  // The winner sent it twice and gets the same booking twice.
  for (const r of answers) assert.ok(r.status === 409 || (r.status === 201 && r.data.booking.id === open[0].id), JSON.stringify(r.data));
  const slots = async () => (await want(200, null, 'GET', `/service-bookings/workers?category=${encodeURIComponent(skill)}&date=${inDays(2)}`)).workers[0].slots as string[];
  assert.ok(!(await slots()).includes(startsAt));
  await step(200, w, open[0].id, 'decline', { reason: 'Ill' });
  assert.ok((await slots()).includes(startsAt));
  const again = await bookingOf(201, customer, w, startsAt);
  // Accepting and cancelling at the same moment: one of them wins.
  const both = await Promise.all([call(w.token, 'POST', `/service-bookings/${again.id}/accept`), call(customer.token, 'POST', `/service-bookings/${again.id}/cancel`, { reason: 'x' })]);
  const { status } = await codes(again.id);
  assert.ok(both.some((r) => r.status === 200));
  assert.equal(status, both[1].status === 200 ? 'CANCELLED' : 'ACCEPTED');
  if (status === 'ACCEPTED') await step(200, customer, again.id, 'cancel');
});

test('only hours the worker offers can be booked, near enough and not without end', async () => {
  const customer = await person('Limited'); // the others have used up their requests for this hour
  const w = await plumber('Limits', `Limits ${run}`);
  for (const bad of [slotAt(1, '08:00'), slotAt(1, '17:00'), slotAt(1, '10:30'), slotAt(-1, '10:00'), slotAt(7, '10:00'), 'x', new Date(Date.now() + 30 * 60_000).toISOString()]) await bookingOf(409, customer, w, bad);
  for (const more of [{ address: ' ' }, { latitude: null }, { latitude: 95 }, { address: { a: 1 } }]) await bookingOf(400, customer, w, slotAt(1, '10:00'), more);
  await bookingOf(409, customer, w, slotAt(1, '10:00'), { latitude: HOME.latitude + 0.5 });
  await bookingOf(404, customer, w, slotAt(1, '10:00'), { serviceId: 'nope' });
  await bookingOf(400, w, w, slotAt(1, '10:00'));
  await want(401, null, 'POST', '/service-bookings', request(w, slotAt(1, '10:00')));
  const made = [];
  for (const time of ['09:00', '10:00', '11:00', '12:00', '13:00']) made.push(await bookingOf(201, customer, w, slotAt(3, time)));
  await bookingOf(409, customer, w, slotAt(3, '14:00'));
  for (const b of made) await step(200, customer, b.id, 'cancel');
  await bookingOf(201, customer, w, slotAt(3, '14:00')).then((b) => step(200, customer, b.id, 'cancel'));
});

test('the codes of a booking cannot be guessed', async () => {
  const customer = await person('Guessed'); // the others have used up their requests for this hour
  const w = await plumber('Guesser', `Guesser ${run}`);
  const { id } = await bookingOf(201, customer, w, slotAt(1, '12:00'));
  await step(200, w, id, 'accept');
  const { startOtp } = await codes(id);
  const wrong = startOtp === '1111' ? '2222' : '1111';
  const tries = await Promise.all(Array.from({ length: 12 }, () => call(w.token, 'POST', `/service-bookings/${id}/start`, { otp: wrong })));
  assert.equal(tries.filter((r) => r.status === 400).length, 8);
  await step(429, w, id, 'start', { otp: startOtp });
  await step(200, w, id, 'decline');
});

test('a request waits for the working time of the worker, and no booking stays open for ever', async () => {
  const { answerTime, endForgottenBookings } = await import('../src/services/bookings');
  const at = (time: string) => Date.parse(`2027-01-04T${time}:00+05:30`);
  const until = (asked: string, starts: string) => answerTime(WEEK('09:00', '17:00'), at(asked), at(starts)).getTime();
  assert.equal(until('10:00', '15:00'), at('10:30'));
  assert.equal(until('03:00', '15:00'), at('09:30')); // the night does not count
  assert.equal(until('03:00', '09:00'), at('09:00')); // never later than the start

  const customer = await person('Waiting'); // the others have used up their requests for this hour
  const w = await plumber('Forgetful', `Forgetful ${run}`);
  const ids: string[] = [];
  for (const time of ['09:00', '10:00', '11:00', '12:00']) ids.push((await bookingOf(201, customer, w, slotAt(1, time))).id);
  const [unanswered, unstarted, unfinished, fine] = ids;
  const past = new Date(Date.now() - 25 * 60 * 60_000);
  for (const id of [unstarted, unfinished]) await step(200, w, id, 'accept');
  await step(200, w, unfinished, 'start', { otp: (await codes(unfinished)).startOtp });
  await prisma.serviceBooking.update({ where: { id: unanswered }, data: { answerBy: past } });
  await prisma.serviceBooking.update({ where: { id: unstarted }, data: { startsAt: past } });
  await prisma.serviceBooking.update({ where: { id: unfinished }, data: { startedAt: past } });
  await step(409, w, unanswered, 'accept'); // too late, also before the clean-up ran
  await Promise.all([endForgottenBookings(), endForgottenBookings()]);
  assert.deepEqual(await Promise.all(ids.map(async (id) => (await codes(id)).status)), ['CANCELLED', 'CANCELLED', 'COMPLETED', 'REQUESTED']);
  assert.equal(await prisma.notification.count({ where: { userId: customer.id, title: '⌛ No answer from the worker', message: { contains: 'Forgetful repairs' } } }), 1);

  // Nobody leaves while the other side waits.
  await want(409, w.token, 'DELETE', '/auth/role-account', { role: 'MANUAL_SERVICE_PROVIDER' });
  await want(409, w.token, 'DELETE', '/auth/account');
  await want(409, customer.token, 'DELETE', '/auth/account');
  await step(200, w, fine, 'decline');
  await want(200, w.token, 'DELETE', '/auth/role-account', { role: 'MANUAL_SERVICE_PROVIDER' });
  assert.equal(await prisma.workerProfile.count({ where: { userId: w.id } }), 0);
  await want(403, w.token, 'PUT', '/service-bookings/availability', { hours: WEEK('09:00', '17:00'), ...HOME });
});

// --- Services with a fixed price and the worker who is sent ---

/** A kind of work that nobody else in these tests does, far from the other workers */
const SOUTH = { latitude: 12.3, longitude: 76.6 };
const homeService = async (more: object = {}) => (await want(201, admin.token, 'POST', '/service-bookings/services', { skill: 'carpenter', name: `Work ${run} ${n++}`, description: 'x', price: 199, ...more })).service;
async function carpenter(name: string, rating: number | null, hours: unknown = WEEK('09:00', '17:00'), title = 'Carpenter') {
  const p = await partner(name, 'MANUAL_SERVICE_PROVIDER', 'Carpentry');
  const { service } = await want(201, p.token, 'POST', '/services', { title, category: 'Carpentry', providerName: p.business, phone: p.phone, priceLabel: '₹200' });
  await want(200, p.token, 'PUT', '/service-bookings/availability', { hours, ...SOUTH });
  await prisma.service.update({ where: { id: service.id }, data: { rating } });
  return p;
}
const order = (service: { id: string; price: number }, startsAt: string, more: object = {}) => ({ homeServiceId: service.id, price: service.price, startsAt, address: '5 Lake Road', ...SOUTH, ...more });
const asked = (who: Person) => want(200, who.token, 'GET', '/service-bookings?as=worker').then((r) => r.bookings as any[]);
const mine = (who: Person, id: string) => want(200, who.token, 'GET', '/service-bookings').then((r) => r.bookings.find((b: any) => b.id === id));
const timesOf = (service: { id: string }, day: number, at: object = SOUTH) =>
  want(200, null, 'GET', `/service-bookings/times?${new URLSearchParams({ homeServiceId: service.id, date: inDays(day), ...(at as any) })}`).then((r) => r.times as string[]);

test('staff look after the services and their prices, customers only read them', async () => {
  await prisma.workerProfile.deleteMany({ where: { latitude: SOUTH.latitude } }); // of an earlier run with this database
  const list = (await want(200, null, 'GET', '/service-bookings/services')).services as any[];
  const tap = list.find((s) => s.name === 'Tap repair');
  assert.deepEqual([tap.priceLabel, tap.group, tap.skillName, tap.workers], ['From ₹129', 'plumber-carpenter', 'Plumber', undefined]);
  assert.equal(new Set(list.map((s) => s.name)).size, list.length);
  const good = { skill: 'plumber', name: `Pump ${run}`, description: '', price: 1250, priceFrom: false, hours: 2 };
  for (const p of [customer, shop, worker]) {
    await want(403, p.token, 'GET', '/service-bookings/services/all');
    await want(403, p.token, 'POST', '/service-bookings/services', good);
    await want(403, p.token, 'PATCH', `/service-bookings/services/${tap.id}`, { price: 1 });
  }
  await want(401, null, 'PATCH', `/service-bookings/services/${tap.id}`, { price: 1 });
  for (const bad of [{ price: 0 }, { price: '99' }, { price: 99.5 }, { price: undefined }, { skill: 'pilot' }, { name: ' ' }, { hours: 11 }, { priceFrom: 'yes' }, { name: 'Whisky shop' }]) await want(400, admin.token, 'POST', '/service-bookings/services', { ...good, ...bad });
  const { service } = await want(201, admin.token, 'POST', '/service-bookings/services', good);
  assert.equal(service.priceLabel, '₹1,250');
  await want(409, admin.token, 'POST', '/service-bookings/services', { ...good, name: good.name.toUpperCase() });
  await want(404, admin.token, 'PATCH', '/service-bookings/services/nope', { price: 5 });
  await want(400, admin.token, 'PATCH', `/service-bookings/services/${service.id}`, {});
  const changed = (await want(200, admin.token, 'PATCH', `/service-bookings/services/${service.id}`, { price: 1300, isActive: false })).service;
  assert.deepEqual([changed.price, changed.isActive, changed.name, changed.hours], [1300, false, good.name, 2]);
  assert.ok(!(await want(200, null, 'GET', '/service-bookings/services')).services.some((s: any) => s.id === service.id));
  assert.ok((await want(200, admin.token, 'GET', '/service-bookings/services/all')).services.some((s: any) => s.id === service.id));
  await want(404, customer.token, 'POST', '/service-bookings', order(changed, slotAt(1, '10:00')));
});

test('what a worker offers says which services they get', async () => {
  const { skillsOf } = await import('../src/services/homeServices');
  const of = (title: string, category = '') => skillsOf({ title, category }).sort().join();
  assert.deepEqual([
    of('AC repair and cleaning', 'Electrician'), of('Ramesh Works', 'Plumbing'), of('Handyman & General Appliance Maintenance', 'General'), of('Full house cleaning and pest control', 'Cleaning'),
    of('Gents salon', 'Salon'), of('Bridal make-up', 'Salon'), of('Men & Women Grooming', 'Salon'), of('Something', 'Others'), of('RO water purifier'), of('Water leak repair', 'Plumber'),
  ], ['ac', 'plumber', 'appliance', 'cleaning,pest', 'salon-men', 'salon-women', 'salon-men,salon-women', '', 'purifier', 'plumber']);
});

test('the best rated free worker gets the request, and the next one when they decline or do not answer', async () => {
  const { endForgottenBookings } = await import('../src/services/bookings');
  const customer = await person('Assigned');
  const service = await homeService();
  const [third, best, second] = [await carpenter('Third', null), await carpenter('Best1', 4.9), await carpenter('Second', 4.5)];
  const startsAt = slotAt(1, '10:00');
  assert.ok((await timesOf(service, 1)).includes(startsAt));
  assert.deepEqual(await timesOf(service, 1, HOME), []); // everybody is too far away

  const made = (await want(201, customer.token, 'POST', '/service-bookings', order(service, startsAt))).booking;
  // The customer does not learn who was asked.
  assert.deepEqual([made.status, made.searching, made.workerName, made.workerPhone, made.answerBy, made.priceLabel], ['REQUESTED', true, 'Finding a worker', null, null, '₹199']);
  assert.ok(!/asked|workerId/.test(JSON.stringify(made)) && !JSON.stringify(made).includes('Best1'));
  assert.deepEqual([(await asked(best)).length, (await asked(second)).length], [1, 0]);

  const gone = await step(200, best, made.id, 'decline', { reason: 'Ill' });
  assert.deepEqual([gone.status, gone.endReason, gone.address], ['CANCELLED', 'you passed it on: Ill', null]);
  assert.deepEqual([(await asked(best)).length, (await asked(second)).length], [0, 1]);
  await step(404, best, made.id, 'accept');
  const taken = await step(200, second, made.id, 'accept');
  assert.equal(taken.address, '5 Lake Road');
  const seen = await mine(customer, made.id);
  assert.deepEqual([seen.workerName, seen.workerRating, seen.searching], [second.business, 4.5, false]);

  // Something comes up after accepting: the next one, with another start code.
  await step(200, second, made.id, 'decline');
  const again = await mine(customer, made.id);
  assert.deepEqual([again.status, again.workerName, again.startOtp], ['REQUESTED', 'Finding a worker', null]);
  assert.equal(await prisma.notification.count({ where: { userId: customer.id, title: '🔄 We are finding another worker' } }), 1);
  // Nobody is left after the last one stays silent.
  assert.equal((await asked(third)).length, 1);
  await prisma.serviceBooking.update({ where: { id: made.id }, data: { answerBy: new Date(Date.now() - 1000) } });
  await step(409, third, made.id, 'accept');
  await Promise.all([endForgottenBookings(), endForgottenBookings()]);
  const ended = await mine(customer, made.id);
  assert.deepEqual([ended.status, ended.endReason, ended.workerName], ['CANCELLED', 'no worker is free at that time', 'No worker']);
  assert.equal(await prisma.notification.count({ where: { userId: customer.id, title: '❌ No worker is free' } }), 1);

  // A request nobody answers goes on by itself, also with two clean-ups at once.
  const silent = (await want(201, customer.token, 'POST', '/service-bookings', order(service, slotAt(1, '12:00')))).booking;
  await prisma.serviceBooking.update({ where: { id: silent.id }, data: { answerBy: new Date(Date.now() - 1000) } });
  await Promise.all([endForgottenBookings(), endForgottenBookings()]);
  const row = await codes(silent.id);
  assert.deepEqual([row.status, row.workerId, row.asked], ['REQUESTED', second.id, [best.id]]);
  await step(200, customer, silent.id, 'cancel');
  assert.equal((await asked(second))[0].status, 'CANCELLED');
  for (const p of [third, best, second]) await want(200, p.token, 'PUT', '/service-bookings/availability', { hours: null });
});

test('many customers at once get different workers, and nobody is sent to two places', async () => {
  const [one, two] = [await carpenter('Busy1', 5), await carpenter('Busy2', 4.8)];
  const long = await homeService({ hours: 3, price: 900 });
  const short = await homeService();
  const people = await Promise.all(['Many1', 'Many2', 'Many3'].map(person));
  const startsAt = slotAt(2, '10:00');
  const tries = await Promise.all([...people, ...people].map((p) => call(p.token, 'POST', '/service-bookings', order(long, startsAt))));
  const open = await prisma.serviceBooking.findMany({ where: { homeServiceId: long.id } });
  assert.deepEqual(open.map((b) => b.workerId).sort(), [one.id, two.id].sort());
  assert.equal(new Set(open.map((b) => b.userId)).size, 2); // two taps, one booking
  for (const r of tries) assert.ok(r.status === 409 || (r.status === 201 && open.some((b) => b.id === r.data.booking.id)), JSON.stringify(r.data));
  // Three hours of work block three hours, also for the app that books a certain worker.
  const free = await timesOf(short, 2);
  assert.deepEqual(['09:00', '10:00', '11:00', '12:00', '13:00'].map((t) => free.includes(slotAt(2, t))), [true, false, false, false, true]);
  assert.deepEqual((await timesOf(long, 2)).map((t) => t), [slotAt(2, '13:00'), slotAt(2, '14:00')]);
  const listing = await prisma.service.findFirstOrThrow({ where: { ownerId: one.id } });
  const late = await person('Late');
  await want(409, late.token, 'POST', '/service-bookings', { serviceId: listing.id, startsAt: slotAt(2, '11:00'), address: 'x', ...SOUTH });
  await want(409, late.token, 'POST', '/service-bookings', order(short, slotAt(2, '12:00')));
  // The price on the page has to be the price now.
  await want(409, late.token, 'POST', '/service-bookings', order({ ...short, price: 1 }, slotAt(2, '13:00')));
  await want(409, late.token, 'POST', '/service-bookings', order(short, slotAt(2, '10:30')));
  // Workers never get their own request.
  const own = (await want(201, one.token, 'POST', '/service-bookings', order(short, slotAt(2, '14:00')))).booking;
  assert.equal((await codes(own.id)).workerId, two.id);
});

test('staff add a shop, and its owner gets it', async () => {
  const owner = await person('Owner');
  const body = (more: object = {}) => ({ name: `Hardware ${run} ${n++}`, category: 'Hardware', address: 'Main Road, Haveri', phone: '98450 12345', ownerEmail: owner.email.toUpperCase(), ...more });
  for (const p of [customer, shop, worker]) await want(403, p.token, 'POST', '/shops', body());
  await want(401, null, 'POST', '/shops', body());
  for (const bad of [{ name: '' }, { phone: '123' }, { ownerEmail: 'x' }, { category: 'Liquor shop' }, { category: 'Grocery' }, { imageUrl: 'x' }, { latitude: 95, longitude: 3 }]) await want(400, admin.token, 'POST', '/shops', body(bad));
  await want(409, admin.token, 'POST', '/shops', body({ ownerEmail: admin.email }));
  await want(409, admin.token, 'POST', '/shops', body({ ownerEmail: shop.email }));
  await want(409, admin.token, 'POST', '/shops', body({ name: shop.business }));

  const { shop: made, hasOwner } = await want(201, admin.token, 'POST', '/shops', body());
  assert.equal(hasOwner, true);
  const own = (await want(200, owner.token, 'GET', '/shops/my-shop')).shop;
  assert.deepEqual([own.id, own.isPaused, own.ownerEmail], [made.id, false, undefined]);
  await want(201, owner.token, 'POST', '/shops/my-shop/products', { name: 'Hammer', price: 200, stock: 5 });
  await want(409, admin.token, 'POST', '/shops', body());

  // Without an account it is closed until somebody proves the address.
  const email = `later.${run}@example.test`;
  const food = body({ name: `Bakery ${run}`, category: 'Bakery', ownerEmail: email, ...licence() });
  const waiting = await want(201, admin.token, 'POST', '/shops', food);
  assert.equal(waiting.hasOwner, false);
  await want(409, admin.token, 'POST', '/shops', body({ ownerEmail: email }));
  const publicly = await want(200, null, 'GET', `/shops/${waiting.shop.id}`);
  assert.equal(publicly.isOpen, false);
  assert.ok(!JSON.stringify(publicly).includes('ownerEmail'));
  const later = await person('Later');
  const row = await prisma.shop.findUniqueOrThrow({ where: { id: waiting.shop.id }, omit: { ownerId: false, ownerEmail: false } });
  assert.deepEqual([row.ownerId, row.ownerEmail, row.isPaused], [later.id, null, false]);
  assert.equal((await want(200, later.token, 'GET', '/auth/profile')).role, 'MERCHANT');
});

test('a customer saves at most 10 addresses, and nobody else sees or changes them', async () => {
  const [home, other] = [await person('Resident'), await person('Neighbour')];
  const at = (name: string, more: object = {}) => ({ name, address: `${name}, Station Road, Haveri`, latitude: 14.79, longitude: 75.4, ...more });
  await want(401, null, 'GET', '/addresses');
  await want(401, null, 'POST', '/addresses', at('Home'));
  for (const bad of [{ name: ' ' }, { address: '' }, { address: 7 }, { latitude: null }, { latitude: 95 }, { longitude: 'x' }]) await want(400, home.token, 'POST', '/addresses', at('Home', bad));

  // The first one is the default, and a double tap saves it once.
  const twice = await Promise.all([1, 2].map(() => want(201, home.token, 'POST', '/addresses', at('Home', { userId: other.id, id: 'x' }))));
  assert.equal(twice[0].address.id, twice[1].address.id);
  const [first] = (await want(200, home.token, 'GET', '/addresses')).addresses;
  assert.deepEqual(first, { ...at('Home'), id: first.id, isDefault: true });

  // Twelve more at once: nine fit.
  const many = await Promise.all(Array.from({ length: 12 }, (_, i) => call(home.token, 'POST', '/addresses', at(`Place ${i}`, { isDefault: true }))));
  assert.deepEqual([201, 409].map((status) => many.filter((r) => r.status === status).length), [9, 3]);
  assert.match(many.find((r) => r.status === 409)!.data.error, /10 saved addresses/);
  let list = (await want(200, home.token, 'GET', '/addresses')).addresses;
  const defaults = () => list.filter((a: any) => a.isDefault).map((a: any) => a.id);
  assert.deepEqual([list.length, defaults().length], [10, 1]);

  // Only the owner
  await want(404, other.token, 'PATCH', `/addresses/${first.id}`, { name: 'Mine' });
  await want(404, other.token, 'DELETE', `/addresses/${first.id}`);
  assert.deepEqual((await want(200, other.token, 'GET', '/addresses')).addresses, []);

  // What is not sent stays; the default moves, and never goes away.
  await want(400, home.token, 'PATCH', `/addresses/${first.id}`, { address: ' ' });
  const changed = (await want(200, home.token, 'PATCH', `/addresses/${first.id}`, { name: 'Parents', isDefault: true })).address;
  assert.deepEqual(changed, { ...at('Home'), name: 'Parents', id: first.id, isDefault: true });
  list = (await want(200, home.token, 'PATCH', `/addresses/${first.id}`, { isDefault: false })).addresses;
  assert.deepEqual(defaults(), [first.id]);
  list = (await want(200, home.token, 'DELETE', `/addresses/${first.id}`)).addresses;
  assert.deepEqual([list.length, defaults()], [9, [list[0].id]]);
  await want(404, home.token, 'DELETE', `/addresses/${first.id}`);

  await want(200, home.token, 'DELETE', '/auth/account');
  assert.equal(await prisma.savedAddress.count({ where: { userId: home.id } }), 0);
});
