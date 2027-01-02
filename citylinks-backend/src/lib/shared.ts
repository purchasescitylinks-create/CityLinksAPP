import { Client } from 'pg';

/*
 * News between the processes of this server, over PostgreSQL LISTEN/NOTIFY. It reaches every process on the same
 * database, whether cluster (see server.ts), PM2 or another machine started it.
 */
const CHANNEL = 'citylinks';
type Topic = { hear: (value: any) => void; catchUp: () => unknown };
const topics = new Map<string, Topic>();
let client: Client | null = null;
let telling: Promise<unknown> = Promise.resolve(); // one after the other: a connection runs one query at a time

/** `catchUp` runs after every (re)connect, because news sent before that is lost. */
export const onNews = (topic: string, hear: Topic['hear'], catchUp: Topic['catchUp']) => { topics.set(topic, { hear, catchUp }); };

/** Tells all processes. This one hears it at once, and again with the others, so all end with the same last value. */
export function tellAll(topic: string, value: unknown) {
  topics.get(topic)?.hear(value);
  const note = JSON.stringify({ topic, value });
  telling = telling.then(() => client?.query('SELECT pg_notify($1, $2)', [CHANNEL, note]))
    .catch((err) => console.error('[Shared] Could not tell the other processes:', err.message));
}

/** Resolves once connected. A lost connection is made again until it works. */
export async function listenForNews(): Promise<void> {
  const next = new Client({ connectionString: process.env.DATABASE_URL, keepAlive: true });
  let lost = false;
  const retry = (err?: Error) => {
    if (lost) return;
    lost = true;
    if (client === next) client = null;
    console.error('[Shared] Connection lost, trying again:', err?.message ?? 'closed');
    next.end().catch(() => {});
    setTimeout(listenForNews, 1000);
  };
  next.on('error', retry);
  next.on('end', () => retry());
  next.on('notification', ({ payload }) => {
    const { topic, value } = JSON.parse(payload || '{}');
    topics.get(topic)?.hear(value);
  });
  try {
    await next.connect();
    await next.query(`LISTEN ${CHANNEL}`);
    client = next;
    await Promise.all([...topics.values()].map((t) => t.catchUp()));
  } catch (err) {
    retry(err as Error);
  }
}
