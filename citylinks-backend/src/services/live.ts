import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Express, Request } from 'express';
import { Gauge } from 'prom-client';
import { WebSocket, WebSocketServer } from 'ws';
import { prisma } from '../lib/prisma';
import { onNews, tellAll } from '../lib/shared';
import { findUser } from '../middleware/auth';
import { flooding } from '../middleware/protect';

/*
 * Live rides over WebSocket: where the driver is, new chat messages and every step of the ride.
 *
 * From the phone or browser:  {type:'hello', token}  first, then  {type:'watch', ride}, {type:'leave', ride}
 *                             and from the driver  {type:'position', ride, lat, lng, heading}
 * From here:                  welcome, watching, position, message, ride, again (something may have been missed: load it), beat, no
 *
 * Positions stay in memory. The database gets the last one, when the ride is over. The processes tell each
 * other through lib/shared.ts, positions several at a time, so their number does not add work for the database.
 */
export const LIVE_PATH = '/api/live';
const SHARED = ['ACCEPTED', 'ONGOING', 'DESTINATION_REACHED']; // when the passenger may see the driver

const SECOND = 1000;
const HELLO_WITHIN = 10 * SECOND;
const BEAT = 10 * SECOND; // the clients connect again after 25 seconds without one
const MOST_MISSED = 3; // beats without an answer: a slow phone may be late
const LONGEST = 60 * 60 * SECOND; // then the client connects again, which checks the sign-in again
const FASTEST = 1.5 * SECOND; // positions that come faster are left out
const TELL_EVERY = 0.5 * SECOND;
const FORGET_AFTER = 10 * 60 * SECOND;
const PER_MINUTE = 120; // messages of one connection
const MOST_RIDES = 5; // one connection follows
const MOST_PER_PERSON = 10; // connections in each process
const NOTE_LIMIT = 7000; // PostgreSQL takes 8000 bytes

interface Position { lat: number; lng: number; heading: number | null; at: number }
interface Follower {
  socket: WebSocket; user: string; missed: number; since: number; minute: number; messages: number;
  rides: Map<string, { role: 'DRIVER' | 'PASSENGER'; driverId: string | null }>;
}
interface Ride { /** Empty until the database has answered */ status: string; followers: Set<Follower> }

/** Rides somebody follows in this process */
const rides = new Map<string, Ride>();
const positions = new Map<string, Position>();
const perPerson = new Map<string, number>();
const everybody = new Set<Follower>();

new Gauge({ name: 'citylinks_live_connections', help: 'Open live connections', collect() { this.set(everybody.size); } });

const say = (to: Follower, message: object) => { if (to.socket.readyState === WebSocket.OPEN) to.socket.send(JSON.stringify(message)); };

function sayTo(id: string, message: object, role?: 'PASSENGER') {
  const ride = rides.get(id);
  if (!ride) return;
  const text = JSON.stringify(message);
  for (const one of ride.followers) {
    // A slow phone skips positions instead of filling the memory: the next one is newer anyway.
    if (role && (one.rides.get(id)?.role !== role || one.socket.bufferedAmount > 64_000)) continue;
    if (one.socket.readyState === WebSocket.OPEN) one.socket.send(text);
  }
}

// --- News between the processes ---

const ME = randomUUID().slice(0, 8);
type News = { from: string } & ({ kind: 'positions'; list: [string, number, number, number | null][] } | { kind: 'ride'; ride: string; status: string } | { kind: 'message'; ride: string; message: object });

function hear(news: News, own = false) {
  if (news.from === ME && !own) return; // heard when it was told
  if (news.kind === 'message') return sayTo(news.ride, { type: 'message', ride: news.ride, message: news.message });
  if (news.kind === 'positions') return void news.list.forEach(([ride, lat, lng, heading]) => place(ride, { lat, lng, heading, at: Date.now() }));
  const ride = rides.get(news.ride);
  if (ride) ride.status = news.status;
  if (!SHARED.includes(news.status)) {
    savePosition(news.ride);
    positions.delete(news.ride);
  }
  sayTo(news.ride, { type: 'ride', ride: news.ride, status: news.status });
}

/** What was told while the connection to the database was lost is unknown, so it is read again. */
async function catchUp() {
  const ids = [...rides.keys()];
  if (!ids.length) return;
  for (const { id, status } of await prisma.rideBooking.findMany({ where: { id: { in: ids } }, select: { id: true, status: true } })) {
    const ride = rides.get(id);
    if (ride) ride.status = status;
    if (!SHARED.includes(status)) {
      savePosition(id);
      positions.delete(id);
    }
  }
  for (const id of ids) sayTo(id, { type: 'again', ride: id });
}

function tell(news: News) {
  hear(news, true);
  tellAll('live', news);
}
export const tellMessage = (ride: string, message: object) => tell({ from: ME, kind: 'message', ride, message });
export const tellRide = (ride: string, status: string) => tell({ from: ME, kind: 'ride', ride, status });

// --- Positions ---

const waiting = new Map<string, Position>();

function place(ride: string, position: Position) {
  const status = rides.get(ride)?.status;
  if (status && !SHARED.includes(status)) return; // sent just before the ride ended
  positions.set(ride, position);
  sayTo(ride, { type: 'position', ride, lat: position.lat, lng: position.lng, heading: position.heading, seconds: 0 }, 'PASSENGER');
}

function tellPositions() {
  let list: [string, number, number, number | null][] = [];
  let size = 0;
  const send = () => { if (list.length) tellAll('live', { from: ME, kind: 'positions', list }); [list, size] = [[], 0]; };
  for (const [ride, { lat, lng, heading }] of waiting) {
    const entry: (typeof list)[number] = [ride, lat, lng, heading];
    const length = JSON.stringify(entry).length + 1;
    if (size + length > NOTE_LIMIT) send();
    list.push(entry);
    size += length;
  }
  send();
  waiting.clear();
}

/** ride to the newest position this process got from its driver */
const unsaved = new Map<string, { driver: string; position: Position }>();

/** For the list of free drivers. Only when the ride is over: that list is public, and nobody may follow a passenger with it. */
function savePosition(ride: string) {
  const last = unsaved.get(ride);
  const newest = positions.get(ride);
  unsaved.delete(ride);
  if (!last || (newest && newest.at > last.position.at)) return; // the driver went on in another process, which saves it
  const { lat, lng, heading } = last.position;
  prisma.transportProvider.updateMany({ where: { id: last.driver }, data: { latitude: lat, longitude: lng, ...(heading === null ? {} : { heading }) } })
    .catch((err) => console.error('[Live] Could not save a position:', err));
}

const number = (value: unknown, most: number) => (typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= most ? value : null);

function takePosition(from: Follower, id: string, message: any) {
  const mine = from.rides.get(id);
  const status = rides.get(id)?.status;
  const lat = number(message.lat, 90);
  const lng = number(message.lng, 180);
  if (mine?.role !== 'DRIVER' || !status || !SHARED.includes(status)) return say(from, { type: 'no', ride: id, error: 'This ride takes no position' });
  if (lat === null || lng === null) return;
  const last = positions.get(id);
  if (last && Date.now() - last.at < FASTEST) return;
  const heading = number(message.heading, 360);
  const position = { lat: +lat.toFixed(6), lng: +lng.toFixed(6), heading: heading === null || heading < 0 ? null : Math.round(heading), at: Date.now() };
  place(id, position);
  waiting.set(id, position);
  if (mine.driverId) unsaved.set(id, { driver: mine.driverId, position });
}

// --- Connections ---

async function watch(from: Follower, id: string) {
  // Known before the database is asked, so that a step told in the meantime is not lost. It is newer than the answer.
  const entry: Ride = rides.get(id) ?? { status: '', followers: new Set() };
  rides.set(id, entry);
  try {
    await follow(from, id, entry);
  } finally {
    if (!entry.followers.size && rides.get(id) === entry) rides.delete(id);
  }
}

async function follow(from: Follower, id: string, entry: Ride) {
  const found = await prisma.rideBooking.findUnique({ where: { id }, select: { userId: true, driverId: true, status: true } });
  const passenger = !!found && found.userId === from.user;
  const driver = !passenger && !!found?.driverId && !!(await prisma.transportProvider.count({ where: { id: found.driverId, userId: from.user } }));
  if (!found || (!passenger && !driver)) return say(from, { type: 'no', ride: id, error: 'Ride booking not found' });
  if (from.socket.readyState !== WebSocket.OPEN) return; // gone in the meantime
  if (!from.rides.has(id) && from.rides.size >= MOST_RIDES) return say(from, { type: 'no', ride: id, error: 'Too many rides' });

  const ride = rides.get(id) ?? entry;
  rides.set(id, ride);
  ride.status ||= entry.status || found.status;
  ride.followers.add(from);
  from.rides.set(id, { role: passenger ? 'PASSENGER' : 'DRIVER', driverId: found.driverId });
  const { status } = ride;
  say(from, { type: 'watching', ride: id, status });
  const last = positions.get(id);
  if (last && passenger && SHARED.includes(status)) {
    say(from, { type: 'position', ride: id, lat: last.lat, lng: last.lng, heading: last.heading, seconds: Math.round((Date.now() - last.at) / SECOND) });
  }
}

function leave(from: Follower, id: string) {
  from.rides.delete(id);
  const ride = rides.get(id);
  ride?.followers.delete(from);
  if (!ride?.followers.size) rides.delete(id);
}

function welcome(socket: WebSocket) {
  let follower: Follower | null = null;
  let asked = false;
  const late = setTimeout(() => socket.close(4401, 'No sign-in'), HELLO_WITHIN);

  socket.on('error', () => socket.terminate()); // too large or not understood
  socket.on('close', () => {
    clearTimeout(late);
    if (!follower) return;
    everybody.delete(follower);
    for (const id of [...follower.rides.keys()]) leave(follower, id);
    const left = (perPerson.get(follower.user) ?? 1) - 1;
    if (left) perPerson.set(follower.user, left); else perPerson.delete(follower.user);
  });
  socket.on('pong', () => { if (follower) follower.missed = 0; });

  socket.on('message', async (data) => {
    let message: any;
    try { message = JSON.parse(String(data)); } catch { return socket.close(4400, 'Not understood'); }
    try {
      if (!follower) {
        if (asked || message?.type !== 'hello' || typeof message.token !== 'string') return socket.close(4401, 'No sign-in');
        asked = true;
        const user = await findUser(message.token);
        if (!user) return socket.close(4401, 'Session expired');
        if (socket.readyState !== WebSocket.OPEN) return;
        const open = perPerson.get(user.id) ?? 0;
        if (open >= MOST_PER_PERSON) return socket.close(4429, 'Too many connections');
        clearTimeout(late);
        perPerson.set(user.id, open + 1);
        follower = { socket, user: user.id, missed: 0, since: Date.now(), minute: 0, messages: 0, rides: new Map() };
        everybody.add(follower);
        return say(follower, { type: 'welcome' });
      }
      const minute = Math.floor(Date.now() / 60_000);
      if (minute !== follower.minute) [follower.minute, follower.messages] = [minute, 0];
      if (++follower.messages > PER_MINUTE) return socket.close(4429, 'Too many messages');
      const id = message?.ride;
      if (typeof id !== 'string' || id.length > 64) return;
      if (message.type === 'position') takePosition(follower, id, message);
      else if (message.type === 'watch') await watch(follower, id);
      else if (message.type === 'leave') leave(follower, id);
    } catch (err) {
      console.error('[Live] Could not answer:', err);
      socket.close(1011, 'Something went wrong');
    }
  });
}

/** Finds dead connections, and keeps the others open through Nginx and mobile networks. */
function beat() {
  const text = JSON.stringify({ type: 'beat' });
  for (const one of everybody) {
    if (one.missed >= MOST_MISSED) { one.socket.terminate(); continue; }
    if (Date.now() - one.since > LONGEST) { one.socket.close(4000, 'Connect again'); continue; }
    one.missed++;
    one.socket.ping();
    one.socket.send(text); // a script in a browser does not see the ping
  }
  for (const [ride, { at }] of positions) if (Date.now() - at > FORGET_AFTER) positions.delete(ride);
  for (const [ride, { position }] of unsaved) if (Date.now() - position.at > FORGET_AFTER) savePosition(ride);
}

export function serveLive(server: Server, app: Express) {
  onNews('live', (news: News) => hear(news), catchUp);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const refuse = (req: IncomingMessage, status: string) => req.socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (req.url?.split('?')[0] !== LIVE_PATH) return refuse(req, '404 Not Found');
    Object.setPrototypeOf(req, app.request); // as Express does, for the address of the visitor
    if (flooding(req as Request)) return refuse(req, '429 Too Many Requests');
    sockets.handleUpgrade(req, socket, head, welcome);
  });
  setInterval(beat, BEAT);
  setInterval(tellPositions, TELL_EVERY);
}
