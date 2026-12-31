import { Request, Response, NextFunction } from 'express';
import { onNews, tellAll } from '../lib/shared';

interface CacheEntry {
  data: any;
  expiresAt: number;
}

const memoryStore = new Map<string, CacheEntry>();
// Anyone can ask for endless different addresses, and each answer would stay in memory.
const MAX_ENTRIES = 500;
const MAX_KEY = 300;

/**
 * In-memory API cache middleware with TTL (time to live) in seconds
 * Drastically reduces database query load for frequent, repeated GET requests.
 */
export function cacheResponse(durationSeconds: number = 60) {
  return (req: Request, res: Response, next: NextFunction) => {
    // Only cache GET requests
    if (req.method !== 'GET') {
      return next();
    }

    // Include user id if authenticated so user-specific queries are not leaked across users
    const userId = (req as any).user?.id;
    const userPrefix = userId ? `user:${userId}:` : '';
    const cacheKey = `${userPrefix}${req.originalUrl || req.url}`;
    const now = Date.now();
    // Answers for one person must not be kept by Cloudflare or another shared cache.
    const cacheControl = `${userId ? 'private' : 'public'}, max-age=${durationSeconds}`;
    const cached = memoryStore.get(cacheKey);

    if (cached && cached.expiresAt > now) {
      // Set HTTP cache header and return cached response directly
      res.setHeader('X-Cache', 'HIT');
      res.setHeader('Cache-Control', cacheControl);
      return res.json(cached.data);
    }

    res.setHeader('X-Cache', 'MISS');
    res.setHeader('Cache-Control', cacheControl);

    // Intercept res.json to capture response before sending
    const originalJson = res.json.bind(res);
    const startedAt = clearings;
    res.json = (body: any) => {
      // Only cache successful status codes, and nothing that was read before a change
      if (res.statusCode >= 200 && res.statusCode < 300 && startedAt === clearings && cacheKey.length <= MAX_KEY) {
        memoryStore.delete(cacheKey); // an old one moves to the end
        if (memoryStore.size >= MAX_ENTRIES) memoryStore.delete(memoryStore.keys().next().value!); // the oldest
        memoryStore.set(cacheKey, {
          data: body,
          expiresAt: now + durationSeconds * 1000,
        });
      }
      return originalJson(body);
    };

    next();
  };
}

/**
 * Invalidate all cached entries matching a prefix or pattern (e.g. on mutation), in every process
 */
export const invalidateCache = (pattern?: string) => tellAll('cache', pattern ?? null);

let clearings = 0;
onNews('cache', clearHere, () => clearHere(null));

function clearHere(pattern: string | null) {
  clearings++;
  if (!pattern) {
    memoryStore.clear();
    return;
  }
  for (const key of memoryStore.keys()) {
    if (key.includes(pattern)) {
      memoryStore.delete(key);
    }
  }
}
