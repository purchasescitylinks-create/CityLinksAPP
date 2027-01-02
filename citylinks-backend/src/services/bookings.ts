import { Prisma, ServiceBooking } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { FARTHEST_KM, kmBetween, newCode } from './deliveries';
import { covers, Hours, readHours } from './hours';
import { createAndSendNotification } from './notificationService';
import { MAX_HOURS, priceOf, skillOf, skillsOf } from './homeServices';
import { NotPossible } from './notPossible';
import { refreshWorkerRating } from './ratings';

// Bookings of home services. A customer books a service for a time and the best free worker gets the request. Who declines
// or does not answer is replaced by the next one. Two codes of the customer prove that the worker came and that the work
// is done. The phone app up to version 1.2.3 books a certain worker instead (serviceId in place of homeServiceId).

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const INDIA = 330 * MINUTE;
/** A slot can be booked until this long before it starts. */
const LEAD = HOUR;
/** Today and the days after it */
const DAYS = 7;
/** Working time a worker has to answer a request */
const ANSWER_MINUTES = 30;
/** The same when somebody else can take it: the customer waits for all of them together. */
const ANSWER_MINUTES_EACH = 10;
/** Later than this before the start, nobody else is sent. */
const LAST_CALL = 30 * MINUTE;
/** So that nobody blocks the whole day of a worker, or of several */
const MOST_OPEN = 5;

/** In one of these, a booking keeps its hour. The index "ServiceBooking_slot_key" in services/ownership.ts lists the same. */
export const OPEN_BOOKINGS = ['REQUESTED', 'ACCEPTED', 'STARTED'];

export const place = (latitude: unknown, longitude: unknown) => {
  const [lat, lng] = [latitude, longitude].map((value) => (value == null || value === '' ? NaN : Number(value)));
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { latitude: lat, longitude: lng } : null;
};
export const line = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const day = (time: number) => new Date(time + INDIA).toISOString().slice(0, 10);
const spoken = (at: Date) => at.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// --- When and where a worker works ---

export async function availabilityOf(userId: string) {
  const profile = await prisma.workerProfile.findUnique({ where: { userId } });
  return { hours: readHours(profile?.hours ?? null) ?? null, latitude: profile?.latitude ?? null, longitude: profile?.longitude ?? null };
}

/** Without hours the worker takes no bookings. */
export async function saveAvailability(userId: string, body: any) {
  const hours = readHours(body?.hours);
  if (hours === undefined) throw new NotPossible(400, 'Enter the working hours of all seven days');
  const from = place(body.latitude, body.longitude);
  if (hours && !from) throw new NotPossible(400, 'Set the place you start from, so that customers near you find you');
  const data = { hours: hours ?? Prisma.DbNull, ...(from ?? {}) };
  await prisma.workerProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  return availabilityOf(userId);
}

/** Which of these people can be booked */
export async function bookableWorkers(userIds: (string | null)[]): Promise<Set<string>> {
  const profiles = await prisma.workerProfile.findMany({ where: { userId: { in: userIds.filter((id) => id !== null) }, hours: { not: Prisma.DbNull } }, select: { userId: true } });
  return new Set(profiles.map((p) => p.userId));
}

// --- Finding a worker ---

const midnightOf = (time: number) => Date.parse(`${day(time)}T00:00:00+05:30`);
/** The start of a day that can be booked */
function chosenDay(date: string, now: number): number {
  if (!Array.from({ length: DAYS }, (_, i) => day(now + i * 24 * HOUR)).includes(date)) throw new NotPossible(400, `Choose a day from today to ${DAYS - 1} days ahead`);
  return Date.parse(`${date}T00:00:00+05:30`);
}

const offered = { isAvailable: true, ownerId: { not: null } } satisfies Prisma.ServiceWhereInput;
type Listing = Prisma.ServiceGetPayload<object>;
type Place = { latitude: number; longitude: number };

/** Open work of these people that touches the time from `start` to `end`. A booking can have begun before it. */
const workBetween = async (db: Pick<Prisma.TransactionClient, 'serviceBooking'>, workerIds: string[], start: number, end: number) => (await db.serviceBooking.findMany({
  where: { workerId: { in: workerIds }, status: { in: OPEN_BOOKINGS }, startsAt: { gt: new Date(start - MAX_HOURS * HOUR), lt: new Date(end) } }, select: { id: true, workerId: true, startsAt: true, hours: true },
})).map((b) => ({ ...b, start: b.startsAt.getTime(), end: b.startsAt.getTime() + b.hours * HOUR })).filter((b) => b.end > start);

/** Who is free for `hours` hours on that day, and when: the best rated first, and among equals the nearest. */
async function freeOn(midnight: number, services: Listing[], customer: Place | null, earliest: number, hours = 1) {
  const ids = [...new Set(services.map((s) => s.ownerId!))];
  const [profiles, taken] = await Promise.all([
    prisma.workerProfile.findMany({ where: { userId: { in: ids }, hours: { not: Prisma.DbNull } } }), workBetween(prisma, ids, midnight, midnight + (24 + hours) * HOUR),
  ]);
  const workers = new Map(profiles.map((profile) => {
    const busy = taken.filter((b) => b.workerId === profile.userId);
    const week = readHours(profile.hours);
    const slots = !week ? [] : Array.from({ length: 24 }, (_, hour) => midnight + hour * HOUR)
      .filter((start) => start >= earliest && covers(week, new Date(start), hours * 60) && !busy.some((b) => b.start < start + hours * HOUR && b.end > start));
    return [profile.userId, { week, slots, km: customer && kmBetween(customer, profile) }] as const;
  }));
  return services.flatMap((service) => {
    const worker = workers.get(service.ownerId!);
    return worker?.slots.length && (worker.km === null || worker.km <= FARTHEST_KM) ? [{ service, ...worker }] : [];
  }).sort((a, b) => (b.service.rating ?? 0) - (a.service.rating ?? 0) || (a.km ?? FARTHEST_KM) - (b.km ?? FARTHEST_KM));
}

/** All workers of this kind who have a free hour on that day, for a customer who chooses one. */
export async function findWorkers(query: any, now = Date.now()) {
  const skill = line(query.category, 60);
  if (!skill) throw new NotPossible(400, 'Choose what you need help with');
  const midnight = chosenDay(String(query.date ?? ''), now);
  const services = await prisma.service.findMany({ where: { ...offered, category: { equals: skill, mode: 'insensitive' } }, omit: { ownerId: false } });
  return (await freeOn(midnight, services, place(query.latitude, query.longitude), now + LEAD))
    // In halves of a kilometre: exact distances from a few places would show where the worker lives.
    .map(({ service: { ownerId, ...service }, slots, km }) => ({ service, distanceKm: km === null ? null : Math.max(0.5, Math.round(km * 2) / 2), slots: slots.map((start) => new Date(start).toISOString()) }));
}

/** The services of everybody with this skill, without these people */
const listingsFor = async (skill: string, without: string[] = []) =>
  (await prisma.service.findMany({ where: { ...offered, ownerId: { not: null, notIn: without } }, omit: { ownerId: false } })).filter((service) => skillsOf(service).includes(skill));

const homeServiceOf = async (id: unknown) => {
  const service = await prisma.homeService.findFirst({ where: { id: String(id ?? ''), isActive: true } });
  if (!service) throw new NotPossible(404, 'This service cannot be booked any more');
  return service;
};

/** When at least one worker near the customer is free for a service on that day */
export async function findTimes(query: any, now = Date.now()): Promise<string[]> {
  const midnight = chosenDay(String(query.date ?? ''), now);
  const wanted = await homeServiceOf(query.homeServiceId);
  const free = await freeOn(midnight, await listingsFor(wanted.skill), place(query.latitude, query.longitude), now + LEAD, wanted.hours);
  return [...new Set(free.flatMap(({ slots }) => slots))].sort((a, b) => a - b).map((start) => new Date(start).toISOString());
}

// --- Booking ---

/** When the request ends without an answer. Time in which the worker does not work does not count. */
export function answerTime(hours: Hours, now: number, startsAt: number, minutes = ANSWER_MINUTES): Date {
  let at = now;
  for (let worked = 0; worked < minutes && at < startsAt; at += 5 * MINUTE) if (covers(hours, new Date(at), 1)) worked += 5;
  return new Date(Math.min(at, startsAt));
}

/** Both codes, which are never the same */
function newCodes() {
  const startOtp = newCode();
  let finishOtp = newCode();
  while (finishOtp === startOtp) finishOtp = newCode();
  return { startOtp, finishOtp };
}

/** Writes a booking for this time of a worker, or gives null when they have other work then. Two at once wait for each other. */
const takeTime = <T>(workerId: string, start: number, hours: number, write: (db: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(async (db) => {
  await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workerId}))`;
  return (await workBetween(db, [workerId], start, start + hours * HOUR)).length ? null : write(db);
});

interface Candidate { workerId: string; workerName: string; workerPhone: string | null; workerRating: number | null; serviceId: string; distanceKm: number; answerBy: Date }

/** Offers the time to the best worker who is free, and to the next one when somebody else was faster there. */
async function assign<T>(work: { skill: string; hours: number; start: number; at: Place; without: string[]; now: number; earliest: number }, write: (db: Prisma.TransactionClient, worker: Candidate) => Promise<T>): Promise<T | null> {
  const free = await freeOn(midnightOf(work.start), await listingsFor(work.skill, work.without), work.at, work.earliest, work.hours);
  for (const { service, week, slots, km } of free) {
    if (!slots.includes(work.start)) continue;
    const worker: Candidate = {
      workerId: service.ownerId!, workerName: service.providerName, workerPhone: service.phone, workerRating: service.rating, serviceId: service.id,
      distanceKm: Math.round(km! * 10) / 10, answerBy: answerTime(week!, work.now, work.start, ANSWER_MINUTES_EACH),
    };
    const done = await takeTime(worker.workerId, work.start, work.hours, (db) => write(db, worker));
    if (done) return done;
  }
  return null;
}

const askWorker = (b: ServiceBooking) => tellWorker(b, '🛠️ New work request', `${b.serviceTitle} on ${spoken(b.startsAt)}, ${b.distanceKm} km away. Accept it by ${spoken(b.answerBy)}.`);

export async function book(user: { id: string; fullName: string | null; email: string; phone: string | null }, body: any, now = Date.now()) {
  const wanted = body?.homeServiceId === undefined ? null : await homeServiceOf(body.homeServiceId);
  const service = wanted ? null : await prisma.service.findFirst({ where: { id: String(body?.serviceId ?? ''), isAvailable: true }, omit: { ownerId: false } });
  if (!wanted && !service?.ownerId) throw new NotPossible(404, 'This service cannot be booked any more');
  if (service?.ownerId === user.id) throw new NotPossible(400, 'You cannot book yourself');
  const [address, at, start] = [line(body.address, 300), place(body.latitude, body.longitude), Date.parse(String(body.startsAt))];
  if (!address) throw new NotPossible(400, 'Enter the address where the work is');
  if (!at) throw new NotPossible(400, 'Set the address on the map, so that the worker finds it');
  const phone = line(body.userPhone, 20) || user.phone;
  if (!phone) throw new NotPossible(400, 'Add your mobile number to your profile first, so that the worker can call you');
  // Staff may have changed it while the page was open.
  if (wanted && body.price !== wanted.price) throw new NotPossible(409, `The price is ${priceOf(wanted)} now. Please look at it again`);

  const [first, last] = [midnightOf(now), midnightOf(now + DAYS * 24 * HOUR)];
  const gone = new NotPossible(409, 'This time is not available any more. Please choose another one');
  if (!Number.isFinite(start) || start < now + LEAD || start >= last || (start - first) % HOUR) throw gone;

  const mine = { userId: user.id, status: { in: OPEN_BOOKINGS } };
  const startsAt = new Date(start);
  const same = () => prisma.serviceBooking.findFirst({ where: { ...mine, startsAt, ...(wanted ? { homeServiceId: wanted.id } : { workerId: service!.ownerId! }) } });
  // The same request sent again gets the booking it already made.
  const before = await same();
  if (before) return before;
  if ((await prisma.serviceBooking.count({ where: mine })) >= MOST_OPEN) throw new NotPossible(409, `You already have ${MOST_OPEN} open bookings. Finish or cancel one first`);

  const data = { userId: user.id, userName: user.fullName || user.email.split('@')[0], userPhone: phone, address, ...at, note: line(body.note, 500) || null, startsAt, status: 'REQUESTED', ...newCodes() };
  let booking: ServiceBooking | null;
  try {
    if (wanted) {
      const { id: homeServiceId, name: serviceTitle, skill, hours } = wanted;
      booking = await assign({ skill, hours, start, at, without: [user.id], now, earliest: now + LEAD },
        (db, worker) => db.serviceBooking.create({ data: { ...data, ...worker, homeServiceId, serviceTitle, category: skillOf(skill)?.name ?? skill, hours, priceLabel: priceOf(wanted) } }));
    } else {
      const workerId = service!.ownerId!;
      const profile = await prisma.workerProfile.findUnique({ where: { userId: workerId } });
      const week = readHours(profile?.hours ?? null);
      if (!profile || !week || !covers(week, startsAt, 60)) throw gone;
      const km = kmBetween(at, profile);
      if (km === null || km > FARTHEST_KM) throw new NotPossible(409, `This worker is too far away. Workers come up to ${FARTHEST_KM} km`);
      const { id: serviceId, title: serviceTitle, category, priceLabel, providerName: workerName, phone: workerPhone, rating: workerRating } = service!;
      booking = await takeTime(workerId, start, 1, (db) => db.serviceBooking.create({
        data: { ...data, workerId, workerName, workerPhone, workerRating, serviceId, serviceTitle, category, priceLabel, distanceKm: Math.round(km * 10) / 10, answerBy: answerTime(week, now, start) },
      }));
    }
  } catch (err: any) {
    // The database lets a customer have only one open booking of a service at a time.
    if (err?.code !== 'P2002') throw err;
    booking = null;
  }
  if (!booking) {
    const twin = await same();
    if (twin) return twin;
    throw new NotPossible(409, 'Somebody else just took this time. Please choose another one');
  }
  await askWorker(booking);
  return booking;
}

const tell = (userId: string, booking: ServiceBooking, title: string, message: string, route: string) =>
  createAndSendNotification({ userId, title, message, type: 'service', route, data: { bookingId: booking.id } });
const tellCustomer = (b: ServiceBooking, title: string, message: string) => tell(b.userId, b, title, message, '/services');
const tellWorker = (b: ServiceBooking, title: string, message: string) => tell(b.workerId, b, title, message, '/manual-service-dashboard');

// --- What each side sees ---

/** The customer gets the finish code only when the work has started, so that nobody can ask for both at the door. */
export function bookingFor({ startOtp, finishOtp, workerId, userId, asked, ...b }: ServiceBooking, side: 'CUSTOMER' | 'WORKER') {
  if (side === 'CUSTOMER') {
    // Who was asked is not important until somebody accepted.
    const searching = !!b.homeServiceId && b.status === 'REQUESTED';
    const nobody = searching || (!!b.homeServiceId && !b.acceptedAt) ? { workerName: searching ? 'Finding a worker' : 'No worker', workerPhone: null, workerRating: null, answerBy: null } : {};
    return { ...b, ...nobody, searching, startOtp: b.status === 'ACCEPTED' ? startOtp : null, finishOtp: b.status === 'STARTED' ? finishOtp : null, canCancel: ['REQUESTED', 'ACCEPTED'].includes(b.status) };
  }
  // Where the customer lives and their number: only for a worker who took the work.
  const shown = b.acceptedAt && b.status !== 'CANCELLED';
  return { ...b, startOtp: null, finishOtp: null, canCancel: false, ...(shown ? {} : { address: null, latitude: null, longitude: null, userPhone: null }) };
}

/** Open ones first, the next one on top, then the newest of the past. */
export async function listBookings(userId: string, side: 'CUSTOMER' | 'WORKER') {
  const who = side === 'WORKER' ? { workerId: userId } : { userId };
  const [open, past] = await Promise.all([
    prisma.serviceBooking.findMany({ where: { ...who, status: { in: OPEN_BOOKINGS } }, orderBy: { startsAt: 'asc' } }),
    prisma.serviceBooking.findMany({ where: { ...who, status: { notIn: OPEN_BOOKINGS } }, orderBy: { startsAt: 'desc' }, take: 100 }),
  ]);
  return [...open, ...past].map((b) => bookingFor(b, side));
}

// --- From request to done ---

/** Moves a booking on, but only from one of the given states. Two taps at once cannot both succeed. */
async function move(id: string, from: string[], data: Prisma.ServiceBookingUpdateManyMutationInput, more: Prisma.ServiceBookingWhereInput = {}) {
  const { count } = await prisma.serviceBooking.updateMany({ where: { ...more, id, status: { in: from } }, data });
  return count > 0 ? prisma.serviceBooking.findUniqueOrThrow({ where: { id } }) : null;
}
const cancelled = (endReason: string) => ({ status: 'CANCELLED', endReason, endedAt: new Date() });
const MOVED_ON = new NotPossible(409, 'This booking has moved on. Refresh to see where it stands');

export async function cancel(booking: ServiceBooking, reason: unknown) {
  const why = line(reason, 200);
  const ended = await move(booking.id, ['REQUESTED', 'ACCEPTED'], cancelled(why ? `the customer cancelled: ${why}` : 'the customer cancelled'));
  if (!ended) throw new NotPossible(409, booking.status === 'STARTED' ? 'The work has already started' : 'This booking is already closed');
  await tellWorker(ended, '⚠️ Booking cancelled', `${ended.userName} cancelled ${ended.serviceTitle} on ${spoken(ended.startsAt)}.`);
  return ended;
}

export async function accept(booking: ServiceBooking) {
  const now = new Date();
  const taken = await move(booking.id, ['REQUESTED'], { status: 'ACCEPTED', acceptedAt: now }, { workerId: booking.workerId, answerBy: { gt: now } });
  if (!taken) throw MOVED_ON;
  await tellCustomer(taken, '✅ Booking accepted', `${taken.workerName} comes on ${spoken(taken.startsAt)} for ${taken.serviceTitle}. Tell them the start code from My Orders when they are at your door.`);
  return taken;
}

/** Gives the booking to the next worker. Null: nobody else is free then, or the customer chose this worker. */
async function passOn(booking: ServiceBooking, now: number): Promise<ServiceBooking | null> {
  const wanted = booking.homeServiceId && (await prisma.homeService.findUnique({ where: { id: booking.homeServiceId } }));
  if (!wanted) return null;
  const { id, workerId, userId, status, hours, latitude, longitude } = booking;
  const asked = [...booking.asked, workerId];
  const next = await assign({ skill: wanted.skill, hours, start: booking.startsAt.getTime(), at: { latitude, longitude }, without: [userId, ...asked], now, earliest: now + LAST_CALL }, async (db, worker) => {
    // New codes: the customer may have told the old one to the first worker already.
    const { count } = await db.serviceBooking.updateMany({ where: { id, workerId, status }, data: { ...worker, ...newCodes(), asked, status: 'REQUESTED', acceptedAt: null } });
    if (!count) throw MOVED_ON;
    return db.serviceBooking.findUniqueOrThrow({ where: { id } });
  });
  if (next) await askWorker(next);
  return next;
}

/** Before accepting, or later when something comes up. */
export async function decline(booking: ServiceBooking, reason: unknown, now = Date.now()) {
  const why = line(reason, 200);
  const accepted = booking.status === 'ACCEPTED';
  if (!accepted && booking.status !== 'REQUESTED') throw MOVED_ON;
  if (await passOn(booking, now)) {
    if (accepted) await tellCustomer(booking, '🔄 We are finding another worker', `${booking.workerName} cannot do ${booking.serviceTitle} on ${spoken(booking.startsAt)}. We ask the next one for you, at the same time and price.`);
    return { ...booking, ...cancelled(`you passed it on${why ? `: ${why}` : ''}`) };
  }
  const nobody = booking.homeServiceId && !accepted;
  const ended = await move(booking.id, [booking.status], cancelled(nobody ? NOBODY : why ? `the worker cannot come: ${why}` : 'the worker cannot come'), { workerId: booking.workerId });
  if (!ended) throw MOVED_ON;
  if (nobody) await tellNobody(ended);
  else await tellCustomer(ended, '❌ The worker cannot come', `${ended.workerName} cannot do ${ended.serviceTitle} on ${spoken(ended.startsAt)}. Please choose another ${ended.homeServiceId ? '' : 'worker or '}time.`);
  return ended;
}
const NOBODY = 'no worker is free at that time';
const tellNobody = (b: ServiceBooking) => tellCustomer(b, '❌ No worker is free', `Nobody can do ${b.serviceTitle} on ${spoken(b.startsAt)}. You pay nothing. Please choose another time.`);

/** The caller limits the guesses. */
export async function useCode(booking: ServiceBooking, step: 'start' | 'finish', code: unknown) {
  const [from, right] = step === 'start' ? ['ACCEPTED', booking.startOtp] : ['STARTED', booking.finishOtp];
  if (booking.status !== from) throw MOVED_ON;
  if (String(code ?? '').trim() !== right) throw new NotPossible(400, 'This code is not right. Ask the customer for the one they see now');
  const now = new Date();
  const moved = await move(booking.id, [from], step === 'start' ? { status: 'STARTED', startedAt: now } : { status: 'COMPLETED', endedAt: now }, { workerId: booking.workerId });
  if (!moved) throw MOVED_ON;
  if (step === 'start') await tellCustomer(moved, '🔧 The work has started', `${moved.workerName} started ${moved.serviceTitle}. When you are happy with the work, tell them the finish code from My Orders.`);
  else await tellCustomer(moved, '🎉 The work is done', `${moved.workerName} finished ${moved.serviceTitle}. You can rate it in My Orders.`);
  return moved;
}

export async function rate(booking: ServiceBooking, review: { rating?: number; feedback?: string }) {
  const rated = await move(booking.id, ['COMPLETED'], review, { rating: null });
  if (!rated) throw new NotPossible(409, booking.rating ? 'You already rated this work' : 'You can rate the work when it is done');
  await refreshWorkerRating(rated.workerId);
  await tellWorker(rated, `⭐ ${rated.rating} of 5 stars`, `${rated.userName} rated ${rated.serviceTitle}${rated.feedback ? `: ${rated.feedback}` : ''}`);
  return rated;
}

/** Ends requests without an answer, accepted work that never started and work whose finish code nobody entered. */
export async function endForgottenBookings(now = Date.now()) {
  const overdue = (status: string, hours: number) => ({ status, startsAt: { lte: new Date(now - hours * HOUR) } });
  const open = await prisma.serviceBooking.findMany({
    where: { OR: [{ status: 'REQUESTED', answerBy: { lte: new Date(now) } }, overdue('ACCEPTED', 12), { status: 'STARTED', startedAt: { lte: new Date(now - 24 * HOUR) } }] },
  });
  for (const booking of open) {
    const what = `${booking.serviceTitle} on ${spoken(booking.startsAt)}`;
    if (booking.status === 'REQUESTED') {
      const waiting = { workerId: booking.workerId, answerBy: booking.answerBy };
      try {
        if (!(await passOn(booking, now))) {
          if (!(await move(booking.id, ['REQUESTED'], cancelled(booking.homeServiceId ? NOBODY : 'the worker did not answer in time'), waiting))) continue; // accepted at this very moment
          if (booking.homeServiceId) await tellNobody(booking);
          else await tellCustomer(booking, '⌛ No answer from the worker', `${booking.workerName} did not answer your request for ${what}. Please choose another worker.`);
        }
      } catch (err) {
        if (err === MOVED_ON) continue;
        throw err;
      }
      await tellWorker(booking, '⌛ Work request expired', `You did not answer the request for ${what} in time.`);
    } else if (booking.status === 'ACCEPTED') {
      if (!(await move(booking.id, ['ACCEPTED'], cancelled('the work never started')))) continue;
      await tellCustomer(booking, '⚠️ Booking closed', `The work never started: ${what}.`);
      await tellWorker(booking, '⚠️ Booking closed', `You never entered the start code: ${what}.`);
    } else {
      if (!(await move(booking.id, ['STARTED'], { status: 'COMPLETED', endedAt: new Date(now), endReason: 'closed by itself after 24 hours, without the finish code' }))) continue;
      await tellCustomer(booking, '🎉 Booking closed', `${what} is closed, because nobody entered the finish code for 24 hours. You can rate it in My Orders.`);
    }
  }
}
