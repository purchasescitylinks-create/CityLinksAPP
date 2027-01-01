import React from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { ActionButton, Notice } from '../orders/OrderParts';
import { useLive } from '../../hooks/useLive';
import { Hours } from '../WeekHours';

export interface Availability { hours: Hours | null; latitude: number | null; longitude: number | null }

/** Tells a worker who has not set working hours that customers cannot book them. */
export function HoursNotice() {
  const { data } = useLive<Availability>('/service-bookings/availability', 120);
  if (!data || data.hours) return null;
  return (
    <Notice>
      <Text className="text-sm font-extrabold text-slate-900">Customers cannot book you yet</Text>
      <Text className="text-xs text-slate-700 mt-0.5 mb-2.5 leading-4">Set your working hours and the place you start from.</Text>
      <View className="self-start"><ActionButton label="Set Working Hours" onPress={() => router.push('/working-hours' as any)} /></View>
    </Notice>
  );
}
