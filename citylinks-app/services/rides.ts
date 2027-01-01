import { useEffect, useState } from 'react';

/** As citylinks-backend moves a ride, with the words for the passenger and the driver */
export const RIDE_STEPS = [['REQUESTED', 'Booked'], ['ACCEPTED', 'Accepted'], ['ONGOING', 'Riding'], ['DESTINATION_REACHED', 'Arrived'], ['COMPLETED', 'Done']];

/** An accepted ride can be cancelled for a minute, and again when the driver has not come. As in citylinks-backend. */
const FREE_MINUTES = 1;
const COME_MINUTES = 15;

interface Ride { status?: string; acceptedAt?: string | null; createdAt?: string }

export const CANCEL_RULE = `You can cancel within ${FREE_MINUTES} minute after the driver accepts, or when the driver has not come after ${COME_MINUTES} minutes.`;

function mayCancel(ride: Ride | null, now: number) {
  if (ride?.status === 'REQUESTED') return true;
  if (ride?.status !== 'ACCEPTED') return false;
  const minutes = (now - Date.parse(ride.acceptedAt || ride.createdAt || '')) / 60_000;
  return !(minutes >= FREE_MINUTES && minutes < COME_MINUTES);
}

/** Changes by itself when the minute is over */
export function useMayCancel(ride: Ride | null) {
  const [now, setNow] = useState(Date.now);
  const waits = ride?.status === 'ACCEPTED';
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => setNow(Date.now()), 2000);
    return () => clearInterval(timer);
  }, [waits]);
  return mayCancel(ride, now);
}
