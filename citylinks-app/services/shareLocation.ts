import { AppState, Linking } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { followRide, sendPosition } from './live';

/*
 * Sends the driver's place to the passenger from accepting the ride to its end. It goes on while the driver uses a map
 * app or the screen is off: Android allows that with a notification that stays visible, without "allow all the time".
 */

const TASK = 'ride-location';
const EVERY = 5000;
export const SHARED_STATES = ['ACCEPTED', 'ONGOING', 'DESTINATION_REACHED'];

let ride: string | null = null;
let unfollow: (() => void) | null = null;
let watcher: Location.LocationSubscription | null = null;
let running = false;
let starting: Promise<boolean> | null = null;

const take = ({ coords }: Location.LocationObject) => {
  if (ride) sendPosition(ride, coords, coords.heading);
};

// Has to be defined before the app draws anything, so app/_layout.tsx loads this file.
TaskManager.defineTask<{ locations: Location.LocationObject[] }>(TASK, async ({ data }) => {
  if (!ride) return void (await Location.stopLocationUpdatesAsync(TASK).catch(() => {})); // left over from an app that was closed
  const last = data?.locations?.at(-1);
  if (last) take(last);
});

// Android also offers an approximate location, which can be a kilometre away from the car.
const exact = ({ granted, android }: Location.LocationPermissionResponse) => granted && android?.accuracy !== 'coarse';

/** For the button: the phone asks only once or twice, after that the driver has to allow it in the settings. */
export async function allowLocation(id: string): Promise<boolean> {
  const before = Date.now();
  if (await shareLocation(id)) return true;
  // An answer this quick means that the phone did not ask.
  if (!exact(await Location.getForegroundPermissionsAsync()) && Date.now() - before < 700) await Linking.openSettings();
  return false;
}

/** True once the passenger can see the driver. False without the permission, or while the app is not open. */
function start(ask: boolean): Promise<boolean> {
  if (running) return Promise.resolve(true);
  if (!ride || AppState.currentState !== 'active') return Promise.resolve(false);
  return (starting ??= begin(ask).finally(() => { starting = null; }));
}

async function begin(ask: boolean): Promise<boolean> {
  try {
    if (!exact(await (ask ? Location.requestForegroundPermissionsAsync() : Location.getForegroundPermissionsAsync()))) return false;
    try {
      await Location.startLocationUpdatesAsync(TASK, {
        accuracy: Location.Accuracy.High, timeInterval: EVERY, distanceInterval: 0, showsBackgroundLocationIndicator: true,
        activityType: Location.ActivityType.AutomotiveNavigation, pausesUpdatesAutomatically: false,
        foregroundService: {
          notificationTitle: 'Your passenger sees where you are', notificationBody: 'This ends with the ride.', notificationColor: '#2563eb', killServiceOnDestroy: true,
        },
      });
    } catch (err) {
      console.warn('[Location] Only while the app is open:', err);
      watcher = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, timeInterval: EVERY, distanceInterval: 0 }, take);
    }
    running = true;
    if (!ride) await halt(); // the ride ended while the phone asked for the permission
    return running;
  } catch (err) {
    console.warn('[Location] Not shared:', err);
    return false;
  }
}

async function halt() {
  running = false;
  watcher?.remove();
  watcher = null;
  if (await Location.hasStartedLocationUpdatesAsync(TASK).catch(() => false)) await Location.stopLocationUpdatesAsync(TASK).catch(() => {});
}

export function stopSharing() {
  ride = null;
  unfollow?.();
  unfollow = null;
  void halt();
}

/** Calling it again for the same ride is fine, and tries again after a missing permission. */
export async function shareLocation(id: string, ask = true): Promise<boolean> {
  if (ride !== id) {
    unfollow?.();
    ride = id;
    unfollow = followRide(id, (event) => {
      if ((event.type === 'ride' || event.type === 'again') && event.status && !SHARED_STATES.includes(event.status)) stopSharing();
    });
  }
  return start(ask);
}

AppState.addEventListener('change', (state) => { if (state === 'active' && ride) void start(false); });
