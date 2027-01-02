import type { UserProfile } from '../queries/marketplaceQueries';

/** What the profile form holds. The website has the same fields and the same rules. */
export interface Details { photo: string; fullName: string; phone: string; address: string; aadhaar: string; pan: string }

/** Aadhaar and PAN stay empty: only a new number is typed there. */
export const detailsOf = (profile?: UserProfile | null): Details => ({
  photo: profile?.avatarUrl ?? '',
  fullName: profile?.fullName || [profile?.firstName, profile?.lastName].filter(Boolean).join(' '),
  phone: profile?.phone ?? '',
  address: profile?.address ?? '',
  aadhaar: '',
  pan: '',
});

/** The details in the form they are saved in, or what is wrong with them. Empty identity numbers leave the saved ones as they are. */
export function readDetails(form: Details): { error: string } | { error?: undefined; ready: { fullName: string; phone: string; address: string; aadhaarNumber?: string; panNumber?: string } } {
  const fullName = form.fullName.trim();
  const phone = form.phone.replace(/[\s()-]/g, '').replace(/^(\+?91|0)(?=\d{10}$)/, '');
  const aadhaarNumber = form.aadhaar.replace(/\s/g, '') || undefined;
  const panNumber = form.pan.replace(/\s/g, '').toUpperCase() || undefined;
  if (!fullName) return { error: 'Full name is required' };
  if (!/^[6-9]\d{9}$/.test(phone)) return { error: 'Enter a valid 10-digit mobile number' };
  if (aadhaarNumber && !/^[2-9]\d{11}$/.test(aadhaarNumber)) return { error: 'Aadhaar number is not in a valid format' };
  if (panNumber && !/^[A-Z]{5}\d{4}[A-Z]$/.test(panNumber)) return { error: 'PAN is not in a valid format' };
  return { ready: { fullName, phone, address: form.address.trim(), aadhaarNumber, panNumber } };
}
