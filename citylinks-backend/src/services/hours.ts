import { Prisma } from '@prisma/client';
import { isExpired, SUSPENDED } from './shopRules';

/** "09:00" to "21:00". A day that closes at or before it opens closes on the next day. */
type Day = { open: string; close: string } | null; // null: closed all day
/** Sunday first. A shop without hours is always open, a worker without hours takes no bookings. */
export type Hours = Day[];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DAY = 24 * 60;
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const spoken = (time: string) => `${Number(time.slice(0, 2)) % 12 || 12}:${time.slice(3)} ${Number(time.slice(0, 2)) < 12 ? 'AM' : 'PM'}`;

/** The hours a shop sent, or undefined when they are not seven days in this form. */
export function readHours(value: unknown): Hours | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length !== 7) return undefined;
  const days = value.map((d) => (d === null ? null : TIME.test(d?.open) && TIME.test(d?.close) ? { open: d.open as string, close: d.close as string } : undefined));
  return days.includes(undefined) ? undefined : (days as Hours);
}

/** Everybody here is in India, which has one time zone and no summer time. */
function inIndia(at: Date) {
  const local = new Date(at.getTime() + 330 * 60_000);
  return { today: local.getUTCDay(), minute: local.getUTCHours() * 60 + local.getUTCMinutes() };
}

/** Whether the hours hold the whole time from this moment on */
export function covers(hours: Hours, from: Date, length: number): boolean {
  const { today, minute } = inIndia(from);
  const within = (day: Day, at: number) => {
    if (!day) return false;
    const [open, close] = [minutes(day.open), minutes(day.close)];
    return at >= open && at + length <= (close > open ? close : close + DAY);
  };
  return within(hours[today], minute) || within(hours[(today + 6) % 7], minute + DAY);
}

/** Whether a shop takes orders at this moment, and what to tell customers when it does not. */
export function openState(shop: { isPaused: boolean; openingHours: Prisma.JsonValue; status?: string; foodLicenceExpiry?: string | null }, now = new Date()): { isOpen: boolean; closedNote: string | null } {
  if (shop.isPaused || shop.status === SUSPENDED || isExpired(shop.foodLicenceExpiry, now)) return { isOpen: false, closedNote: 'The shop takes no orders right now' };
  const hours = readHours(shop.openingHours);
  if (!hours) return { isOpen: true, closedNote: null };

  const { today, minute } = inIndia(now);
  if (covers(hours, now, 1)) return { isOpen: true, closedNote: null };

  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = hours[(today + ahead) % 7];
    if (!day || (ahead === 0 && minutes(day.open) <= minute)) continue;
    const when = ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : `on ${NAMES[(today + ahead) % 7]}`;
    return { isOpen: false, closedNote: `Closed now, opens ${when} at ${spoken(day.open)}` };
  }
  return { isOpen: false, closedNote: 'Closed' };
}

export const withOpenState = <T extends Parameters<typeof openState>[0]>(shop: T) => ({ ...shop, ...openState(shop) });
