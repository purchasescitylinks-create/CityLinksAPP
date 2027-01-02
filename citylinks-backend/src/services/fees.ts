import { FARTHEST_KM, kmBetween } from './deliveries';

/** Rupees */
const BASE = 25;
const FREE_ABOVE = 200;
const NEAR_KM = 3;
const PER_KM = 6;

/** The rule from before the distance counted. Phone apps that do not ask for the fee still show it, so their orders cost what they show. */
export const flatFee = (subtotal: number) => (subtotal > FREE_ABOVE || subtotal === 0 ? 0 : BASE);

/** The first 3 km cost 25 rupees, or nothing above 200 rupees. Each further km that is begun costs 6. */
export const feeFor = (subtotal: number, km: number | null) => flatFee(subtotal) + Math.max(0, Math.ceil((km ?? 0) - NEAR_KM)) * PER_KM;

/** For customers, on the website and in the app */
export const FEE_RULE = `₹${BASE} up to ${NEAR_KM} km, free above ₹${FREE_ABOVE}. Each further km costs ₹${PER_KM}.`;

type Place = { latitude: number | null; longitude: number | null };

/** What the delivery costs, or why the shop does not deliver there. Without both places it counts as near. */
export function quote(shop: Place & { name: string }, place: Place, subtotal: number) {
  const km = kmBetween(shop, place);
  const tooFar = km !== null && km > FARTHEST_KM;
  return {
    deliveryFee: feeFor(subtotal, km),
    distanceKm: km === null ? null : Math.round(km * 10) / 10,
    error: tooFar ? `${shop.name} is ${Math.round(km)} km away. Shops deliver up to ${FARTHEST_KM} km. Choose another shop, or pick it up yourself.` : null,
  };
}
