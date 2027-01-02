/** A booked home service as citylinks-backend sends it. Each side gets only what it may see: the codes only the customer, the address the worker after accepting. */
export interface ServiceBooking {
  id: string;
  homeServiceId: string | null;
  serviceTitle: string;
  category: string;
  priceLabel: string;
  workerName: string;
  workerPhone?: string | null;
  workerRating?: number | null;
  /** No worker has accepted yet. The customer does not learn who is asked. */
  searching?: boolean;
  userName: string | null;
  userPhone?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  distanceKm: number;
  note: string | null;
  startsAt: string;
  answerBy: string | null;
  status: 'REQUESTED' | 'ACCEPTED' | 'STARTED' | 'COMPLETED' | 'CANCELLED';
  startOtp?: string | null;
  finishOtp?: string | null;
  canCancel?: boolean;
  endReason: string | null;
  rating: number | null;
  feedback: string | null;
}

/** What customers book, with the same price for every worker. Staff look after the list. */
export interface HomeService {
  id: string;
  skill: string;
  skillName: string;
  /** The tile it belongs to, see serviceGroups.ts */
  group: string;
  name: string;
  description: string;
  price: number;
  priceFrom: boolean;
  priceLabel: string;
  hours: number;
  isActive: boolean;
  /** A worker with this skill takes bookings. */
  canBook?: boolean;
  /** How many of them, for staff */
  workers?: number;
}

export const BOOKING_STEPS = [['REQUESTED', 'Requested'], ['ACCEPTED', 'Accepted'], ['STARTED', 'Working'], ['COMPLETED', 'Done']];
export const bookingLabel = (booking: ServiceBooking) => BOOKING_STEPS.find(([status]) => status === booking.status)?.[1] ?? 'Cancelled';
export const bookingClosed = (booking: ServiceBooking) => booking.status === 'COMPLETED' || booking.status === 'CANCELLED';

export const CANCEL_REASONS = ['I no longer need it', 'The time does not suit me', 'The worker did not come', 'Another reason'];
export const DECLINE_REASONS = ['I have other work at that time', 'It is too far', 'I do not do this kind of work', 'I am ill', 'Another reason'];

const DAY = 86_400_000;
const INDIA = 330 * 60_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Hours of workers are Indian time, whatever the phone is set to. Read the result with the UTC getters. */
const inIndia = (when: string | number) => new Date(new Date(when).getTime() + INDIA);

/** 3:00 PM */
export const timeOf = (when: string) => {
  const date = inIndia(when);
  return `${date.getUTCHours() % 12 || 12}:${String(date.getUTCMinutes()).padStart(2, '0')} ${date.getUTCHours() < 12 ? 'AM' : 'PM'}`;
};
/** Fri 3:00 PM */
export const dayTimeOf = (when: string) => `${DAYS[inIndia(when).getUTCDay()]} ${timeOf(when)}`;
/** Fri, 2 Jan, 3:00 PM */
export const fullTimeOf = (when: string) => {
  const date = inIndia(when);
  return `${DAYS[date.getUTCDay()]}, ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}, ${timeOf(when)}`;
};
/** Today and the next six days. citylinks-backend takes no later ones. */
export const nextDays = () => Array.from({ length: 7 }, (_, i) => {
  const day = inIndia(Date.now() + i * DAY);
  return { date: day.toISOString().slice(0, 10), label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : DAYS[day.getUTCDay()], number: `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}` };
});
