interface News { route?: string | null; target?: string | null; type?: string | null; userId?: string | null; bookingId?: string | null; title?: string | null }

/** The screen a notification belongs to. The backend names the page; some pages are split up in the app. */
export function screenOf({ route: pushed, target, type, userId, bookingId, title }: News) {
  // A push calls it route, the list calls it target.
  const route = pushed?.startsWith('/') ? pushed : target;
  if (!route?.startsWith('/')) return '/notifications';
  // "/services" is also sent to everybody when a new worker joins.
  if (type === 'service' && route === '/services' && (userId || bookingId)) return '/orders?tab=services';
  if (type === 'service' && route === '/manual-service-dashboard') return '/service-bookings';
  if (type === 'order' && route === '/transport-dashboard') return '/deliveries';
  // What staff decided about an open shop is explained on the shop's own page. An approved applicant of any role goes to the dashboard.
  if (type === 'alert' && route === '/dashboard' && title && !title.includes('Application')) return '/merchant-dashboard';
  return route;
}

/** News about the user's own order, ride or booking. Ratings and chat messages wait in the list. */
export const isStatusNews = (news: News) =>
  !!news.userId && ['order', 'transport', 'service'].includes(news.type ?? '') && !/^(⭐|💬)/u.test(news.title ?? '');
