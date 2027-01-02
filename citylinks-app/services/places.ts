import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Place } from './location';

export interface SavedPlace extends Place { name: string; address: string }

const MOST = 8;

/** Places for the next ride, such as home and work. They stay on this phone, apart for each account. */
export function useSavedPlaces(userId?: string | null) {
  const key = `@citylinks_places_${userId || 'guest'}`;
  const [places, setPlaces] = useState<SavedPlace[]>([]);

  useEffect(() => {
    let here = true;
    AsyncStorage.getItem(key)
      .then((text) => JSON.parse(text || '[]'))
      .catch(() => [])
      .then((saved) => { if (here) setPlaces(Array.isArray(saved) ? saved : []); });
    return () => { here = false; };
  }, [key]);

  const save = useCallback((next: SavedPlace[]) => {
    setPlaces(next);
    return AsyncStorage.setItem(key, JSON.stringify(next));
  }, [key]);

  const without = (name: string) => places.filter((place) => place.name.toLowerCase() !== name.toLowerCase());
  return {
    places,
    /** The newest first. One with the same name is replaced. */
    add: (place: SavedPlace) => save([place, ...without(place.name)].slice(0, MOST)),
    remove: (name: string) => save(without(name)),
  };
}
