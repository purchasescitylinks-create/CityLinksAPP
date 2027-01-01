import React from 'react';
import { Text, View } from 'react-native';
import { Badge, ProgressLine, toneOf } from '../orders/OrderParts';
import { BOOKING_STEPS, bookingLabel, fullTimeOf, ServiceBooking } from '../../services/bookings';

/** Name, time and progress of a booking. `who` is the other side. */
export function BookingTop({ booking, who, extra }: { booking: ServiceBooking; who: string; extra: string }) {
  return (
    <>
      <View className="flex-row items-start justify-between">
        <View className="flex-1 mr-2">
          <Text className="text-base font-extrabold text-slate-900">{booking.serviceTitle}</Text>
          <Text className="text-xs text-slate-600 mt-0.5">{who}</Text>
        </View>
        <Badge label={bookingLabel(booking)} tone={toneOf(booking.status, 'REQUESTED', 'COMPLETED')} />
      </View>
      <View className="flex-row flex-wrap justify-between gap-x-3 mt-2">
        <Text className="text-sm font-bold text-slate-900">{fullTimeOf(booking.startsAt)}</Text>
        <Text className="text-xs text-slate-600">{extra}</Text>
      </View>
      <ProgressLine steps={BOOKING_STEPS} status={booking.status} />
    </>
  );
}

export function Facts({ rows }: { rows: [string, string | null | undefined][] }) {
  const filled = rows.filter(([, value]) => value);
  return filled.length ? (
    <View className="bg-slate-50 border border-slate-200 rounded-xl p-3 mb-2.5 gap-y-1.5">
      {filled.map(([name, value]) => (
        <View key={name} className="flex-row">
          <Text className="w-20 text-xs text-slate-600">{name}</Text>
          <Text className="flex-1 text-xs font-bold text-slate-900">{value}</Text>
        </View>
      ))}
    </View>
  ) : null;
}
