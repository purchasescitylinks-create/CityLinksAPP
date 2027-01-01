import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { Phone, Wrench } from 'lucide-react-native';
import { ActionButton, AskSheet, CodeToShow, Notice, Question, RateOrder } from '../orders/OrderParts';
import { useBookingStep } from '../../hooks/useBookingStep';
import { bookingClosed, CANCEL_REASONS, dayTimeOf, ServiceBooking } from '../../services/bookings';
import { useFeature } from '../../services/features';
import { call } from '../../services/orders';
import { BookingTop, Facts } from './BookingParts';

/** The booked home services under My Orders, with the codes for the worker */
export function CustomerBookings({ bookings, reload }: { bookings: ServiceBooking[]; reload: () => Promise<void> }) {
  const step = useBookingStep(reload);
  const canBook = useFeature('service_booking');
  const [question, setQuestion] = useState<Question | null>(null);

  const cancel = (booking: ServiceBooking) => setQuestion({
    title: 'Cancel this booking?', message: `${booking.serviceTitle}${booking.searching ? '' : ` with ${booking.workerName}`}. Cancelling is free, but cannot be undone.`,
    yes: 'Cancel Booking', no: 'Keep Booking', reasons: CANCEL_REASONS,
    onYes: (reason) => { void step.send(booking, 'cancel', 'Your booking is cancelled', { reason }); },
  });

  if (!bookings.length) {
    return (
      <View className="items-center py-16 px-6">
        <Wrench size={40} color="#94a3b8" />
        <Text className="text-base font-bold text-slate-800 mt-3 mb-4">No services booked yet</Text>
        <ActionButton label="Book a Service" onPress={() => router.push('/services' as any)} />
      </View>
    );
  }
  return (
    <View className="gap-y-3.5">
      {bookings.map((booking) => {
        const busy = step.busy === booking.id;
        return (
          <View key={booking.id} className="bg-white rounded-2xl p-4 border border-slate-200">
            <BookingTop booking={booking} who={booking.searching ? booking.category : `${booking.workerName}${booking.workerRating ? ` (${booking.workerRating} stars)` : ''} • ${booking.category}`} extra={booking.priceLabel} />
            {booking.status === 'REQUESTED' && booking.searching && <Notice>We are finding the best free worker near you. You get a message as soon as one accepts.</Notice>}
            {booking.status === 'REQUESTED' && !!booking.answerBy && (
              <Notice>{`Waiting for ${booking.workerName} to accept. If they do not by ${dayTimeOf(booking.answerBy)}, the request ends and you can book again.`}</Notice>
            )}
            {booking.status === 'CANCELLED' && <Notice tone="red">{`Cancelled: ${booking.endReason}. You pay nothing.`}</Notice>}
            {booking.status === 'COMPLETED' && !!booking.endReason && <Notice>{`${booking.workerName}'s work was ${booking.endReason}.`}</Notice>}
            {!!booking.startOtp && <CodeToShow code={booking.startOtp} title="Start code" hint="Tell it to the worker at your door. It proves that the right person came, and the work starts." />}
            {!booking.startOtp && !!booking.finishOtp && <CodeToShow code={booking.finishOtp} title="Finish code" hint="Tell it to the worker only when the work is done and you are happy with it." />}
            <Facts rows={[['Address', booking.address], ['Your note', booking.note]]} />
            {booking.status === 'COMPLETED' && (
              <RateOrder name={booking.workerName} rating={booking.rating} feedback={booking.feedback} busy={busy}
                onRate={(rating, feedback) => { void step.send(booking, 'rate', 'Thank you for your rating', { rating, feedback }); }} />
            )}
            <View className="flex-row flex-wrap justify-end gap-2 mt-1">
              {booking.canCancel && <ActionButton kind="danger" label="Cancel Booking" disabled={busy} onPress={() => cancel(booking)} />}
              {!!booking.workerPhone && (booking.status === 'ACCEPTED' || booking.status === 'STARTED') && (
                <ActionButton kind="plain" icon={Phone} label="Call" onPress={() => { void call(booking.workerPhone); }} />
              )}
              {bookingClosed(booking) && canBook && (
                <ActionButton kind="plain" label="Book Again" onPress={() => router.push((booking.homeServiceId ? { pathname: '/book-service', params: { service: booking.homeServiceId } } : '/services') as any)} />
              )}
            </View>
          </View>
        );
      })}
      {question && <AskSheet question={question} onClose={() => setQuestion(null)} />}
    </View>
  );
}
