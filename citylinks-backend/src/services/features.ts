import type { NextFunction, Request, Response } from 'express';
import { fromWebsite } from '../lib/visitor';

/*
 * The switches in Flagsmith for the phone app. Each has three: `store_orders` for everybody, `store_orders_app` for the phone
 * app only, and `store_orders_web` for the website only, which its middleware looks after (back-end/src/services/features.ts there).
 */
const PAUSED = {
  store_orders: 'Store orders are paused right now. Please try again later.',
  service_booking: 'Service bookings are paused right now. Please try again later.',
  transport_booking: 'Transport bookings are paused right now. Please try again later.',
};
// Digital services and offers are only shown, so nothing is refused there: their lists are empty while they are off.
const FEATURES = ['store_orders', 'service_booking', 'transport_booking', 'digital_services', 'offers'] as const;
export type Feature = (typeof FEATURES)[number];
type Features = Record<Feature, boolean>;
const every = (isOn: (name: Feature) => boolean) => Object.fromEntries(FEATURES.map((name) => [name, isOn(name)])) as Features;

const key = process.env.FLAGSMITH_ENVIRONMENT_KEY;
const address = process.env.FLAGSMITH_API_URL;
// Flagsmith's own cloud limits the calls per month. Your own server does not.
const KEEP_MS = address ? 10_000 : 60_000;

// Everything is on without Flagsmith, and for a switch that does not exist there.
let features = every(() => true);
let checkedAt = 0;
let checking: Promise<void> | null = null;

async function check() {
  try {
    const answer = await fetch(`${(address || 'https://edge.api.flagsmith.com/api/v1').replace(/\/+$/, '')}/flags/`, {
      headers: { 'X-Environment-Key': key! }, signal: AbortSignal.timeout(2000),
    });
    if (!answer.ok) throw new Error(`status ${answer.status}`);
    const flags = (await answer.json()) as { enabled: boolean; feature: { name: string } }[];
    const enabled = (name: string) => flags.find((flag) => flag.feature.name === name)?.enabled ?? true;
    features = every((name) => enabled(name) && enabled(`${name}_app`));
  } catch (err) {
    console.error('[Features] Flagsmith did not answer, keeping the last known switches:', (err as Error).message);
  }
  checkedAt = Date.now(); // also after a failure, so an outage does not slow down every request
}

/** What is on in the phone app. Each process asks Flagsmith at most once per KEEP_MS. */
export async function appFeatures(): Promise<Features> {
  if (key && Date.now() - checkedAt >= KEEP_MS) await (checking ??= check().finally(() => { checking = null; }));
  return features;
}

/** Refuses a request of the phone app while the feature is off for it. The website's middleware has checked its own switch already. */
export const requireFeature = (name: keyof typeof PAUSED) => async (req: Request, res: Response, next: NextFunction) => {
  if (fromWebsite(req) || (await appFeatures())[name]) return next();
  res.status(409).json({ error: PAUSED[name] }); // not a 503: protect.ts hides the text of those, and they count as failures in Grafana
};

/**
 * Answers the phone app with an empty list while the feature is off for it, also versions that know nothing of the switch.
 * Dashboards ask for the entries of one name, or for all of them, and keep getting those. Goes before the cache.
 */
export const emptyWhileOff = (name: Feature) => async (req: Request, res: Response, next: NextFunction) => {
  const { merchantName, providerName, all } = req.query;
  if (merchantName || providerName || all === 'true' || fromWebsite(req) || (await appFeatures())[name]) return next();
  res.set('Cache-Control', 'no-store').json([]);
};
