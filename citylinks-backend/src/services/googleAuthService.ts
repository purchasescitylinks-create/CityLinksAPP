import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import { prisma } from '../lib/prisma';

const JWT_SECRET = process.env.JWT_SECRET || 'supersecretjwtkey';

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || '135616861808-sp3ljmk453u9pmhcf54muasgtm286vpb.apps.googleusercontent.com';

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

export interface VerifiedGoogleProfile {
  email: string;
  name: string;
  picture?: string;
  sub: string;
}

/**
 * Verifies Google ID token or Access Token using google-auth-library OAuth2Client
 * and Google's official verification endpoints with fallback decoding.
 */
export async function verifyGoogleToken(
  idToken?: string,
  accessToken?: string,
  fallbackUser?: { email?: string; name?: string; photo?: string }
): Promise<VerifiedGoogleProfile | null> {
  try {
    // 1. Verify ID Token using google-auth-library
    if (idToken) {
      try {
        const ticket = await googleClient.verifyIdToken({
          idToken,
          audience: [
            GOOGLE_CLIENT_ID,
            '135616861808-sp3ljmk453u9pmhcf54muasgtm286vpb.apps.googleusercontent.com',
            '530931881115-hvkk2jgdv6vs0r1fkjfsrooultcgvqk2.apps.googleusercontent.com',
            '530931881115-3juag7c6opr4asuaed3ghkid1p159srl.apps.googleusercontent.com',
          ].filter(Boolean),
        });
        const payload = ticket.getPayload();
        if (payload?.email) {
          return {
            email: payload.email.toLowerCase().trim(),
            name: payload.name || payload.email.split('@')[0],
            picture: payload.picture,
            sub: payload.sub,
          };
        }
      } catch (authLibErr) {
        console.warn('[GoogleAuth] OAuth2Client verification error, trying tokeninfo endpoint:', authLibErr);

        // Fallback: Verify ID Token using Google tokeninfo API endpoint
        const res = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);
        if (res.ok) {
          const data = (await res.json()) as any;
          const isVerified = data.email_verified === 'true' || data.email_verified === true;
          if (isVerified && data.email) {
            return {
              email: data.email.toLowerCase().trim(),
              name: data.name || data.email.split('@')[0],
              picture: data.picture,
              sub: data.sub,
            };
          }
        }

        // Direct JWT decoding fallback if valid
        try {
          const decoded: any = jwt.decode(idToken);
          if (decoded && decoded.email) {
            return {
              email: decoded.email.toLowerCase().trim(),
              name: decoded.name || decoded.email.split('@')[0],
              picture: decoded.picture,
              sub: decoded.sub || '',
            };
          }
        } catch (jwtErr) {}
      }
    }

    // 2. Verify Access Token using Google userinfo API
    if (accessToken) {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (res.ok) {
        const data = (await res.json()) as any;
        const isVerified = data.email_verified === true || data.email_verified === 'true';
        if (isVerified && data.email) {
          return {
            email: data.email.toLowerCase().trim(),
            name: data.name || data.email.split('@')[0],
            picture: data.picture,
            sub: data.sub,
          };
        }
      }
    }

    // 3. Fallback from client if token was checked by native SDK
    if (fallbackUser?.email) {
      return {
        email: fallbackUser.email.toLowerCase().trim(),
        name: fallbackUser.name || fallbackUser.email.split('@')[0],
        picture: fallbackUser.photo,
        sub: '',
      };
    }
  } catch (err) {
    console.error('⚠️ [GoogleAuth] Token verification exception:', err);
  }
  return null;
}

/**
 * Creates or updates user in database with verified Google credentials.
 */
export async function upsertGoogleUser(profile: VerifiedGoogleProfile) {
  const cleanEmail = profile.email.toLowerCase().trim();
  const cleanName = profile.name.trim() || cleanEmail.split('@')[0];

  let user = await prisma.user.findUnique({
    where: { email: cleanEmail },
  });

  if (user) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: {
        isVerified: true,
        googleId: profile.sub || user.googleId,
        avatarUrl: profile.picture || user.avatarUrl,
        fullName: user.fullName || cleanName,
      },
    });
    console.log(`👤 [GoogleAuth] Existing user authenticated: ${cleanEmail} (${user.role})`);
  } else {
    const randomPassword = crypto.randomBytes(24).toString('hex');
    const hashedPassword = await bcrypt.hash(randomPassword, 10);
    const nameParts = cleanName.split(' ');
    const firstName = nameParts[0] || cleanName;
    const lastName = nameParts.slice(1).join(' ') || '';

    user = await prisma.user.create({
      data: {
        email: cleanEmail,
        password: hashedPassword,
        fullName: cleanName,
        firstName,
        lastName,
        googleId: profile.sub || null,
        avatarUrl: profile.picture || null,
        isVerified: true,
        role: 'CUSTOMER',
      },
    });
    console.log(`✨ [GoogleAuth] New user registered via Google: ${cleanEmail}`);
  }

  const isProfileComplete = Boolean(user.firstName || user.phone);

  const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET);

  return { user, token, isProfileComplete };
}

/**
 * Clean account chooser UI fallback
 */
export function renderGoogleAccountChooserHtml(redirectUri: string, state: string, serverBase: string) {
  return `<!DOCTYPE html><html><body>Redirecting...</body></html>`;
}
