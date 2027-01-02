/** Several processes have to answer like one. Needs a local database. */
import assert from 'node:assert/strict';
import cluster from 'node:cluster';
import http from 'node:http';
import { before, test } from 'node:test';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';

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

/** One phone on the live connection, with everything it was told */
async function phone(token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/live`);
  const heard: any[] = [];
  let closed = 0;
  socket.on('message', (data) => heard.push(JSON.parse(String(data))));
  socket.on('close', (code) => { closed = code; });
  socket.on('error', () => {});
  await new Promise((done) => { socket.once('open', done); socket.once('close', done); });
  const say = (message: object) => socket.send(JSON.stringify(message));
  say({ type: 'hello', token });
  await until('an answer to the sign-in', async () => heard.length > 0 || closed > 0);
  const of = (type: string) => heard.filter((m) => m.type === type);
  const watch = async (ride: string) => { say({ type: 'watch', ride }); await until('an answer about the ride', async () => of('watching').length + of('no').length > 0); };
  return { socket, heard, of, say, watch, closed: () => closed };
}

test('a ride is live in every process, and only for its two people', async () => {
  const { prisma } = await import('../src/lib/prisma');
  const { moveRide } = await import('../src/services/rides');
  const person = async (name: string) => {
    const { id } = await prisma.user.create({ data: { email: `${name}.${run}@example.test`, password: 'no-login', isVerified: true } });
    return { id, token: jwt.sign({ id }, secret) };
  };
  const [passenger, driver, stranger] = [await person('live-passenger'), await person('live-driver'), await person('live-stranger')];
  const provider = await prisma.transportProvider.create({ data: { name: 'Live', type: 'passenger', vehicleType: 'Car', phone: '9000000001', location: 'x', fareLabel: 'x', userId: driver.id } });
  const ride = (await prisma.rideBooking.create({ data: {
    userId: passenger.id, driverId: provider.id, pickupAddress: 'A', destinationAddress: 'B', distanceKm: 1, ratePerKm: 1, totalFare: 1, status: 'REQUESTED',
  } })).id;

  assert.equal((await phone(jwt.sign({ id: passenger.id }, 'another secret'))).closed(), 4401);
  const other = await phone(stranger.token);
  await other.watch(ride);
  assert.deepEqual(other.of('no').map((m) => m.error), ['Ride booking not found']);

  // Six phones of the passenger, so that every process has one
  const phones = await Promise.all(Array.from({ length: 6 }, () => phone(passenger.token)));
  const car = await phone(driver.token);
  await Promise.all([...phones, car].map((one) => one.watch(ride)));
  const all = (type: string, count: number) => async () => phones.every((one) => one.of(type).length === count);
  const drive = (lat: number) => car.say({ type: 'position', ride, lat, lng: 75.4, heading: 90 });

  drive(14.7); // nobody accepted yet: where the driver is stays private
  await until('the early position is refused', async () => car.of('no').length === 1);
  assert.equal((await call('POST', `/transport/bookings/${ride}/accept`, {}, driver.token)).status, 200);
  await until('all know that it is accepted', async () => phones.every((one) => one.of('ride').at(-1)?.status === 'ACCEPTED'), 2);
  assert.ok(await all('position', 0)());

  phones[0].say({ type: 'position', ride, lat: 1, lng: 1 }); // the passenger cannot move the car
  other.say({ type: 'position', ride, lat: 1, lng: 1 });
  drive(95);
  drive(14.8);
  await until('all see the car', all('position', 1), 2);
  assert.ok(phones.every((one) => one.of('position')[0].lat === 14.8 && one.of('position')[0].heading === 90));
  drive(14.81); // too soon after the last one
  const late = await phone(passenger.token);
  await late.watch(ride);
  await until('someone who comes later sees the last place', async () => late.of('position').length === 1, 2);
  assert.equal(late.of('position')[0].lat, 14.8);

  const text = '💬'.repeat(500);
  assert.equal((await call('POST', `/transport/bookings/${ride}/messages`, { text }, driver.token)).status, 200);
  await until('the message is everywhere', all('message', 1), 2);
  assert.ok(phones[3].of('message')[0].message.text === text);
  assert.equal(car.of('message').length, 1);

  // News gets lost with the connection between the processes. Everybody is told to load again.
  await prisma.$executeRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE (query LIKE 'LISTEN%' OR query LIKE 'SELECT pg_notify%') AND datname = current_database()`;
  await until('everybody loads again', async () => phones.every((one) => one.of('again').length >= 1), 5);

  await until('the next position is not too soon', async () => { await new Promise((r) => setTimeout(r, 1600)); return true; });
  drive(14.82);
  await until('the car moves on', async () => phones.every((one) => one.of('position').at(-1).lat === 14.82), 2);
  assert.equal((await prisma.transportProvider.findUniqueOrThrow({ where: { id: provider.id } })).latitude, 14.7968); // public, so not during the ride
  await moveRide(ride, ['ACCEPTED'], { status: 'CANCELLED' });
  await until('all know that it is over', async () => phones.every((one) => one.of('ride').at(-1)?.status === 'CANCELLED'), 2);
  await until('the last place is saved', async () => (await prisma.transportProvider.findUniqueOrThrow({ where: { id: provider.id } })).latitude === 14.82, 2);
  const seen = phones[0].of('position').length;
  drive(14.9);
  await until('a position after the ride is refused', async () => car.of('no').length >= 2);
  assert.equal(phones[0].of('position').length, seen);
  assert.equal(other.heard.filter((m) => ['position', 'message', 'ride'].includes(m.type)).length, 0);

  const loud = await phone(stranger.token);
  for (let i = 0; i < 130; i++) loud.say({ type: 'leave', ride: 'x' });
  await until('someone too loud is sent away', async () => loud.closed() === 4429);
  const large = await phone(stranger.token);
  large.say({ type: 'watch', ride: 'x'.repeat(5000) });
  await until('a large message ends the connection', async () => large.closed() > 0);
  const elsewhere = new WebSocket(`ws://127.0.0.1:${port}/api/other`);
  assert.match(String(await new Promise((done) => elsewhere.once('error', done))), /404/);
  for (const one of [...phones, car, late, other]) one.socket.terminate();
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
