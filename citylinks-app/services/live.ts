import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from '../api/apiClient';
import type { Place } from './location';

/*
 * One open connection for the rides on the screen: where the driver is, chat messages and every step of the ride.
 * The other side is src/services/live.ts of citylinks-backend. Without a connection the screens ask again every few
 * seconds, as they did before, so they check `isLive`.
 */

export type LiveEvent =
  | { type: 'position'; lat: number; lng: number; heading: number | null; seconds: number }
  | { type: 'message'; message: any }
  | { type: 'ride'; status: string }
  /** Connected: something may have changed before, so load it */
  | { type: 'again'; status?: string }
  | { type: 'refused' };
type Listener = (event: LiveEvent) => void;

const SILENT = 25_000; // the server says something every 10 seconds
const SLOWEST = 30_000;

const rides = new Map<string, { listeners: Set<Listener>; live: boolean; last?: LiveEvent & { type: 'position' }; lastAt: number }>();
let socket: WebSocket | null = null;
let ready = false;
let heard = 0;
let tries = 0;
let triedAt = 0;
let refused = false; // the sign-in does not count any more
let timer: ReturnType<typeof setTimeout> | undefined;

const send = (message: object) => { if (ready) socket?.send(JSON.stringify(message)); };
const tell = (ride: string, event: LiveEvent) => rides.get(ride)?.listeners.forEach((listener) => listener(event));

/** Whether news about this ride comes by itself at the moment */
export const isLive = (ride?: string | null) => !!ride && ready && !!rides.get(ride)?.live && Date.now() - heard < SILENT;

function drop() {
  const old = socket;
  socket = null;
  ready = false;
  rides.forEach((ride) => { ride.live = false; });
  if (!old) return;
  old.onopen = old.onmessage = old.onclose = old.onerror = null;
  old.close();
}

function later() {
  clearTimeout(timer);
  if (!rides.size || refused) return;
  // Not all phones at once when the server comes back
  timer = setTimeout(() => { void connect(); }, Math.min(SLOWEST, 1000 * 2 ** tries++) * (0.5 + Math.random() / 2));
}

async function connect() {
  clearTimeout(timer);
  if (!rides.size || refused) return;
  drop();
  triedAt = Date.now();
  const token = await AsyncStorage.getItem('user_token').catch(() => null);
  if (!token || socket || !rides.size) return;
  const mine = (socket = new WebSocket(`${String(apiClient.defaults.baseURL).replace(/^http/, 'ws')}/live`));
  const lost = (code?: number) => {
    if (socket !== mine) return;
    drop();
    refused = code === 4401;
    later();
  };
  mine.onopen = () => mine.send(JSON.stringify({ type: 'hello', token }));
  mine.onerror = () => lost();
  mine.onclose = ({ code }) => lost(code);
  mine.onmessage = ({ data }) => {
    heard = Date.now();
    const news = JSON.parse(String(data));
    const ride = rides.get(news.ride);
    if (news.type === 'welcome') {
      ready = true;
      tries = 0;
      rides.forEach((_ride, id) => send({ type: 'watch', ride: id }));
    } else if (news.type === 'watching') {
      if (ride) ride.live = true;
      tell(news.ride, { type: 'again', status: news.status });
    } else if (news.type === 'no') {
      tell(news.ride, { type: 'refused' });
    } else if (ride && news.type !== 'beat') {
      if (news.type === 'position') [ride.last, ride.lastAt] = [news, heard];
      tell(news.ride, news);
    }
  };
}

/** Connects again when nothing was heard for long. Also called from the background, where timers stand still. */
function wake() {
  if (!rides.size || refused) return;
  if (socket && Date.now() - Math.max(heard, triedAt) < SILENT) return;
  if (!socket && Date.now() - triedAt < 2000) return;
  void connect();
}
AppState.addEventListener('change', (state) => {
  if (state !== 'active') return;
  tries = 0;
  wake();
});
setInterval(wake, 5000);

/** Hears everything about one ride until the returned function is called */
export function followRide(id: string, listener: Listener): () => void {
  const ride = rides.get(id) ?? { listeners: new Set<Listener>(), live: false, lastAt: 0 };
  const first = !rides.has(id);
  rides.set(id, ride);
  ride.listeners.add(listener);
  refused = false;
  if (first) send({ type: 'watch', ride: id });
  if (!socket) void connect();
  else if (ride.live) {
    setTimeout(() => {
      if (!ride.listeners.has(listener)) return;
      listener({ type: 'again' });
      if (ride.last) listener({ ...ride.last, seconds: ride.last.seconds + (Date.now() - ride.lastAt) / 1000 });
    });
  }
  return () => {
    ride.listeners.delete(listener);
    // A screen that draws again leaves and comes back at once.
    setTimeout(() => {
      if (ride.listeners.size || rides.get(id) !== ride) return;
      rides.delete(id);
      send({ type: 'leave', ride: id });
      if (!rides.size) { clearTimeout(timer); drop(); }
    }, 3000);
  };
}

export function sendPosition(ride: string, { latitude, longitude }: Place, heading?: number | null) {
  wake();
  if (rides.get(ride)?.live) send({ type: 'position', ride, lat: latitude, lng: longitude, heading: heading ?? null });
}

/** After signing out: nothing of the old account stays connected. */
export function endLive() {
  rides.clear();
  clearTimeout(timer);
  drop();
}

export interface DriverPlace extends Place { heading: number | null; at: number }

/** Where the driver of this ride is. Null until it is known. */
export function useDriverPlace(ride?: string | null): DriverPlace | null {
  const [found, setFound] = useState<{ ride: string; place: DriverPlace } | null>(null);
  useEffect(() => {
    if (!ride) return;
    return followRide(ride, (event) => {
      if (event.type !== 'position') return;
      setFound({ ride, place: { latitude: event.lat, longitude: event.lng, heading: event.heading, at: Date.now() - event.seconds * 1000 } });
    });
  }, [ride]);
  return found && found.ride === ride ? found.place : null;
}
