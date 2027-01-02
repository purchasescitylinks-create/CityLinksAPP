import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { DriverPlace } from '../../services/live';
import type { Place } from '../../services/location';
import { calculateDistanceInMeters, formatDistance } from '../../utils/distance';

const ago = (seconds: number) => (seconds < 20 ? 'now' : seconds < 60 ? `${Math.round(seconds / 10) * 10} seconds ago` : `${Math.round(seconds / 60)} min ago`);

/** How far the driver is from the pickup, or during the ride from the destination, and how fresh that is */
export function DriverDistance({ place, to, riding }: { place: DriverPlace | null; to: Place | null; riding: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  const seconds = place ? Math.max(0, (now - place.at) / 1000) : 0;
  const far = place && to ? formatDistance(calculateDistanceInMeters(place.latitude, place.longitude, to.latitude, to.longitude)).shortText : '';
  const where = !place ? 'Waiting for the driver’s location…' : !far ? 'Driver’s location' : riding ? `${far} to go` : `Driver is ${far} away`;
  return (
    <View pointerEvents="none" accessibilityLiveRegion="polite" className="absolute top-3 self-center flex-row items-center gap-2 rounded-full bg-white px-4 py-2 shadow-md">
      <View className={`w-2 h-2 rounded-full ${place && seconds < 60 ? 'bg-emerald-500' : 'bg-slate-400'}`} />
      <Text className="text-xs font-extrabold text-slate-900">{where}</Text>
      {place && <Text className="text-xs text-slate-600">{ago(seconds)}</Text>}
    </View>
  );
}
