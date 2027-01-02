import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';

dotenv.config({ quiet: true });

const secret = process.env.JWT_SECRET || '';

// Anyone who knows the secret can sign in as anybody, and this old default is in the repository.
if (secret.length < 16 || secret === 'supersecretjwtkey') {
  throw new Error('JWT_SECRET is missing, too short or the old default. Set a random value of at least 16 characters in .env (for example from: openssl rand -hex 32).');
}

/** Shorter on the website: a browser keeps the token where any script on the page can read it. */
export function signToken(userId: string, forWebsite: boolean): string {
  return jwt.sign({ id: userId }, secret, { expiresIn: forWebsite ? '30d' : '180d' });
}

/** The signed-in user's id and the time of sign-in, or null for a forged or expired token. */
export function readToken(token: string): { id: string; issuedAt: Date } | null {
  try {
    const data = jwt.verify(token, secret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    return typeof data.id === 'string' ? { id: data.id, issuedAt: new Date((data.iat || 0) * 1000) } : null;
  } catch {
    return null;
  }
}
