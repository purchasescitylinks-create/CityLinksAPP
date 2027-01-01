import React from 'react';
import { Feature, useFeature } from '../services/features';
import { Notice } from './orders/OrderParts';

const TEXT: Record<Feature, string> = {
  store_orders: 'Store orders are paused right now. Your cart is kept, so you can order later.',
  service_booking: 'Service bookings are paused right now. Please try again later.',
  transport_booking: 'Transport bookings are paused right now. Please try again later.',
  digital_services: 'Digital services are paused right now. Please try again later.',
  offers: 'Offers are paused right now. Please try again later.',
};

/** Shown while a part of CityLinks is switched off */
export const PausedNotice = ({ feature }: { feature: Feature }) => (useFeature(feature) ? null : <Notice>{TEXT[feature]}</Notice>);
