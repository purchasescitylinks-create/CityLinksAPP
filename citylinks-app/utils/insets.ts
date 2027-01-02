import { initialWindowMetrics } from 'react-native-safe-area-context';

/** Height of the Android buttons, which lie over the app. Sheets at the bottom edge keep this much free. */
export const BOTTOM = initialWindowMetrics?.insets.bottom ?? 0;
