import { useEffect, useState } from 'react';
import { apiClient } from '../api/apiClient';

export type Feature = 'store_orders' | 'service_booking' | 'transport_booking' | 'digital_services' | 'offers';

const FRESH_MS = 60_000;
let known: Partial<Record<Feature, boolean>> = {};
let asked = 0;

/** False only while the switch is off for the app. The server refuses the order, ride or booking too. Without an answer everything stays on. */
export function useFeature(feature: Feature) {
  const [on, setOn] = useState(known[feature] !== false);
  useEffect(() => {
    let open = true;
    const load = async () => {
      if (Date.now() - asked > FRESH_MS) {
        asked = Date.now();
        try {
          known = (await apiClient.get('/features', { timeout: 8000 })).data ?? {};
        } catch { /* keeps what it knew */ }
      }
      if (open) setOn(known[feature] !== false);
    };
    void load();
    // A second look for a page that opened while another one was already asking
    const again = setTimeout(() => { if (open) setOn(known[feature] !== false); }, 2000);
    const timer = setInterval(() => { void load(); }, FRESH_MS + 1000);
    return () => { open = false; clearTimeout(again); clearInterval(timer); };
  }, [feature]);
  return on;
}
