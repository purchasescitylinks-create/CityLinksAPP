import { Prisma, ServiceBooking } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { FARTHEST_KM, kmBetween, newCode } from './deliveries';
import { covers, Hours, readHours } from './hours';
import { createAndSendNotification } from './notificationService';
import { refreshWorkerRating } from './ratings';

// Bookings of home services. A customer asks a worker for one hour, the worker accepts, and two codes of the customer
// prove that the worker came and that the work is done.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const INDIA = 330 * MINUTE;
/** A slot can be booked until this long before it starts. */
const LEAD = HOUR;
/** Today and the days after it */
const DAYS = 7;
/** Working time a worker has to answer a request */
const ANSWER_MINUTES = 30;
/** So that nobody blocks the whole day of a worker, or of several */
const MOST_OPEN = 5;

/** In one of these, a booking keeps its hour. The index "ServiceBooking_slot_key" in services/ownership.ts lists the same. */
export const OPEN_BOOKINGS = ['REQUESTED', 'ACCEPTED', 'STARTED'];

/** What the person is told. `status` is the answer of the route. */
export class NotPossible extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const place = (latitude: unknown, longitude: unknown) => {
  const [lat, lng] = [latitude, longitude].map((value) => (value == null || value === '' ? NaN : Number(value)));
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { latitude: lat, longitude: lng } : null;
};
const line = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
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

/** All workers with this skill who have a free hour on that day: the best rated first, and among equals the nearest. */
export async function findWorkers(query: any, now = Date.now()) {
  const [skill, date] = [line(query.category, 60), String(query.date ?? '')];
  if (!skill) throw new NotPossible(400, 'Choose what you need help with');
  if (!Array.from({ length: DAYS }, (_, i) => day(now + i * 24 * HOUR)).includes(date)) throw new NotPossible(400, `Choose a day from today to ${DAYS - 1} days ahead`);
  const customer = place(query.latitude, query.longitude);

  const services = await prisma.service.findMany({ where: { category: { equals: skill, mode: 'insensitive' }, isAvailable: true, ownerId: { not: null } }, omit: { ownerId: false } });
  const ids = [...new Set(services.map((s) => s.ownerId!))];
  const midnight = Date.parse(`${date}T00:00:00+05:30`);
  const [profiles, taken] = await Promise.all([
    prisma.workerProfile.findMany({ where: { userId: { in: ids }, hours: { not: Prisma.DbNull } } }),
    prisma.serviceBooking.findMany({
      where: { workerId: { in: ids }, status: { in: OPEN_BOOKINGS }, startsAt: { gte: new Date(midnight), lt: new Date(midnight + 24 * HOUR) } }, select: { workerId: true, startsAt: true },
    }),
  ]);
  const workers = new Map(profiles.map((profile) => {
    const busy = new Set(taken.filter((b) => b.workerId === profile.userId).map((b) => b.startsAt.getTime()));
    const hours = readHours(profile.hours);
    const slots = Array.from({ length: 24 }, (_, hour) => midnight + hour * HOUR)
      .filter((start) => start >= now + LEAD && !busy.has(start) && !!hours && covers(hours, new Date(start), 60));
    return [profile.userId, { slots, km: customer && kmBetween(customer, profile) }] as const;
  }));

  return services.flatMap(({ ownerId, ...service }) => {
    const worker = workers.get(ownerId!);
    return worker?.slots.length && (worker.km === null || worker.km <= FARTHEST_KM) ? [{ service, ...worker }] : [];
  }).sort((a, b) => (b.service.rating ?? 0) - (a.service.rating ?? 0) || (a.km ?? FARTHEST_KM) - (b.km ?? FARTHEST_KM))
    // In halves of a kilometre: exact distances from a few places would show where the worker lives.
    .map(({ service, slots, km }) => ({ service, distanceKm: km === null ? null : Math.max(0.5, Math.round(km * 2) / 2), slots: slots.map((start) => new Date(start).toISOString()) }));
}

// --- Booking ---

/** When the request ends without an answer. Time in which the worker does not work does not count. */
export function answerTime(hours: Hours, now: number, startsAt: number): Date {
  let at = now;
  for (let worked = 0; worked < ANSWER_MINUTES && at < startsAt; at += 5 * MINUTE) if (covers(hours, new Date(at), 1)) worked += 5;
  return new Date(Math.min(at, startsAt));
}

export async function book(user: { id: string; fullName: string | null; email: string; phone: string | null }, body: any, now = Date.now()) {
  const service = await prisma.service.findFirst({ where: { id: String(body?.serviceId ?? ''), isAvailable: true }, omit: { ownerId: false } });
  if (!service?.ownerId) throw new NotPossible(404, 'This service cannot be booked any more');
  const workerId = service.ownerId;
  if (workerId === user.id) throw new NotPossible(400, 'You cannot book yourself');
  const [address, at, start] = [line(body.address, 300), place(body.latitude, body.longitude), Date.parse(String(body.startsAt))];
  if (!address) throw new NotPossible(400, 'Enter the address where the work is');
  if (!at) throw new NotPossible(400, 'Set the address on the map, so that the worker finds it');
  const phone = line(body.userPhone, 20) || user.phone;
  if (!phone) throw new NotPossible(400, 'Add your mobile number to your profile first, so that the worker can call you');

  const profile = await prisma.workerProfile.findUnique({ where: { userId: workerId } });
  const hours = readHours(profile?.hours ?? null);
  const [first, last] = [Date.parse(`${day(now)}T00:00:00+05:30`), Date.parse(`${day(now + DAYS * 24 * HOUR)}T00:00:00+05:30`)];
  if (!profile || !hours || !Number.isFinite(start) || start < now + LEAD || start >= last || (start - first) % HOUR || !covers(hours, new Date(start), 60)) {
    throw new NotPossible(409, 'This time is not available any more. Please choose another one');
  }
  const km = kmBetween(at, profile);
  if (km === null || km > FARTHEST_KM) throw new NotPossible(409, `This worker is too far away. Workers come up to ${FARTHEST_KM} km`);

  const mine = { userId: user.id, status: { in: OPEN_BOOKINGS } };
  const startsAt = new Date(start);
  const same = () => prisma.serviceBooking.findFirst({ where: { ...mine, workerId, startsAt } });
  // The same request sent again gets the booking it already made.
  const before = await same();
  if (before) return before;
  if ((await prisma.serviceBooking.count({ where: mine })) >= MOST_OPEN) throw new NotPossible(409, `You already have ${MOST_OPEN} open bookings. Finish or cancel one first`);

  const startOtp = newCode();
  let finishOtp = newCode();
  while (finishOtp === startOtp) finishOtp = newCode();
  let booking: ServiceBooking;
  try {
    booking = await prisma.serviceBooking.create({
      data: {
        userId: user.id, userName: user.fullName || user.email.split('@')[0], userPhone: phone,
        workerId, workerName: service.providerName, workerPhone: service.phone,
        serviceId: service.id, serviceTitle: service.title, category: service.category, priceLabel: service.priceLabel,
        address, ...at, distanceKm: Math.round(km * 10) / 10, note: line(body.note, 500) || null,
        startsAt, answerBy: answerTime(hours, now, start), status: 'REQUESTED', startOtp, finishOtp,
      },
    });
  } catch (err: any) {
    // The database lets only one open booking have this hour of this worker.
    if (err?.code !== 'P2002') throw err;
    const twin = await same();
    if (twin) return twin;
    throw new NotPossible(409, 'Somebody else just took this time. Please choose another one');
  }
  await tellWorker(booking, '🛠️ New work request', `${booking.serviceTitle} on ${spoken(startsAt)}, ${booking.distanceKm} km away. Accept it by ${spoken(booking.answerBy)}.`);
  return booking;
}

const tell = (userId: string, booking: ServiceBooking, title: string, message: string, route: string) =>
  createAndSendNotification({ userId, title, message, type: 'service', route, data: { bookingId: booking.id } });
const tellCustomer = (b: ServiceBooking, title: string, message: string) => tell(b.userId, b, title, message, '/services');
const tellWorker = (b: ServiceBooking, title: string, message: string) => tell(b.workerId, b, title, message, '/manual-service-dashboard');

// --- What each side sees ---

/** The customer gets the finish code only when the work has started, so that nobody can ask for both at the door. */
export function bookingFor({ startOtp, finishOtp, workerId, userId, ...b }: ServiceBooking, side: 'CUSTOMER' | 'WORKER') {
  if (side === 'CUSTOMER') {
    return { ...b, startOtp: b.status === 'ACCEPTED' ? startOtp : null, finishOtp: b.status === 'STARTED' ? finishOtp : null, canCancel: ['REQUESTED', 'ACCEPTED'].includes(b.status) };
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
  const taken = await move(booking.id, ['REQUESTED'], { status: 'ACCEPTED', acceptedAt: now }, { answerBy: { gt: now } });
  if (!taken) throw MOVED_ON;
  await tellCustomer(taken, '✅ Booking accepted', `${taken.workerName} comes on ${spoken(taken.startsAt)} for ${taken.serviceTitle}. Tell them the start code from My Orders when they are at your door.`);
  return taken;
}

/** Before accepting, or later when something comes up. */
export async function decline(booking: ServiceBooking, reason: unknown) {
  const why = line(reason, 200);
  const ended = await move(booking.id, ['REQUESTED', 'ACCEPTED'], cancelled(why ? `the worker cannot come: ${why}` : 'the worker cannot come'));
  if (!ended) throw MOVED_ON;
  await tellCustomer(ended, '❌ The worker cannot come', `${ended.workerName} cannot do ${ended.serviceTitle} on ${spoken(ended.startsAt)}. Please choose another worker or time.`);
  return ended;
}

/** The caller limits the guesses. */
export async function useCode(booking: ServiceBooking, step: 'start' | 'finish', code: unknown) {
  const [from, right] = step === 'start' ? ['ACCEPTED', booking.startOtp] : ['STARTED', booking.finishOtp];
  if (booking.status !== from) throw MOVED_ON;
  if (String(code ?? '').trim() !== right) throw new NotPossible(400, 'This code is not right. Ask the customer for the one they see now');
  const now = new Date();
  const moved = await move(booking.id, [from], step === 'start' ? { status: 'STARTED', startedAt: now } : { status: 'COMPLETED', endedAt: now });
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
      if (!(await move(booking.id, ['REQUESTED'], cancelled('the worker did not answer in time')))) continue; // accepted at this very moment
      await tellCustomer(booking, '⌛ No answer from the worker', `${booking.workerName} did not answer your request for ${what}. Please choose another worker.`);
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
