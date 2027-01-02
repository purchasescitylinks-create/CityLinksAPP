/**
 * How many live rides the server carries. Start the built server with WORKERS=4 on a local test database, then:
 *   DATABASE_URL=… JWT_SECRET=… API=http://127.0.0.1:5001 RIDES=250,1000 npx ts-node tests/live.load.ts
 * OPEN is the number of seconds in which everybody connects (8). OPEN=2 is like the moment after a restart.
 * Each ride has a driver who sends a place every 5 seconds and a passenger who sees it. Some write messages.
 */
import { fork } from 'node:child_process';
import jwt from 'jsonwebtoken';
import { WebSocket } from 'ws';

const API = process.env.API || 'http://127.0.0.1:5001';
for (const url of [API, process.env.DATABASE_URL || 'postgresql://none']) {
  if (!['127.0.0.1', 'localhost'].includes(new URL(url).hostname)) throw new Error('Only for a local server and a local test database');
}
const SECONDS = Number(process.env.SECONDS || 20);
const OPEN = Number(process.env.OPEN || 8);
const EVERY = 5000;
const PROCESSES = 4;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (sorted: number[], share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? NaN);

interface Pair { ride: string; driver: string; passenger: string }
interface Result { connect: number[]; positions: number[]; messages: number[]; sent: number; posted: number; failed: number; refused: number; lost: number }

async function play(pairs: Pair[]): Promise<Result> {
  const result: Result = { connect: [], positions: [], messages: [], sent: 0, posted: 0, failed: 0, refused: 0, lost: 0 };
  let over = false;
  const open = (token: string, ride: string, hear: (message: any) => void) => new Promise<WebSocket | null>((done) => {
    const start = performance.now();
    const socket = new WebSocket(`${API.replace('http', 'ws')}/api/live`);
    socket.on('message', (data) => {
      const message = JSON.parse(String(data));
      if (message.type === 'welcome') socket.send(JSON.stringify({ type: 'watch', ride }));
      else if (message.type === 'watching') { result.connect.push(performance.now() - start); done(socket); }
      else if (message.type === 'no') { result.refused++; done(null); }
      else hear(message);
    });
    socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', token })));
    socket.on('error', () => {});
    socket.on('close', () => { if (!over) { result.failed++; done(null); } });
  });

  const timers: NodeJS.Timeout[] = [];
  const sockets: WebSocket[] = [];
  await Promise.all(pairs.map(async ({ ride, driver, passenger }, i) => {
    await pause((i / pairs.length) * OPEN * 1000);
    const sent = new Map<number, number>();
    const written = new Map<string, number>();
    const [car, phone] = await Promise.all([open(driver, ride, () => {}), open(passenger, ride, (message) => {
      if (message.type === 'position') {
        const start = sent.get(message.lat);
        if (start) result.positions.push(performance.now() - start);
        sent.delete(message.lat);
      } else if (message.type === 'message') {
        const start = written.get(message.message.text);
        if (start) result.messages.push(performance.now() - start);
        written.delete(message.message.text);
      }
    })]);
    if (!car || !phone) return;
    sockets.push(car, phone);
    let n = 0;
    const drive = () => {
      const lat = +(10 + ++n / 10_000).toFixed(6);
      sent.set(lat, performance.now());
      result.sent++;
      car.send(JSON.stringify({ type: 'position', ride, lat, lng: 75.123456, heading: n % 360 }));
    };
    await pause(Math.random() * EVERY);
    const end = Date.now() + SECONDS * 1000;
    timers.push(setInterval(() => { if (Date.now() < end) drive(); }, EVERY));
    drive();
    if (i % 5 === 0) { // every fifth ride writes a message every 10 seconds
      const write = async () => {
        if (Date.now() >= end) return;
        const text = `on my way ${i} ${n} ${Math.random()}`;
        written.set(text, performance.now());
        result.posted++;
        const res = await fetch(`${API}/api/transport/bookings/${ride}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${driver}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }).catch(() => null);
        if (!res?.ok) result.refused++;
      };
      timers.push(setInterval(write, 10_000));
      void write();
    }
    await pause(SECONDS * 1000 + 2500);
    result.lost += sent.size + written.size;
  }));
  over = true;
  timers.forEach(clearInterval);
  sockets.forEach((socket) => socket.terminate());
  return result;
}

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const secret = process.env.JWT_SECRET!;
  const counters = async () => (await prisma.$queryRaw<any[]>`SELECT xact_commit::int AS commits, tup_inserted::int + tup_updated::int AS writes FROM pg_stat_database WHERE datname = current_database()`)[0];
  for (const rides of (process.env.RIDES || '250,1000').split(',').map(Number)) {
    const run = `${Date.now().toString(36)}${rides}`;
    const ids = Array.from({ length: rides }, (_, i) => `${run}-${i}`);
    const expiry = new Date();
    await prisma.user.createMany({ data: ids.flatMap((id) => ['d', 'p'].map((who) => ({ id: `${who}-${id}`, email: `${who}-${id}@example.test`, password: 'no-login', isVerified: true, updatedAt: expiry }))) });
    await prisma.transportProvider.createMany({ data: ids.map((id) => ({ id: `t-${id}`, name: 'Load', type: 'passenger', vehicleType: 'Car', phone: '9000000000', fareLabel: 'x', userId: `d-${id}` })) });
    await prisma.rideBooking.createMany({ data: ids.map((id) => ({ id: `r-${id}`, userId: `p-${id}`, driverId: `t-${id}`, pickupAddress: 'A', destinationAddress: 'B', distanceKm: 1, ratePerKm: 1, totalFare: 1, status: 'ONGOING' })) });
    const pairs: Pair[] = ids.map((id) => ({ ride: `r-${id}`, driver: jwt.sign({ id: `d-${id}` }, secret), passenger: jwt.sign({ id: `p-${id}` }, secret) }));

    const before = await counters();
    const start = Date.now();
    const parts = await Promise.all(Array.from({ length: PROCESSES }, (_, n) => new Promise<Result>((done, fail) => {
      const child = fork(__filename, { env: { ...process.env, PLAYER: '1' }, execArgv: process.execArgv });
      child.once('message', (result) => { done(result as Result); child.kill(); });
      child.once('error', fail);
      child.send(pairs.filter((_pair, i) => i % PROCESSES === n));
    })));
    const took = (Date.now() - start) / 1000;
    await pause(1200); // the database counts a little later
    const after = await counters();
    const sum = (key: 'sent' | 'posted' | 'failed' | 'refused' | 'lost') => parts.reduce((all, part) => all + part[key], 0);
    const times = (key: 'connect' | 'positions' | 'messages') => {
      const sorted = parts.flatMap((part) => part[key]).sort((a, b) => a - b);
      return `${sorted.length} (half within ${at(sorted, 0.5)} ms, 95% ${at(sorted, 0.95)}, 99% ${at(sorted, 0.99)}, slowest ${at(sorted, 1)})`;
    };
    console.log(`\n${rides} rides, ${rides * 2} connections, ${took.toFixed(0)} s
  connected  ${times('connect')}
  positions  ${times('positions')} of ${sum('sent')}
  messages   ${times('messages')} of ${sum('posted')}
  dropped ${sum('failed')}, refused ${sum('refused')}, never arrived ${sum('lost')}
  database   ${((after.commits - before.commits) / took).toFixed(0)} transactions and ${((after.writes - before.writes) / took).toFixed(0)} written rows a second`);
  }
  await prisma.$disconnect();
  process.exit(0);
}

if (process.env.PLAYER) process.once('message', async (pairs) => { process.send!(await play(pairs as Pair[])); });
else void main();
