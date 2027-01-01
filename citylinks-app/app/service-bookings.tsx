import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Clock, MapPin, Phone } from 'lucide-react-native';
import RefreshableScrollView from '../components/ui/RefreshableScrollView';
import { ListSkeleton } from '../components/ui/Skeleton';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { ActionButton, AskSheet, CodeEntry, Notice, Question } from '../components/orders/OrderParts';
import { BookingTop, Facts } from '../components/services/BookingParts';
import { HoursNotice } from '../components/services/HoursNotice';
import { useBookingStep } from '../hooks/useBookingStep';
import { useLive } from '../hooks/useLive';
import { bookingClosed, dayTimeOf, DECLINE_REASONS, ServiceBooking } from '../services/bookings';
import { call, directions, errorOf } from '../services/orders';

/** The work customers asked for: accept it, start it with their first code and close it with the second. */
export default function ServiceBookingsScreen() {
  const { data, loading, error, refreshing, refresh, reload } = useLive<{ bookings: ServiceBooking[] }>('/service-bookings?as=worker', 10);
  const step = useBookingStep(reload);
  const [question, setQuestion] = useState<Question | null>(null);
  const bookings = data?.bookings ?? [];
  const waiting = bookings.filter((booking) => booking.status === 'REQUESTED').length;

  const decline = (booking: ServiceBooking) => {
    const accepted = booking.status === 'ACCEPTED';
    const customer = booking.userName || 'The customer';
    setQuestion({
      title: accepted ? 'Cancel this work?' : 'Decline this work?',
      message: `${accepted ? `Call ${customer} first. ` : ''}The work goes to another worker. This cannot be undone.`,
      yes: accepted ? 'Cancel Work' : 'Decline', no: accepted ? 'Keep Work' : 'Back', reasons: DECLINE_REASONS,
      onYes: (reason) => { void step.send(booking, 'decline', accepted ? 'You cancelled the work' : 'You declined the work', { reason }); },
    });
  };

  return (
    <SafeAreaView edges={['top', 'bottom']} className="flex-1 bg-white">
      <ScreenHeader title="Bookings" hint="Enter the customer's start code at the door, and their finish code when the work is done" home="/manual-service-dashboard" />
      <RefreshableScrollView refreshing={refreshing} onRefresh={refresh} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 40 }} className="flex-1 bg-[#f8fafc]">
        <HoursNotice />
        <View className="self-start mb-3"><ActionButton kind="plain" icon={Clock} label="Working Hours" onPress={() => router.push('/working-hours' as any)} /></View>
        {waiting > 0 && <Text className="text-sm font-bold text-slate-900 mb-3">{waiting} {waiting === 1 ? 'request waits' : 'requests wait'} for your answer</Text>}
        {loading ? <ListSkeleton /> : error ? <Notice tone="red">{errorOf(error)}</Notice> : bookings.length === 0 ? (
          <View className="items-center py-16 px-6">
            <Clock size={40} color="#94a3b8" />
            <Text className="text-base font-bold text-slate-800 mt-3">No bookings yet</Text>
            <Text className="text-xs text-slate-600 mt-1 text-center">You get requests in your working hours.</Text>
          </View>
        ) : bookings.map((booking) => {
          const busy = step.busy === booking.id;
          return (
            <View key={booking.id} className="bg-white rounded-2xl p-4 border border-slate-200 mb-3.5">
              <BookingTop booking={booking} who={`${booking.userName ?? 'Customer'} • ${booking.priceLabel}`} extra={`${booking.distanceKm} km away`} />
              {booking.status === 'REQUESTED' && !!booking.answerBy && (
                <Notice>{`Answer by ${dayTimeOf(booking.answerBy)}, or the request goes to another worker. You see the address and phone number after you accept.`}</Notice>
              )}
              {bookingClosed(booking) && !!booking.endReason && <Notice tone={booking.status === 'CANCELLED' ? 'red' : 'amber'}>{`${booking.status === 'CANCELLED' ? 'Cancelled' : 'Done'}: ${booking.endReason}.`}</Notice>}
              <Facts rows={[['Address', booking.address], ['Note', booking.note], ['Rating', booking.rating ? `${booking.rating} of 5${booking.feedback ? `: ${booking.feedback}` : ''}` : null]]} />
              {booking.status === 'ACCEPTED' && <CodeEntry key="start" label="Customer's start code" button="Start Work" busy={busy} onSubmit={(otp) => { void step.send(booking, 'start', 'The work has started', { otp }); }} />}
              {booking.status === 'STARTED' && <CodeEntry key="finish" label="Customer's finish code" button="Finish Work" busy={busy} onSubmit={(otp) => { void step.send(booking, 'finish', 'The work is done', { otp }); }} />}
              <View className="flex-row flex-wrap justify-end gap-2">
                {booking.status === 'REQUESTED' && (
                  <>
                    <ActionButton kind="danger" label="Decline" disabled={busy} onPress={() => decline(booking)} />
                    <ActionButton label="Accept Work" busy={busy} onPress={() => { void step.send(booking, 'accept', 'Work accepted. You see the address now'); }} />
                  </>
                )}
                {booking.status === 'ACCEPTED' && <ActionButton kind="danger" label="Cancel Work" disabled={busy} onPress={() => decline(booking)} />}
                {(booking.status === 'ACCEPTED' || booking.status === 'STARTED') && (
                  <>
                    {!!booking.userPhone && <ActionButton kind="plain" icon={Phone} label="Call" onPress={() => { void call(booking.userPhone); }} />}
                    <ActionButton kind="plain" icon={MapPin} label="Directions" onPress={() => { void directions(booking.address, booking.latitude, booking.longitude); }} />
                  </>
                )}
              </View>
            </View>
          );
        })}
      </RefreshableScrollView>
      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
    </SafeAreaView>
  );
}
