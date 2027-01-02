import { prisma } from '../lib/prisma';
import { line, place } from './bookings';
import { NotPossible } from './notPossible';

// The places a customer orders to. One of them is the default, as long as there is any.

export const MOST_ADDRESSES = 10;
const SHOWN = { id: true, name: true, address: true, latitude: true, longitude: true, isDefault: true } as const;
const OLDEST_FIRST = [{ createdAt: 'asc' }, { id: 'asc' }] as const;

export const listAddresses = (userId: string) => prisma.savedAddress.findMany({ where: { userId }, select: SHOWN, orderBy: [...OLDEST_FIRST] });

function read(body: any) {
  const [name, address, at] = [line(body?.name, 40), line(body?.address, 300), place(body?.latitude, body?.longitude)];
  if (!name) throw new NotPossible(400, 'Give the address a name, like Home or Work');
  if (!address) throw new NotPossible(400, 'Enter the address');
  if (!at) throw new NotPossible(400, 'Set the address on the map, so that it can be found');
  return { name, address, ...at };
}

/** One change after the other for each person, so that two at once neither pass the limit nor make two defaults. */
const change = <T>(userId: string, run: (db: Pick<typeof prisma, 'savedAddress'>) => Promise<T>) => prisma.$transaction(async (tx) => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`address:${userId}`}))`;
  return run(tx as unknown as typeof prisma);
});

export const addAddress = (userId: string, body: any) => {
  const data = read(body);
  return change(userId, async (db) => {
    const all = await db.savedAddress.findMany({ where: { userId }, select: SHOWN });
    const same = all.find((a) => a.name === data.name && a.address === data.address && a.latitude === data.latitude && a.longitude === data.longitude);
    if (same) return same; // pressed twice
    if (all.length >= MOST_ADDRESSES) throw new NotPossible(409, `You have ${MOST_ADDRESSES} saved addresses. Remove one to add another.`);
    const isDefault = !all.length || body.isDefault === true;
    if (isDefault) await db.savedAddress.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
    return db.savedAddress.create({ data: { userId, ...data, isDefault }, select: SHOWN });
  });
};

const own = async (db: Pick<typeof prisma, 'savedAddress'>, userId: string, id: string) => {
  const found = await db.savedAddress.findFirst({ where: { id, userId }, select: SHOWN });
  if (!found) throw new NotPossible(404, 'This address is not saved any more');
  return found;
};

/** What is missing in the body stays. The default moves by choosing another one, so `isDefault: false` does nothing. */
export const changeAddress = (userId: string, id: string, body: any) => change(userId, async (db) => {
  const old = await own(db, userId, id);
  const data = read({ ...old, ...body });
  const isDefault = old.isDefault || body?.isDefault === true;
  if (isDefault && !old.isDefault) await db.savedAddress.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
  return db.savedAddress.update({ where: { id }, data: { ...data, isDefault }, select: SHOWN });
});

export const removeAddress = (userId: string, id: string) => change(userId, async (db) => {
  const old = await own(db, userId, id);
  await db.savedAddress.delete({ where: { id } });
  const next = old.isDefault && (await db.savedAddress.findFirst({ where: { userId }, orderBy: [...OLDEST_FIRST] }));
  if (next) await db.savedAddress.update({ where: { id: next.id }, data: { isDefault: true } });
});
