/** Several processes have to answer like one. Needs a local database. */
import assert from 'node:assert/strict';
import cluster from 'node:cluster';
import http from 'node:http';
import { before, test } from 'node:test';
import jwt from 'jsonwebtoken';

const secret = 'only-for-the-local-workers-test';
const port = Number(process.env.TEST_PORT || 5055) + 1;
if (!['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL || 'postgresql://none').hostname)) throw new Error('DATABASE_URL must be a local test database');
Object.assign(process.env, {
  FLAGSMITH_ENVIRONMENT_KEY: 'test-key', FLAGSMITH_API_URL: `http://127.0.0.1:${port + 80}/api/v1/`, MIDDLEWARE_KEY: 'only-for-the-local-test',
  JWT_SECRET: secret, IDENTITY_KEY: 'only-for-the-local-test-identity-key', PORT: String(port), WORKERS: '3', LOG_FORMAT: 'json', METRICS_PORT: String(port + 40), MY_EMAIL: '', MY_PASSWORD: '', CLOUDFLARE_ACCOUNT_ID: '', CLOUDFLARE_API_TOKEN: '', FIREBASE_SERVICE_ACCOUNT_KEY: '',
});

/** Always on a new connection: they go to the processes in turn, so three calls reach all three. */
const call = (method: string, path: string, body?: object, token?: string) => new Promise<{ status: number; cache: unknown; data: any }>((done, fail) => {
  const req = http.request({
    host: '127.0.0.1', port, path: `/api${path}`, method, agent: false,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  }, (res) => {
    let text = '';
    res.on('data', (part) => { text += part; });
    res.on('end', () => done({ status: res.statusCode!, cache: res.headers['x-cache'], data: JSON.parse(text) }));
  });
  req.on('error', fail);
  req.end(body && JSON.stringify(body));
});
const six = async (path: string) => { const all = []; for (let i = 0; i < 6; i++) all.push(await call('GET', path)); return all; };
async function until(what: string, check: () => Promise<boolean>, seconds = 5) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await check().catch(() => false)) return;
  assert.fail(`Never happened: ${what}`);
}

// Stands in for Flagsmith: rides, offers and digital services are off in the phone app, the others only on the website.
const OFF = ['transport_booking_app', 'offers_app', 'digital_services_app', 'store_orders_web', 'service_booking_web'];
const flagsmith = http.createServer((req, res) => {
  const known = req.url === '/api/v1/flags/' && req.headers['x-environment-key'] === 'test-key';
  res.writeHead(known ? 200 : 404).end(JSON.stringify(['transport_booking', ...OFF].map((name) => ({ enabled: !OFF.includes(name), feature: { name } }))));
});

const run = Date.now().toString(36);
let shopId: string, productId: string, owner: string, admin: string;

before(async () => {
  await new Promise<void>((done) => flagsmith.listen(port + 80, '127.0.0.1', done));
  const { prisma } = await import('../src/lib/prisma');
  await import('../src/server');
  await until('the server answers', async () => (await call('GET', '/health')).status === 200, 60);
  const person = async (name: string, role: 'MERCHANT' | 'SUPER_ADMIN') => {
    const { id } = await prisma.user.create({ data: { email: `${name}.${run}@example.test`, password: 'no-login', role, isVerified: true } });
    return { id, token: jwt.sign({ id }, secret) };
  };
  const [merchant, staff] = [await person('workers-shop', 'MERCHANT'), await person('workers-staff', 'SUPER_ADMIN')];
  [owner, admin] = [merchant.token, staff.token];
  shopId = (await prisma.shop.create({ data: { name: `Workers ${run}`, location: 'x', phone: '9000000000', ownerId: merchant.id } })).id;
  productId = (await prisma.product.create({ data: { shopId, name: 'Rice', price: 10 } })).id;
});

test('a change clears the cached answers of every process', async () => {
  assert.equal(Object.keys(cluster.workers!).length, 3);
  const path = `/shops/${shopId}/products`;
  for (const price of [11, 12, 13]) {
    await until('all processes have it cached', async () => (await six(path)).every((r) => r.cache === 'HIT'));
    assert.equal((await call('PUT', `/shops/${shopId}/products/${productId}`, { price }, owner)).status, 200);
    await until(`all processes say ${price}`, async () => (await six(path)).every((r) => r.data[0].price === price), 1);
  }
});

test('the switches of the phone app stop only the phone app', async () => {
  assert.deepEqual((await call('GET', '/features')).data, { store_orders: true, service_booking: true, transport_booking: false, digital_services: false, offers: false });
  const refused = await call('POST', '/transport/book', {}, owner);
  assert.deepEqual([refused.status, refused.data.error], [409, 'Transport bookings are paused right now. Please try again later.']);
  for (const path of ['/orders', '/service-bookings']) assert.equal((await call('POST', path, {})).status, 401); // passed the switch, stopped at the login check
  const website = await fetch(`http://127.0.0.1:${port}/api/transport/book`, { method: 'POST', headers: { 'x-middleware-key': 'only-for-the-local-test' } });
  assert.equal(website.status, 401);
  // Lists are empty in the app, also in old versions of it. The website and the dashboards still get them.
  const { prisma } = await import('../src/lib/prisma');
  const merchantName = `Offers ${run}`;
  await prisma.deal.create({ data: { title: 'Half price', discount: '50%', category: 'Food', merchantName } });
  await prisma.digitalServiceProvider.create({ data: { name: merchantName, serviceType: 'Website', priceLabel: '₹999' } });
  for (const [list, own] of [['/deals', 'merchantName'], ['/marketplace/digital-providers', 'providerName']]) {
    const asWebsite = await (await fetch(`http://127.0.0.1:${port}/api${list}`, { headers: { 'x-middleware-key': 'only-for-the-local-test' } })).json() as any[];
    assert.ok(asWebsite.some((entry) => [entry.merchantName, entry.name].includes(merchantName)), list);
    assert.deepEqual((await call('GET', list)).data, [], list);
    assert.equal((await call('GET', `${list}?${own}=${encodeURIComponent(merchantName)}`)).data.length, 1, list);
    assert.ok((await call('GET', `${list}?all=true`)).data.length, list);
  }
  assert.deepEqual((await call('GET', '/marketplace/digital-services')).data, []);
});

test('a setting changed in one process counts in all', async () => {
  for (const showShopPhone of [true, false]) {
    assert.equal((await call('PUT', '/admin/phone-settings', { showShopPhone }, admin)).status, 200);
    await until(`all processes say ${showShopPhone}`, async () => (await six(`/shops/${shopId}`)).every((r) => r.data.showPhone === showShopPhone), 1);
  }
});

test('the numbers for Grafana are those of all processes together, and say how the jobs do', async () => {
  const numbers = async () => (await fetch(`http://127.0.0.1:${port + 40}`)).text();
  const count = async () => Number(/http_request_seconds_count\{method="GET",route="\/api\/shops\/:id",status="200"\} (\d+)/.exec(await numbers())?.[1] ?? 0);
  const before = await count();
  await six(`/shops/${shopId}`);
  await until('six more are counted', async () => (await count()) === before + 6);
  const { prisma } = await import('../src/lib/prisma');
  const orders = await prisma.order.count({ where: { createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
  const shown = [...(await numbers()).matchAll(/citylinks_orders_last_day\{status="\w+"\} (\d+)/g)].map((m) => Number(m[1]));
  assert.equal(shown.length, 6);
  assert.equal(shown.reduce((a, b) => a + b), orders);
});

test('attempts are counted over all processes, also when they come at once', async () => {
  const guess = () => call('POST', '/auth/login', { email: `nobody.${run}@example.test`, password: 'wrong-pass' });
  const statuses = (await Promise.all(Array.from({ length: 30 }, guess))).map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 429).length, 20, statuses.join());
});

test('a process that stops is replaced', async () => {
  const first = Object.values(cluster.workers!)[0]!;
  first.process.kill();
  await until('three processes again', async () => {
    const now = Object.values(cluster.workers!);
    return now.length === 3 && !now.includes(first) && now.every((w) => (w as any).state === 'listening');
  }, 30);
  assert.ok((await six('/health')).every((r) => r.status === 200));
});
