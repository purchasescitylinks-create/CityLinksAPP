import { Alert, Linking, Platform } from 'react-native';

export interface OrderLine {
  productId: string;
  productName: string;
  quantity: number;
  price: number;
  unit?: string;
  imageUrl?: string | null;
  itemTotal: number;
}

/** An order as citylinks-backend sends it. Each side gets only its own codes and ratings. */
export interface AppOrder {
  id: string;
  shopId: string;
  shopName: string | null;
  orderStatus: 'PLACED' | 'CONFIRMED' | 'READY' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
  deliveryMode: 'DELIVERY' | 'PICKUP';
  items: OrderLine[];
  /** What the shop did not have. It is no longer in `items` and not in the total. */
  missing: Pick<OrderLine, 'productId' | 'productName' | 'quantity'>[] | null;
  subtotal: number;
  deliveryFee: number;
  totalAmount: number;
  paymentStatus: string;
  userName: string | null;
  userPhone: string | null;
  userAddress: string | null;
  userLatitude: number | null;
  userLongitude: number | null;
  driverId: string | null;
  driverName: string | null;
  driverPhone: string | null;
  cancelReason: string | null;
  returnReason: string | null;
  createdAt: string;
  updatedAt: string;
  /** For the customer: the code for whoever hands over the order */
  otp?: string | null;
  /** For the shop: the code the delivery partner enters */
  pickupOtp?: string | null;
  stockWarnings?: string[];
  shopRating?: number | null;
  shopFeedback?: string | null;
  driverRating?: number | null;
  driverFeedback?: string | null;
  shop?: { address: string | null; location: string | null; phone?: string | null; latitude: number | null; longitude: number | null } | null;
}

/** How long a shop has to accept, as in citylinks-backend (src/services/deliveries.ts) */
const ACCEPT_MINUTES = 5;

export const isPickup = (order: AppOrder) => order.deliveryMode === 'PICKUP';
/** It could not be delivered. The customer pays nothing. */
export const comesBack = (order: AppOrder) => order.orderStatus === 'DISPATCHED' && !!order.returnReason;
export const isClosed = (order: AppOrder) => order.orderStatus === 'DELIVERED' || order.orderStatus === 'CANCELLED';
export const canCancel = (order: AppOrder) => ['PLACED', 'CONFIRMED', 'READY'].includes(order.orderStatus) && !order.driverId;

export const orderSteps = (order: AppOrder) =>
  isPickup(order)
    ? [['PLACED', 'Placed'], ['CONFIRMED', 'Confirmed'], ['READY', 'Ready'], ['DELIVERED', 'Collected']]
    : [['PLACED', 'Placed'], ['CONFIRMED', 'Confirmed'], ['READY', 'Packed'], ['DISPATCHED', 'Picked'], ['DELIVERED', 'Delivered']];

export const statusLabel = (order: AppOrder) =>
  order.orderStatus === 'CANCELLED' ? 'Cancelled' : comesBack(order) ? 'Coming back' : (orderSteps(order).find(([status]) => status === order.orderStatus)?.[1] ?? order.orderStatus);

export const paymentLabel = (order: AppOrder) =>
  order.orderStatus === 'CANCELLED' ? 'Nothing to pay' : order.paymentStatus === 'PAID' ? 'Paid' : isPickup(order) ? 'Pay at the shop' : 'Cash on delivery';

const time = (date: Date) => date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
export const acceptBy = (order: AppOrder) => time(new Date(new Date(order.createdAt).getTime() + ACCEPT_MINUTES * 60_000));
export const dateOf = (order: AppOrder) =>
  new Date(order.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** What can go wrong at the customer's door */
export const NOT_DELIVERED = ['Nobody was there', 'The customer did not want it', 'The address is wrong', 'The customer cannot be reached'];

export const errorOf = (err: any, fallback = 'This did not work. Please try again.'): string =>
  err?.response?.data?.error || (err?.response ? fallback : 'No connection. Check your internet and try again.');

export const call = (phone?: string | null) =>
  Linking.openURL(`tel:${String(phone ?? '').replace(/[^0-9+]/g, '')}`).catch(() => Alert.alert('Could not start the call', String(phone ?? '')));

/** Opens the maps app with the way to a place: the exact point when it is known, or else its address. */
export function directions(address?: string | null, latitude?: number | null, longitude?: number | null) {
  const place = latitude && longitude ? `${latitude},${longitude}` : address || '';
  return Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(place)}`)
    .catch(() => Alert.alert('Could not open the map', Platform.OS === 'web' ? '' : place));
}
