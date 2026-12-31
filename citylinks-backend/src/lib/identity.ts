import crypto from 'crypto';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

/*
 * Aadhaar numbers are encrypted in the database, so that a copy of it, such as a backup, does not show them.
 * lib/prisma.ts does it for every read and write; raw SQL sees only the encrypted text.
 */

const secret = process.env.IDENTITY_KEY || '';
if (secret.length < 32) {
  throw new Error('IDENTITY_KEY is missing or shorter than 32 characters. Set it in .env (for example from: openssl rand -hex 32), and keep a copy: without it the saved Aadhaar numbers cannot be read any more.');
}
const key = crypto.createHash('sha256').update(secret).digest();

export const SEALED = 'enc:v1:';

export function seal(text: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return SEALED + Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

export function unseal(value: string): string {
  if (!value.startsWith(SEALED)) return value; // from before the encryption; the next start encrypts it
  const raw = Buffer.from(value.slice(SEALED.length), 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
