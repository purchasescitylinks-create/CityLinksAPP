import { Prisma, RideBooking } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createAndSendNotification } from './notificationService';
import { assignDriversSoon } from './deliveries';
import { tellRide } from './live';

/** Moves a ride on, but only from one of the given states. Two taps at once cannot both succeed. */
export async function moveRide(id: string, from: string[], data: Prisma.RideBookingUpdateManyMutationInput) {
  const { count } = await prisma.rideBooking.updateMany({ where: { id, status: { in: from } }, data });
  if (!count) return null;
  const ride = await prisma.rideBooking.findUniqueOrThrow({ where: { id } });
  if (data.status) tellRide(id, ride.status);
  return ride;
}

export const notifyPassenger = (booking: RideBooking, type: string, title: string, message: string) =>
  booking.userId
    ? createAndSendNotification({
        userId: booking.userId, title, message, type: 'transport', route: '/book-transport',
        data: { type, bookingId: booking.id, route: '/book-transport' },
      })
    : null;

export async function notifyDriver(booking: RideBooking, type: string, title: string, message: string) {
  const driver = booking.driverId ? await prisma.transportProvider.findUnique({ where: { id: booking.driverId } }) : null;
  if (!driver?.userId) return;
  await createAndSendNotification({
    userId: driver.userId, title, message, type: 'transport', route: '/transport-dashboard',
    data: { type, bookingId: booking.id, route: '/transport-dashboard' },
  });
}

const MINUTE = 60_000;
/** How long a driver has to answer a request. The website shows the same time (ANSWER_MINUTES in its back-end/src/services/shape.ts). */
export const ANSWER_MINUTES = 5;
/** After accepting, the passenger can cancel in the first minute, and again when the driver has not come after this time. */
export const COME_MINUTES = 15;
const START_HOURS = 12;

export function mayCancel(ride: Pick<RideBooking, 'status' | 'acceptedAt' | 'createdAt'>): boolean {
  if (ride.status === 'REQUESTED') return true;
  const minutes = (Date.now() - (ride.acceptedAt ?? ride.createdAt).getTime()) / MINUTE;
  return ride.status === 'ACCEPTED' && (minutes <= 1 || minutes >= COME_MINUTES);
}

/** Ends the requests that no driver answered and the rides that never started. They would keep their driver busy for ever. */
export async function endUnansweredRides() {
  const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE);
  const unanswered = { status: 'REQUESTED', createdAt: { lte: ago(ANSWER_MINUTES) } };
  const cancelReason = 'the driver did not answer';
  // Old ones from before this rule end without a message.
  const old = await prisma.rideBooking.updateMany({ where: { ...unanswered, createdAt: { lte: ago(24 * 60) } }, data: { status: 'CANCELLED', cancelReason } });
  const forgotten = await prisma.rideBooking.updateMany({
    where: { status: 'ACCEPTED', updatedAt: { lte: ago(START_HOURS * 60) } }, data: { status: 'CANCELLED', cancelReason: 'the ride never started' },
  });
  let ended = old.count + forgotten.count;
  for (const { id } of await prisma.rideBooking.findMany({ where: unanswered, select: { id: true } })) {
    const ride = await moveRide(id, ['REQUESTED'], { status: 'CANCELLED', cancelReason });
    if (!ride) continue; // accepted at this very moment
    ended++;
    await notifyPassenger(ride, 'ride_rejected', '❌ No answer from the driver', `${ride.driverName || 'The driver'} did not answer within ${ANSWER_MINUTES} minutes. Please choose another driver.`);
    await notifyDriver(ride, 'ride_cancelled', '⌛ Ride request expired', `You did not answer the request to ${ride.destinationAddress} within ${ANSWER_MINUTES} minutes.`);
  }
  if (ended) void assignDriversSoon(); // their drivers are free again
}
