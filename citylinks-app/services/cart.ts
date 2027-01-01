import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '../api/apiClient';

export interface CartProduct {
  id: string;
  name: string;
  price: number;
  unit: string;
  stock: number;
  imageUrl?: string | null;
  shop?: { id: string; name: string; location?: string; category?: string };
}
export interface CartItem { id: string; productId: string; quantity: number; product: CartProduct; itemTotal: number }

/** The cart of somebody who has not signed in stays on the phone and moves to the account with the next sign-in. */
const GUEST = '@citylinks_guest_cart';
const signedIn = async () => !!(await AsyncStorage.getItem('user_token'));

async function guestItems(): Promise<CartItem[]> {
  try {
    const items = JSON.parse((await AsyncStorage.getItem(GUEST)) ?? '[]');
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}
const keep = (items: CartItem[]) => AsyncStorage.setItem(GUEST, JSON.stringify(items));

export async function loadCart(): Promise<CartItem[]> {
  return (await signedIn()) ? (await apiClient.get('/cart')).data.items ?? [] : guestItems();
}

export async function countCart(): Promise<number> {
  return (await signedIn()) ? (await apiClient.get('/cart/count')).data.count ?? 0 : (await guestItems()).reduce((sum, item) => sum + item.quantity, 0);
}

/** Exactly this many of a product are in the cart afterwards; 0 takes it out. */
export async function setInCart(product: CartProduct, quantity: number) {
  if (await signedIn()) {
    await apiClient.post('/cart/items', { productId: product.id, quantity, setExact: true });
    return;
  }
  const items = await guestItems();
  const { id, name, price, unit, stock, imageUrl, shop } = product;
  const item: CartItem = { id: `guest-${id}`, productId: id, quantity, product: { id, name, price, unit, stock, imageUrl, shop }, itemTotal: Math.round(price * quantity * 100) / 100 };
  const at = items.findIndex((old) => old.productId === id);
  if (at < 0) items.unshift(item);
  else items[at] = item;
  await keep(items.filter((one) => one.quantity > 0));
}

export async function clearCart() {
  if (await signedIn()) await apiClient.delete('/cart/clear');
  else await AsyncStorage.removeItem(GUEST);
}

let moving: Promise<void> | null = null;
/** After the sign-in: what was put into the cart before joins the cart of the account. */
export function moveGuestCart() {
  return (moving ??= (async () => {
    if (!(await signedIn())) return;
    for (const item of await guestItems()) {
      try {
        await apiClient.post('/cart/items', { productId: item.productId, quantity: item.quantity });
      } catch (err: any) {
        if (err?.response?.status !== 404) return; // the rest waits for the next start; a product that is gone is dropped
      }
      await keep((await guestItems()).filter((one) => one.productId !== item.productId));
    }
  })().finally(() => { moving = null; }));
}
