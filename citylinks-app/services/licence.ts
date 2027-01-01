const DAY = 86_400_000;
const INDIA = 330 * 60_000;

/** All shops are in India, and the last day of a licence still counts. */
export const daysLeft = (expiry: string) => Math.round((Date.parse(expiry) - Date.parse(new Date(Date.now() + INDIA).toISOString().slice(0, 10))) / DAY);
export const dayOf = (date: string) => new Date(date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** What the form holds. The date is written as in India: 31/12/2027. */
export interface Licence { number: string; until: string; photo: string | null }
export const NO_LICENCE: Licence = { number: '', until: '', photo: null };
export const isEmpty = ({ number, until, photo }: Licence) => !number.trim() && !until.trim() && !photo;

/** "31/12/2027" as "2027-12-31", or null when there is no such day */
function isoOf(until: string) {
  const [, day, month, year] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(until) ?? [];
  const iso = `${year}-${month}-${day}`;
  const date = new Date(iso);
  return day && !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

/** What is wrong with it, or the fields for the backend once the photo is uploaded */
export function checkLicence({ number, until, photo }: Licence): { error: string } | { foodLicence: string; foodLicenceExpiry: string } {
  const digits = number.replace(/\D/g, '');
  const day = isoOf(until);
  if (!/^[12]\d{13}$/.test(digits)) return { error: 'The FSSAI licence number has 14 digits and starts with 1 or 2' };
  if (!day) return { error: 'Enter until when the licence is valid, for example 31/12/2027' };
  if (daysLeft(day) < 0) return { error: 'This licence has expired. Send the new one' };
  if (!photo) return { error: 'Add a photo of the licence' };
  return { foodLicence: digits, foodLicenceExpiry: day };
}
