import { useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '../api/apiClient';
import { useApp } from '../context/AppContext';
import { Place } from './location';

export const MOST_ADDRESSES = 10;
export interface SavedAddress extends Place { id: string; name: string; address: string; isDefault: boolean }
export type AddressDetails = Place & { name: string; address: string; isDefault?: boolean };

/** One list for the cart, bookings, rides and the profile, the same as on the website. `choice` is what this order or booking uses. */
interface Kept { owner: string | null; list: SavedAddress[] | null; choice: string | 'other' | null }
let kept: Kept = { owner: null, list: null, choice: null };
const watchers = new Set<() => void>();
const set = (change: Partial<Kept>) => {
  kept = { ...kept, ...change };
  watchers.forEach((tell) => tell());
};
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => { watchers.delete(tell); };
};

/** Takes the new list over, unless somebody else has signed in meanwhile. */
const keep = (owner: string, list: SavedAddress[]) => { if (kept.owner === owner) set({ list }); };

let loading: { owner: string; done: Promise<void> } | null = null;
function load(owner: string) {
  if (loading?.owner === owner) return loading.done;
  const mine = { owner, done: Promise.resolve() };
  mine.done = (async () => {
    try {
      const { data } = await apiClient.get('/addresses');
      keep(owner, await moveOld(owner, data.addresses));
    } catch {
      if (kept.owner === owner && !kept.list) set({ list: [] }); // the address can still be typed
    } finally {
      if (loading === mine) loading = null;
    }
  })();
  loading = mine;
  return mine.done;
}

/** Places for rides were once kept on this phone only. They move to the account, as many as fit. */
async function moveOld(owner: string, list: SavedAddress[]): Promise<SavedAddress[]> {
  const key = `@citylinks_places_${owner}`;
  const old = await AsyncStorage.getItem(key).then((text) => JSON.parse(text || '[]')).catch(() => []);
  const names = new Set(list.map(({ name }) => name.toLowerCase()));
  const places = (Array.isArray(old) ? old : []).filter((place) => place?.name && place.address && !names.has(String(place.name).toLowerCase()));
  for (const { name, address, latitude, longitude } of places.slice(0, MOST_ADDRESSES - list.length).reverse()) {
    try {
      list = (await apiClient.post('/addresses', { name, address, latitude, longitude })).data.addresses;
    } catch (err: any) {
      if (!err?.response) return list; // no connection: the rest waits for the next time
    }
  }
  await AsyncStorage.multiRemove([key, '@citylinks_saved_delivery_addresses']).catch(() => undefined);
  return list;
}

export function useAddresses() {
  const { userToken, userData } = useApp();
  const owner = userToken ? userData?.id ?? null : null;
  const now = useSyncExternalStore(watch, () => kept);

  useEffect(() => {
    if (kept.owner !== owner) set({ owner, list: null, choice: null });
    if (owner) void load(owner); // the website may have changed it
  }, [owner]);

  const list = now.owner === owner && owner ? now.list ?? [] : [];
  const choice = now.owner === owner ? now.choice : null;
  return {
    list,
    signedIn: !!owner,
    /** Nobody can say yet whether there are saved ones */
    loading: !!owner && (now.owner !== owner || !now.list),
    full: list.length >= MOST_ADDRESSES,
    chosen: choice === 'other' ? null : list.find(({ id }) => id === choice) ?? list.find(({ isDefault }) => isDefault) ?? null,
    /** 'other': an address that is only typed */
    choose: (id: string | 'other') => set({ choice: id }),
    save: async (details: AddressDetails, id?: string): Promise<SavedAddress> => {
      const { data } = id ? await apiClient.patch(`/addresses/${id}`, details) : await apiClient.post('/addresses', details);
      if (owner) keep(owner, data.addresses);
      return data.address;
    },
    remove: async (id: string) => {
      const { data } = await apiClient.delete(`/addresses/${id}`);
      if (owner) keep(owner, data.addresses);
    },
  };
}
