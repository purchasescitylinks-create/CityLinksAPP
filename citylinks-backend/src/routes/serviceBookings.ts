import express, { NextFunction, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticateToken, AuthenticatedRequest, requireAdmin } from '../middleware/auth';
import { invalidateCache } from '../middleware/cache';
import { allowAttempt, clearAttempts, limitTo, TOO_MANY } from '../middleware/limit';
import { requireFeature } from '../services/features';
import { accept, availabilityOf, book, bookingFor, cancel, decline, findTimes, findWorkers, listBookings, rate, saveAvailability, useCode } from '../services/bookings';
import { addHomeService, changeHomeService, listHomeServices, SKILLS } from '../services/homeServices';
import { NotPossible } from '../services/notPossible';
import { holdsRole } from '../services/ownership';
import { reviewOf } from '../services/ratings';

// Bookings of home services. The rules are in services/bookings.ts.
const router = express.Router();

/** Answers what the function returns, or why it is not possible. Anything else goes to the error handler of the server. */
const answer = (run: (req: AuthenticatedRequest) => Promise<object>, status = 200) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    res.status(status).json(await run(req));
  } catch (err) {
    if (!(err instanceof NotPossible)) return next(err);
    res.status(err.status).json({ error: err.message });
  }
};

// GET /api/service-bookings/workers?category=Plumber&date=2027-01-02&latitude=…&longitude=… - Who can come on that day
router.get('/workers', limitTo('workers', 300, 10), answer(async (req) => ({ workers: await findWorkers(req.query) })));

// GET /api/service-bookings/times?homeServiceId=…&date=2027-01-02&latitude=…&longitude=… - When somebody is free for it
router.get('/times', limitTo('workers', 300, 10), answer(async (req) => ({ times: await findTimes(req.query) })));

// What can be booked, with the price of each
router.get('/services', limitTo('home-services', 300, 10), answer(async () => ({ services: await listHomeServices(false) })));

router.use(authenticateToken);

// Staff look after the list and the prices.
router.get('/services/all', requireAdmin, answer(async () => ({ services: await listHomeServices(true), skills: SKILLS.map(({ id, name }) => ({ id, name })) })));
router.post('/services', requireAdmin, answer(async (req) => ({ service: await addHomeService(req.body) }), 201));
router.patch('/services/:id', requireAdmin, answer(async (req) => ({ service: await changeHomeService(String(req.params.id), req.body) })));

const workerOnly = async (req: AuthenticatedRequest) => {
  if (!(await holdsRole(req.user!, 'MANUAL_SERVICE_PROVIDER'))) throw new NotPossible(403, 'Only approved service providers can do this.');
};

// The worker's own hours for each weekday, and the place the distance is measured from
router.get('/availability', answer(async (req) => { await workerOnly(req); return availabilityOf(req.user!.id); }));
router.put('/availability', answer(async (req) => {
  await workerOnly(req);
  const saved = await saveAvailability(req.user!.id, req.body);
  invalidateCache(); // the list of services says who can be booked
  return saved;
}));

const sideOf = (req: AuthenticatedRequest) => (req.query.as === 'worker' ? 'WORKER' : 'CUSTOMER');
router.get('/', answer(async (req) => ({ bookings: await listBookings(req.user!.id, sideOf(req)) })));

router.post('/', requireFeature('service_booking'), answer(async (req) => {
  // Every request rings a worker's phone.
  if (!(await allowAttempt(`service-booking:${req.user!.id}`, 20, 60))) throw new NotPossible(429, TOO_MANY);
  return { booking: bookingFor(await book(req.user!, req.body), 'CUSTOMER') };
}, 201));

/** The booking, if this person is on that side of it. Nobody else learns that it exists. */
async function own(req: AuthenticatedRequest, side: 'userId' | 'workerId') {
  const booking = await prisma.serviceBooking.findFirst({ where: { id: String(req.params.id), [side]: req.user!.id } });
  if (!booking) throw new NotPossible(404, 'Booking not found');
  return booking;
}

// The customer
router.post('/:id/cancel', answer(async (req) => ({ booking: bookingFor(await cancel(await own(req, 'userId'), req.body?.reason), 'CUSTOMER') })));
router.post('/:id/rate', answer(async (req) => {
  const review = reviewOf(req.body);
  if (!review?.rating) throw new NotPossible(400, 'The rating must be 1 to 5 stars');
  return { booking: bookingFor(await rate(await own(req, 'userId'), review), 'CUSTOMER') };
}));

// The worker
router.post('/:id/accept', answer(async (req) => ({ booking: bookingFor(await accept(await own(req, 'workerId')), 'WORKER') })));
router.post('/:id/decline', answer(async (req) => ({ booking: bookingFor(await decline(await own(req, 'workerId'), req.body?.reason), 'WORKER') })));
for (const step of ['start', 'finish'] as const) {
  router.post(`/:id/${step}`, answer(async (req) => {
    const booking = await own(req, 'workerId');
    // Without a limit all 9,000 codes can be tried in a minute.
    const key = `booking:${step}:${booking.id}`;
    if (!(await allowAttempt(key, 8, 60))) throw new NotPossible(429, TOO_MANY);
    const moved = await useCode(booking, step, req.body?.otp);
    await clearAttempts(key);
    return { booking: bookingFor(moved, 'WORKER') };
  }));
}

export default router;
