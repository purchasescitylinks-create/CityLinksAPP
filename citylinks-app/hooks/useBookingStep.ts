import { useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { useToast } from '../context/ToastContext';
import { errorOf } from '../services/orders';
import { ServiceBooking } from '../services/bookings';

/** Sends one step of a booking at a time, says how it went and loads the list again. */
export function useBookingStep(reload: () => Promise<void>) {
  const { showSuccess, showError } = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const running = useRef(false);
  const send = async (booking: ServiceBooking, step: string, message: string, body: object = {}) => {
    if (running.current) return;
    running.current = true;
    setBusy(booking.id);
    try {
      await apiClient.post(`/service-bookings/${booking.id}/${step}`, body);
      showSuccess(message, booking.serviceTitle);
    } catch (err) {
      showError(errorOf(err));
    }
    await reload(); // also after an error: the booking may have moved on
    running.current = false;
    setBusy(null);
  };
  return { busy, send };
}
