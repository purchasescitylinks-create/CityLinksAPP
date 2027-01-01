import * as Location from 'expo-location';

export interface Place { latitude: number; longitude: number }

/** Where the phone is, for a button like "Use my location". Throws a sentence for the user. */
export async function currentPosition(): Promise<Place> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') throw new Error('Allow the location for CityLinks, or press the point on the map');
  try {
    const recent = await Location.getLastKnownPositionAsync({ maxAge: 60_000, requiredAccuracy: 200 });
    const { coords } = recent ?? (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
    return { latitude: coords.latitude, longitude: coords.longitude };
  } catch {
    throw new Error('Your location was not found. Switch on GPS, or press the point on the map');
  }
}
