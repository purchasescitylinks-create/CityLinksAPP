import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const app = express();
import { prisma } from './lib/prisma';
import { serveMetrics, watchRequests } from './lib/monitor';
import { PROXIES } from './lib/visitor';
import { answerErrors, hideServerErrors, limitFlood, securityHeaders } from './middleware/protect';
const PORT = process.env.PORT || 5000;

import authRoutes from './routes/auth';
import marketplaceRoutes from './routes/marketplace';
import shopRoutes from './routes/shops';
import serviceRoutes from './routes/services';
import serviceBookingRoutes from './routes/serviceBookings';
import transportRoutes from './routes/transport';
import dealRoutes from './routes/deals';
import cartRoutes from './routes/cart';
import addressRoutes from './routes/addresses';
import notificationRoutes from './routes/notifications';
import joinRequestsRoutes from './routes/joinRequests';
import adminRoutes from './routes/admin';
import orderRoutes from './routes/orders';
import uploadRoutes from './routes/upload';
import limitRoutes from './routes/limits';
import { seedAll, seedLists } from '../prisma/seed';
import { SAMPLE_DATA } from './lib/sampleData';
import { deduplicateDatabase } from './services/deduplicationService';
import { prepareDatabase } from './services/ownership';
import { assignDriversSoon, cancelUnaccepted, endWaiting } from './services/deliveries';
import { endForgottenBookings } from './services/bookings';
import { businessNumbers, jobWorked } from './services/numbers';
import { endUnansweredRides } from './services/rides';
import { remindLicences } from './services/shopReview';
import { serveLive } from './services/live';
import { appFeatures } from './services/features';
import { listenForNews } from './lib/shared';
import { invalidateCache } from './middleware/cache';
import { forgetOldAttempts } from './middleware/limit';

app.set('trust proxy', PROXIES);
app.disable('x-powered-by');
app.use(watchRequests, securityHeaders, hideServerErrors, limitFlood);
app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

app.use('/api/auth', authRoutes);
app.use('/api/marketplace', marketplaceRoutes);
app.use('/api/shops', shopRoutes);
app.use('/api/services', serviceRoutes);
app.use('/api/service-bookings', serviceBookingRoutes);
app.use('/api/transport', transportRoutes);
app.use('/api/deals', dealRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/addresses', addressRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/join-requests', joinRequestsRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/limits', limitRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'CityLinks API is running' });
});

// Which parts of the phone app are switched on
app.get('/api/features', async (_req, res) => { res.json(await appFeatures()); });

// Public App Release Endpoint - Checks for latest published version
app.get('/api/app-release/latest', async (req, res) => {
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "SystemSetting" (
        "key" TEXT PRIMARY KEY,
        "value" TEXT NOT NULL,
        "updatedAt" TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `).catch(() => {});

    const row: any = await prisma.$queryRawUnsafe(
      `SELECT "value", "updatedAt" FROM "SystemSetting" WHERE "key" = 'LATEST_APP_RELEASE' LIMIT 1;`
    );
    if (row && row.length > 0) {
      try {
        const release = JSON.parse(row[0].value);
        return res.json({ success: true, release });
      } catch (pErr) {}
    }
    return res.json({ success: true, release: null });
  } catch (err: any) {
    return res.json({ success: true, release: null });
  }
});

app.use(answerErrors);

/** With several processes, only the first one runs these. */
function startJobs() {
  remindLicences().catch((err) => console.error('[Jobs] remindLicences failed:', err)); // then every hour, below
  // Background job: Delete unverified users older than 1 hour and notifications older than 24 hours
  // Runs every hour
  setInterval(async () => {
    try {
      await forgetOldAttempts();
      await remindLicences();
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const result = await prisma.user.deleteMany({
        where: {
          isVerified: false,
          createdAt: {
            lt: oneHourAgo,
          },
        },
      });
      if (result.count > 0) {
        console.log(`[Cleanup] Deleted ${result.count} unverified users older than 1 hour.`);
      }

      const now = new Date();
      const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const notifResult = await prisma.notification.deleteMany({
        where: {
          OR: [
            { expiresAt: { lte: now } },
            { expiresAt: null, createdAt: { lt: twentyFourHoursAgo } },
          ],
        },
      });
      if (notifResult.count > 0) {
        console.log(`[Cleanup] Purged ${notifResult.count} expired notifications.`);
      }
    } catch (error) {
      console.error("[Cleanup Error]:", error);
    }
  }, 60 * 60 * 1000);

  // Background job: Purge ride messages older than 2 hours every 5 minutes (guarantees DB deletion)
  setInterval(async () => {
    try {
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const now = new Date();
      const msgResult = await prisma.rideMessage.deleteMany({
        where: {
          OR: [
            { expiresAt: { lte: now } },
            { createdAt: { lt: twoHoursAgo } },
          ],
        },
      });
      if (msgResult.count > 0) {
        console.log(`[Cleanup] Permanently deleted ${msgResult.count} expired ride messages (> 2hrs) from database.`);
      }
    } catch (err) {
      console.error("[RideMessage Cleanup Error]:", err);
    }
  }, 5 * 60 * 1000);

  // Background job: orders that found no free delivery partner try again
  setInterval(assignDriversSoon, 30 * 1000);

  // Background jobs: orders, rides and bookings that would wait for ever
  for (const [name, job] of Object.entries({ cancelUnaccepted, endWaiting, endUnansweredRides, endForgottenBookings: () => endForgottenBookings() })) {
    setInterval(() => job().then(() => jobWorked(name)).catch((err) => console.error(`[Jobs] ${name} failed:`, err)), 30 * 1000);
  }
}

async function serve() {
  await listenForNews();
  const server = app.listen(PORT, (err) => {
    if (err) {
      console.error(`[Startup] Could not listen on port ${PORT}:`, err);
      process.exit(1);
    }
    console.log(`Server running on port ${PORT} (process ${process.pid})`);
  });
  serveLive(server, app);
}

/** The first process answers no requests itself. It hands new connections to the others in turn and replaces one that stops. */
function startWorkers(count: number) {
  let answering = false;
  cluster.schedulingPolicy = cluster.SCHED_RR; // not the default on Windows
  cluster.setupPrimary({ exec: __filename });
  const fork = () => cluster.fork({ CITYLINKS_WORKER: '1' });
  cluster.on('listening', () => { answering = true; });
  cluster.on('exit', (worker, code, signal) => {
    console.error(`[Cluster] Process ${worker.process.pid} stopped (${signal || code})`);
    if (!answering) process.exit(1); // it cannot even start, so PM2 has to know
    setTimeout(fork, 1000);
  });
  for (let i = 0; i < count; i++) fork();
}

// Each process uses one CPU core and up to 11 database connections. The database needs cores too, so not more than 4 unless WORKERS says so.
const WORKERS = Number(process.env.WORKERS) || Math.min(4, availableParallelism());

if (process.env.CITYLINKS_WORKER) {
  serve();
} else {
  // The owner checks need their columns before the first request.
  prepareDatabase()
    .then(async () => {
      startJobs();
      serveMetrics(businessNumbers);
      // PM2's own cluster mode already starts several.
      if (WORKERS > 1 && cluster.isPrimary) {
        startWorkers(WORKERS);
        await listenForNews();
      } else {
        await serve();
      }
      return (SAMPLE_DATA ? seedAll() : seedLists())
        .then(() => deduplicateDatabase())
        .then(() => invalidateCache())
        .catch((err) => console.error('[Server Seed/Deduplication Error]:', err));
    })
    .catch((err) => {
      console.error('[Startup] Could not prepare the database:', err);
      process.exit(1);
    });
}
