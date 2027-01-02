import 'dotenv/config';
import { prisma } from '../src/lib/prisma';
import { listenForNews } from '../src/lib/shared';
import { invalidateCache } from '../src/middleware/cache';

// Dummy workers, so that every home service without a real worker can be booked while testing. On a local database,
// or on the live one with DUMMY_ON_LIVE=yes and the bcrypt hash of their password in DUMMY_PASSWORD_HASH.
//   npm run dummy:add       one worker for each listing that has none
//   npm run dummy:remove    takes them away again with their bookings; the listings stay, without a worker and with the stars they had before

const DOMAIN = '@dummy.test';
/** They sign in with the password of this account. */
const TEMPLATE = 'labor@demo.test';
/** The application also keeps the stars of the listing, because the rating of a test booking replaces them. */
const NOTE = 'Dummy worker for tests ';
const HOURS = Array.from({ length: 7 }, () => ({ open: '08:00', close: '20:00' }));
const HAVERI = { latitude: 14.7955, longitude: 75.4005 };

async function add() {
  const password = process.env.DUMMY_PASSWORD_HASH || (await prisma.user.findUnique({ where: { email: TEMPLATE } }))?.password;
  if (!password?.startsWith('$2')) throw new Error(`The account ${TEMPLATE} or DUMMY_PASSWORD_HASH is missing`);
  const services = await prisma.service.findMany({ where: { ownerId: null }, orderBy: { title: 'asc' } });
  const first = await prisma.user.count({ where: { email: { endsWith: DOMAIN } } });
  for (const [i, service] of services.entries()) {
    const number = first + i + 1;
    const email = `worker${number}${DOMAIN}`;
    const phone = service.phone || `90000002${String(number).padStart(2, '0')}`;
    await prisma.$transaction(async (db) => {
      const worker = await db.user.create({
        data: {
          email, password, fullName: service.providerName, phone, role: 'MANUAL_SERVICE_PROVIDER', isVerified: true,
          // All around the town, 0.5 to 5 km away
          workerProfile: { create: { hours: HOURS, latitude: HAVERI.latitude + 0.005 * (1 + (i % 9)) * Math.sin(i * 2.4), longitude: HAVERI.longitude + 0.005 * (1 + (i % 9)) * Math.cos(i * 2.4) } },
          joinRequests: {
            create: {
              shopName: service.providerName, description: NOTE + JSON.stringify({ rating: service.rating, reviewCount: service.reviewCount }), role: 'MANUAL_SERVICE_PROVIDER', serviceType: service.category,
              location: service.location, phone, email, status: 'APPROVED', approvedAt: new Date(),
            },
          },
        },
      });
      await db.service.update({ where: { id: service.id }, data: { ownerId: worker.id } });
    });
    console.log(`${email}  ${service.providerName}: ${service.title}`);
  }
  console.log(`${services.length} dummy workers added`);
}

async function remove() {
  const workers = await prisma.user.findMany({ where: { email: { endsWith: DOMAIN } }, select: { id: true, joinRequests: true } });
  const ids = workers.map((w) => w.id);
  const listings = await prisma.service.findMany({ where: { ownerId: { in: ids } }, select: { id: true, ownerId: true } });
  const [bookings, services] = await prisma.$transaction([
    prisma.serviceBooking.deleteMany({ where: { workerId: { in: ids } } }),
    prisma.service.updateMany({ where: { ownerId: { in: ids } }, data: { ownerId: null } }),
    prisma.user.deleteMany({ where: { id: { in: ids } } }),
    ...workers.flatMap((w) => w.joinRequests.filter((j) => j.description.startsWith(`${NOTE}{`))
      .map((j) => prisma.service.updateMany({ where: { id: { in: listings.filter((s) => s.ownerId === w.id).map((s) => s.id) } }, data: JSON.parse(j.description.slice(NOTE.length)) }))),
  ]);
  console.log(`${ids.length} dummy workers and ${bookings.count} bookings removed, ${services.count} listings have no worker again`);
}

async function main() {
  const host = new URL(process.env.DATABASE_URL || 'postgresql://none').hostname;
  if (!['localhost', '127.0.0.1'].includes(host) && process.env.DUMMY_ON_LIVE !== 'yes') throw new Error('Only for a database on this computer');
  const run = { add, remove }[process.argv[2] as 'add' | 'remove'];
  if (!run) throw new Error('Use: add or remove');
  await run();
  // The running servers must forget the lists they keep
  await listenForNews();
  invalidateCache();
  await new Promise((done) => setTimeout(done, 1000));
}

main().then(() => process.exit(0), (err) => {
  console.error(err.message);
  process.exit(1);
});
