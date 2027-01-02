import crypto from 'node:crypto';
import { isIPv6 } from 'node:net';
import type { Request } from 'express';

/**
 * Proxies whose word about the visitor's address counts: one on this machine or its private network, and Cloudflare in front of it.
 * From https://www.cloudflare.com/ips. Without them everybody behind one Cloudflare server would share one limit.
 */
export const PROXIES = [
  'loopback', 'uniquelocal', // also a proxy in another container
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

const digest = (text: string) => crypto.createHash('sha256').update(text).digest();

/** The website's middleware calls for all its visitors. It proves itself with MIDDLEWARE_KEY, the same value on both servers. */
export function fromWebsite(req: Request): boolean {
  const key = process.env.MIDDLEWARE_KEY;
  return !!key && crypto.timingSafeEqual(digest(req.get('x-middleware-key') || ''), digest(key));
}

/** The visitor's address, or null for a program on this machine. */
export function visitorOf(req: Request): string | null {
  const address = ((fromWebsite(req) && req.get('x-visitor-address')) || req.ip || '').replace(/^::ffff:/i, '');
  if (!address || address === '::1' || address.startsWith('127.')) return null;
  if (!isIPv6(address)) return address.slice(0, 45);
  // One IPv6 connection owns at least a /64, so an attacker could use a new address for every request.
  const [start, end = ''] = address.split('::');
  const left = start.split(':').filter(Boolean);
  const right = end.split(':').filter(Boolean);
  const all = address.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return all.slice(0, 4).map((part) => parseInt(part, 16).toString(16)).join(':');
}
