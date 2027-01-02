import { handOver } from './shopReview';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { prisma } from '../lib/prisma';
import { signToken } from '../lib/token';

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || '135616861808-sp3ljmk453u9pmhcf54muasgtm286vpb.apps.googleusercontent.com';

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

export interface VerifiedGoogleProfile {
  email: string;
  name: string;
  picture?: string;
  sub: string;
}

const ALLOWED_CLIENT_IDS = [
  GOOGLE_CLIENT_ID,
  '135616861808-sp3ljmk453u9pmhcf54muasgtm286vpb.apps.googleusercontent.com',
  '530931881115-hvkk2jgdv6vs0r1fkjfsrooultcgvqk2.apps.googleusercontent.com',
  '530931881115-3juag7c6opr4asuaed3ghkid1p159srl.apps.googleusercontent.com',
];

const isTrue = (value: unknown) => value === true || value === 'true';

/**
 * Asks Google who a token belongs to. Only tokens issued to our own apps count:
 * any other app could pass on the token of a person who signed in there.
 */
export async function verifyGoogleToken(idToken?: string, accessToken?: string): Promise<VerifiedGoogleProfile | null> {
  try {
    let data: any;
    if (idToken) {
      const ticket = await googleClient.verifyIdToken({ idToken, audience: ALLOWED_CLIENT_IDS });
      data = ticket.getPayload();
    } else if (accessToken) {
      const info = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`);
      if (!info.ok || !ALLOWED_CLIENT_IDS.includes(((await info.json()) as any).aud)) return null;
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
      if (res.ok) data = await res.json();
    }
    if (!data?.email || !data.sub || !isTrue(data.email_verified)) return null;
    return {
      email: data.email.toLowerCase().trim(),
      name: data.name || data.email.split('@')[0],
      picture: data.picture,
      sub: data.sub,
    };
  } catch (err) {
    console.warn('[GoogleAuth] Token refused:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Creates or updates user in database with verified Google credentials.
 */
export async function upsertGoogleUser(profile: VerifiedGoogleProfile, forWebsite: boolean) {
  const cleanEmail = profile.email.toLowerCase().trim();
  const cleanName = profile.name.trim() || cleanEmail.split('@')[0];

  let user = await prisma.user.findUnique({
    where: { email: cleanEmail },
  });

  const randomPassword = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);

  if (user) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        // Whoever typed a password for an unconfirmed address need not be its owner.
        ...(user.isVerified ? {} : { password: randomPassword }),
        isVerified: true,
        googleId: profile.sub || user.googleId,
        avatarUrl: profile.picture || user.avatarUrl,
        fullName: user.fullName || cleanName,
      },
    });
    console.log(`👤 [GoogleAuth] Existing user authenticated (${user.role})`);
  } else {
    const nameParts = cleanName.split(' ');
    const firstName = nameParts[0] || cleanName;
    const lastName = nameParts.slice(1).join(' ') || '';

    user = await prisma.user.create({
      data: {
        email: cleanEmail,
        password: randomPassword,
        fullName: cleanName,
        firstName,
        lastName,
        googleId: profile.sub || null,
        avatarUrl: profile.picture || null,
        isVerified: true,
        role: 'CUSTOMER',
      },
    });
    console.log('✨ [GoogleAuth] New user registered via Google');
  }

  const isProfileComplete = Boolean(user.firstName || user.phone);

  const token = signToken(user.id, forWebsite);

  return { user: await handOver(user), token, isProfileComplete };
}
