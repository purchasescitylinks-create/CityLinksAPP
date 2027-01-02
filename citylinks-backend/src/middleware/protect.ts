import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { MulterError } from 'multer';
import { fromWebsite, visitorOf } from '../lib/visitor';
import { TOO_MANY } from './limit';

const WENT_WRONG = 'Something went wrong. Please try again.';
const PER_MINUTE = 3000; // for each process; many phones share one address at their mobile provider

let requests = new Map<string, number>();
let minute = 0;

/** Stops one address from keeping the server busy. Kept in memory, so that a flood does not reach the database. */
export function flooding(req: Request): boolean {
  const visitor = visitorOf(req);
  if (!visitor || fromWebsite(req)) return false; // the website's middleware has its own
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) [requests, minute] = [new Map(), now];
  const count = (requests.get(visitor) || 0) + 1;
  requests.set(visitor, count);
  return count > PER_MINUTE;
}
export const limitFlood: RequestHandler = (req, res, next) => {
  if (flooding(req)) return void res.status(429).json({ error: TOO_MANY });
  next();
};

export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Strict-Transport-Security': 'max-age=15552000',
  });
  next();
};

/** Server errors can hold file paths, code and database details. The log gets them, the caller does not. */
export const hideServerErrors: RequestHandler = (req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode < 500) return json(body);
    console.error(`[${res.statusCode}] ${req.method} ${req.originalUrl.split('?')[0]}:`, body?.error ?? body);
    return json({ error: WENT_WRONG });
  };
  next();
};

/** What no route caught, such as a body that is not JSON. */
export const answerErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err instanceof MulterError ? (err.code === 'LIMIT_FILE_SIZE' ? 413 : 400) : err.status || 500;
  const text = status === 413 ? 'This is too large.' : err.forVisitor || 'This request could not be read.';
  res.status(status).json({ error: status >= 500 ? err.stack || String(err) : text });
};
