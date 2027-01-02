import { AsyncLocalStorage } from 'node:async_hooks';
import cluster from 'node:cluster';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { format } from 'node:util';
import type { Request, RequestHandler } from 'express';
import { AggregatorRegistry, collectDefaultMetrics, Histogram, register } from 'prom-client';

/*
 * What Grafana shows about this server. The same file is in citylinks-backend and in the website's middleware.
 * LOG_FORMAT=json writes one JSON object per line, and a line for every request. METRICS_PORT opens the numbers for
 * Prometheus on a port of their own, which must not be reachable from outside. Without them the console stays as it is.
 */
const JSON_LOGS = process.env.LOG_FORMAT === 'json';
const METRICS_PORT = Number(process.env.METRICS_PORT) || 0;

/** The number of the request being answered. Nginx gives it, and it is in the lines of all servers it passes through. */
export const requestId = new AsyncLocalStorage<string>();

/** Logs are kept and read by others, so they hold no email address, phone number, code, password or token. */
export const withoutPrivate = (text: string) => text
  .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
  .replace(/(?<![\w-])(\+?91[\s-]?)?[6-9]\d{4}\s?\d{5}(?![\w-])/g, '<phone>')
  .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<token>')
  .replace(/\b(Bearer\s+)\S+/gi, '$1<token>')
  .replace(/(\w*(?:password|otp|token|secret|api_?key)\w*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, '$1<hidden>');

const LONGEST = 8000;
function write(level: string, message: string, more: object = {}) {
  const text = withoutPrivate(message).slice(0, LONGEST);
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, message: text, request: requestId.getStore(), ...more })}\n`);
}
if (JSON_LOGS) {
  for (const [method, level] of Object.entries({ log: 'info', info: 'info', warn: 'warn', error: 'error' })) {
    console[method as 'log'] = (...args: unknown[]) => write(level, format(...args));
  }
}

const seconds = new Histogram({
  name: 'http_request_seconds',
  help: 'How long answers took',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
});

/** The path as the code has it, with `:id` in place of ids. Addresses that do not exist share one name, or anybody could fill the memory. */
function routeOf(req: Request): string {
  const route = req.route?.path;
  if (typeof route !== 'string') return 'other';
  const parts = route.split('/').filter(Boolean);
  const all = req.originalUrl.split('?')[0].split('/').filter(Boolean);
  return `/${[...all.slice(0, all.length - parts.length), ...parts].join('/')}`;
}

/** Comes first, so that it also sees refused requests. Health checks are left out. */
export const watchRequests: RequestHandler = (req, res, next) => {
  const given = req.get('x-request-id') ?? '';
  const id = /^[\w-]{8,64}$/.test(given) ? given : randomUUID();
  res.set('X-Request-Id', id);
  const path = req.originalUrl.split('?')[0];
  if (path !== '/api/health') {
    const start = performance.now();
    res.once('close', () => {
      const status = res.writableFinished ? res.statusCode : 499; // 499: the visitor left before the answer
      const ms = Math.round(performance.now() - start);
      seconds.observe({ method: req.method, route: routeOf(req), status }, ms / 1000);
      if (JSON_LOGS) requestId.run(id, write, status >= 500 ? 'error' : 'info', `${req.method} ${path} ${status}`, { method: req.method, status, ms });
    });
  }
  requestId.run(id, () => next());
};

const processes = new AggregatorRegistry(); // in the first process it asks, in the others it answers
if (METRICS_PORT) collectDefaultMetrics();

/** For the first process: the numbers of all processes together, and `more` that exists only once. */
export function serveMetrics(more: () => Promise<string> = async () => '') {
  if (!METRICS_PORT) return;
  http.createServer(async (_req, res) => {
    try {
      const own = Object.keys(cluster.workers ?? {}).length ? processes.clusterMetrics() : register.metrics();
      const text = (await Promise.all([own, more()])).join('\n');
      res.writeHead(200, { 'Content-Type': register.contentType }).end(text);
    } catch (err) {
      console.error('[Metrics] Not available:', err);
      res.writeHead(500).end();
    }
  }).listen(METRICS_PORT);
}
