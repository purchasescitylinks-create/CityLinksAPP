import { HomeService, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { invalidateCache } from '../middleware/cache';
import { NotPossible } from './notPossible';
import { refusal } from './shopRules';

/*
 * The home services customers book, each with one price for everybody. Staff change them. Which workers can do one is
 * read from what they offer themselves (the table "Service").
 */

interface Skill {
  id: string;
  name: string;
  /** The tile it is shown under, as in the service groups of the website and the app */
  group: string;
  has: RegExp;
}
/** The special ones first: who repairs or cleans one of these does not clean homes or lay wires because of that. */
const SPECIAL: Skill[] = [
  { id: 'ac', name: 'AC', group: 'appliances', has: /\bac\b|air.?condition/i },
  { id: 'appliance', name: 'Appliance repair', group: 'appliances', has: /applian|washing machine|fridge|refrigerat|geyser|microwave/i },
  { id: 'purifier', name: 'Water purifier', group: 'water-purifier', has: /purifier|\bro\b/i },
];
const GENERAL: Skill[] = [
  { id: 'salon-women', name: 'Salon for women', group: 'salon', has: /salon|\bspa\b|groom|beaut|\bhair|facial|make-?up|mehndi|waxing/i },
  { id: 'salon-men', name: 'Salon for men', group: 'salon', has: /salon|\bspa\b|groom|barber|\bhair|massage|facial/i },
  { id: 'cleaning', name: 'Cleaning', group: 'cleaning', has: /clean|sanit[iy]|housekeep/i },
  { id: 'pest', name: 'Pest control', group: 'cleaning', has: /\bpest|termite|cockroach/i },
  { id: 'electrician', name: 'Electrician', group: 'electrician', has: /electri|wiring|\bfan\b|\blights?\b|switch|inverter/i },
  { id: 'plumber', name: 'Plumber', group: 'plumber-carpenter', has: /plumb|\btaps?\b|\bpipe|leak|toilet/i },
  { id: 'carpenter', name: 'Carpenter', group: 'plumber-carpenter', has: /carpent|\bwood|furniture/i },
  { id: 'painting', name: 'Painting', group: 'painting', has: /paint|whitewash/i },
];
export const SKILLS = [...GENERAL, ...SPECIAL];
export const skillOf = (id: string) => SKILLS.find((skill) => skill.id === id);

/** What the worker can do. The name of their service counts first: who writes "AC repair" under Electrician repairs ACs. */
export function skillsOf(service: { title: string; category: string }): string[] {
  for (const text of [service.title, service.category]) {
    const special = SPECIAL.filter(({ has }) => has.test(text));
    const found = (special.length ? special : GENERAL.filter(({ has }) => has.test(text))).map(({ id }) => id);
    if (!found.length) continue;
    const [men, women] = [/\b(?:men|gents|boys|barber)\b/i.test(service.title), /women|ladies|girls|bridal|mehndi|waxing/i.test(service.title)];
    return men === women ? found : found.filter((id) => id !== (men ? 'salon-women' : 'salon-men'));
  }
  return [];
}

/** ₹1,299 or "From ₹1,299" */
export const priceOf = ({ price, priceFrom }: { price: number; priceFrom: boolean }) => `${priceFrom ? 'From ' : ''}₹${price.toLocaleString('en-IN')}`;

// --- For customers and staff ---

/** How many people who take bookings have each skill */
async function workersBySkill() {
  const services = await prisma.service.findMany({ where: { isAvailable: true, ownerId: { not: null } }, select: { title: true, category: true, ownerId: true } });
  const booked = await prisma.workerProfile.findMany({ where: { userId: { in: services.map((s) => s.ownerId!) }, hours: { not: Prisma.DbNull } }, select: { userId: true } });
  const takes = new Set(booked.map((p) => p.userId));
  const people = new Map<string, Set<string>>();
  for (const service of services) {
    if (!takes.has(service.ownerId!)) continue;
    for (const skill of skillsOf(service)) people.set(skill, (people.get(skill) ?? new Set()).add(service.ownerId!));
  }
  return (skill: string) => people.get(skill)?.size ?? 0;
}

const shown = (service: HomeService, workers: number) => {
  const { createdAt, updatedAt, ...rest } = service;
  const skill = skillOf(service.skill);
  return { ...rest, skillName: skill?.name ?? service.skill, group: skill?.group ?? 'more', priceLabel: priceOf(service), workers };
};

/** Customers learn only whether somebody does it at all. Staff see how many, and the services that are switched off. */
export async function listHomeServices(staff: boolean) {
  const [services, workers] = await Promise.all([
    prisma.homeService.findMany({ where: staff ? {} : { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] }), workersBySkill(),
  ]);
  return services.map((service) => {
    const { workers: number, ...rest } = shown(service, workers(service.skill));
    return { ...rest, canBook: number > 0, ...(staff ? { workers: number } : {}) };
  });
}

const whole = (value: unknown, name: string, min: number, max: number) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new NotPossible(400, `${name} must be a whole number from ${min} to ${max}`);
  return value;
};
const words = (value: unknown, name: string, max: number, needed: boolean) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (needed && !text) throw new NotPossible(400, `${name} is missing`);
  if (text.length > max) throw new NotPossible(400, `${name} is too long`);
  return text;
};
const yes = (value: unknown, name: string) => {
  if (typeof value !== 'boolean') throw new NotPossible(400, `${name} must be true or false`);
  return value;
};

/** Only the fields that were sent. A new service needs all but the last two. */
function read(body: any, isNew: boolean) {
  const has = (key: string) => isNew || body?.[key] !== undefined;
  const data = {
    ...(has('name') ? { name: words(body?.name, 'The name', 100, true) } : {}),
    ...(has('description') ? { description: words(body?.description, 'The description', 300, false) } : {}),
    ...(has('price') ? { price: whole(body?.price, 'The price', 1, 1_000_000) } : {}),
    ...(has('priceFrom') ? { priceFrom: yes(body?.priceFrom ?? false, 'Starting price') } : {}),
    ...(has('hours') ? { hours: whole(body?.hours ?? 1, 'The hours', 1, MAX_HOURS) } : {}),
    ...(body?.isActive !== undefined ? { isActive: yes(body.isActive, 'On') } : {}),
    ...(has('skill') ? { skill: skillOf(String(body?.skill))?.id ?? '' } : {}),
  };
  if (data.skill === '') throw new NotPossible(400, 'Choose who does this work');
  const refused = refusal(data.name);
  if (refused) throw new NotPossible(400, refused);
  return data;
}
/** A worker is taken for so long at most. */
export const MAX_HOURS = 10;

const nameTaken = async (name: string | undefined, id?: string) => {
  if (name && (await prisma.homeService.count({ where: { name: { equals: name, mode: 'insensitive' }, ...(id ? { id: { not: id } } : {}) } }))) throw new NotPossible(409, 'There is already a service with this name');
};

export async function addHomeService(body: any) {
  const data = read(body, true) as Required<ReturnType<typeof read>>;
  await nameTaken(data.name);
  const last = await prisma.homeService.aggregate({ _max: { sortOrder: true } });
  const made = await prisma.homeService.create({ data: { ...data, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
  invalidateCache();
  return shown(made, (await workersBySkill())(made.skill));
}

/** What is booked already keeps its price. */
export async function changeHomeService(id: string, body: any) {
  const data = read(body, false);
  if (!Object.keys(data).length) throw new NotPossible(400, 'Nothing to change');
  await nameTaken(data.name, id);
  const { count } = await prisma.homeService.updateMany({ where: { id }, data });
  if (!count) throw new NotPossible(404, 'Service not found');
  invalidateCache();
  const saved = await prisma.homeService.findUniqueOrThrow({ where: { id } });
  return shown(saved, (await workersBySkill())(saved.skill));
}

// --- The first list ---

const PARTS = 'Parts cost extra.';
/** Prices of Urban Company in Bangalore, read from its public pages on 2 January 2027: [name, rupees, "from" price?, hours, description] */
const FIRST: Record<string, [string, number, boolean, number, string][]> = {
  'salon-women': [
    ['Threading for women', 49, true, 1, 'Eyebrows, upper lip or other parts of the face.'],
    ['Waxing: arms, legs and underarms', 799, true, 1, 'Full arms, full legs and underarms.'],
    ['Full body waxing', 1519, true, 2, 'From the arms to the legs, in one visit.'],
    ['Facial clean-up for women', 699, true, 1, 'Cleansing, scrub and mask for fresh skin.'],
    ['Manicure', 809, true, 1, 'Nails, scrub and massage for the hands.'],
    ['Pedicure', 859, true, 1, 'Nails, scrub and massage for the feet.'],
    ['Manicure and pedicure', 1399, true, 2, 'Hands and feet in one visit.'],
  ],
  'salon-men': [
    ['Haircut for men', 259, false, 1, 'Cut and finish at your home.'],
    ['Haircut for boys', 259, false, 1, 'A calm haircut at home.'],
    ['Beard trim and styling', 199, false, 1, 'Trimmed and shaped the way you like it.'],
    ['Clean shave', 199, false, 1, 'A close, smooth shave.'],
    ['Head, neck and shoulder massage', 349, false, 1, 'Thirty minutes to relax.'],
    ['Face clean-up for men', 699, false, 1, 'Cleansing, scrub and mask.'],
    ['Facial for men', 1449, false, 2, 'A full facial for brighter or softer skin.'],
  ],
  cleaning: [
    ['Bathroom cleaning', 549, true, 1, 'Tiles, floor, toilet and fittings of one bathroom.'],
    ['Cleaning of 2 bathrooms', 958, false, 2, 'Two bathrooms in one visit.'],
    ['Kitchen cleaning', 999, true, 2, 'Slab, tiles, stove and sink, free of grease.'],
    ['Full home cleaning, empty flat', 3199, true, 4, 'All rooms, kitchen and bathrooms before you move in.'],
    ['Full home cleaning, furnished flat', 3499, true, 4, 'All rooms, kitchen and bathrooms, with the furniture.'],
    ['Full home cleaning, furnished house', 4399, true, 5, 'A whole house or duplex.'],
    ['Bedroom cleaning', 799, true, 2, 'One bedroom with fan, windows and floor.'],
    ['Sofa cleaning', 399, true, 1, 'Fabric or leather. The price depends on the seats.'],
    ['Carpet cleaning', 399, true, 1, 'The price depends on the size.'],
    ['Mattress cleaning', 399, false, 1, 'One mattress, both sides.'],
    ['Dining table and chairs cleaning', 499, true, 1, 'The table and its chairs.'],
    ['Window cleaning', 449, true, 1, 'Windows and glass doors.'],
  ],
  pest: [
    ['Cockroach control, kitchen and bathroom', 1199, true, 1, 'For one kitchen and the bathrooms.'],
    ['Cockroach control, flat', 1799, true, 2, 'For all rooms of a flat.'],
    ['Cockroach control, house', 5100, true, 3, 'For a whole house.'],
    ['Termite control, flat', 3999, true, 3, 'Treatment of walls and woodwork of a flat.'],
  ],
  electrician: [
    ['Fan repair', 149, true, 1, `Noise, low speed or a fan that stands still. ${PARTS}`],
    ['Ceiling fan installation', 99, true, 1, 'A new fan, or one in place of an old one.'],
    ['Exhaust fan installation', 99, true, 1, 'For kitchens and bathrooms.'],
    ['Switch or socket repair', 79, true, 1, `One switch or socket, repaired or changed. ${PARTS}`],
    ['Switchboard repair', 149, true, 1, `A whole board, repaired or changed. ${PARTS}`],
    ['Tube light installation', 99, true, 1, 'A tube light or its holder.'],
    ['Ceiling light installation', 149, true, 1, 'Lights on or in the ceiling.'],
    ['Wiring, 5 metres', 249, true, 1, `Cables in a casing on the wall. ${PARTS}`],
    ['MCB or fuse repair', 149, true, 1, `When the power trips or a fuse blows. ${PARTS}`],
    ['Inverter service', 179, true, 1, 'Check, service or installation of an inverter.'],
    ['Doorbell installation', 99, true, 1, 'A new bell, or one in place of an old one.'],
    ['TV installation', 399, true, 1, 'Fixed to the wall and connected.'],
    ['Electrician visit', 49, false, 1, 'Somebody looks at the problem and tells you what it costs.'],
  ],
  plumber: [
    ['Tap repair', 129, true, 1, `A tap that drips or is stuck. ${PARTS}`],
    ['Tap installation', 129, true, 1, 'A new tap, or one in place of an old one.'],
    ['Flush tank repair', 199, true, 1, `Water that keeps running or a flush that does not work. ${PARTS}`],
    ['Toilet repair', 699, true, 1, `Leaks and loose toilets. ${PARTS}`],
    ['Jet spray repair', 199, true, 1, `Repaired or changed. ${PARTS}`],
    ['Wash basin leak repair', 99, true, 1, `Leaks at or under the basin. ${PARTS}`],
    ['Blocked drain', 199, true, 1, 'Water runs off again.'],
    ['Pipe leak repair', 299, true, 1, `Water pipes outside the wall. ${PARTS}`],
    ['Shower installation', 129, true, 1, 'A new shower, or one in place of an old one.'],
    ['Water tank installation', 699, true, 2, 'A tank on the roof, connected to the pipes.'],
    ['Motor installation', 449, false, 1, 'A water motor, connected and tested.'],
    ['Plumber visit', 49, false, 1, 'Somebody looks at the problem and tells you what it costs.'],
  ],
  carpenter: [
    ['Door repair', 99, true, 1, `Doors that stick or do not close. ${PARTS}`],
    ['Door lock repair', 99, true, 1, `Locks and latches. ${PARTS}`],
    ['Door lock installation', 129, true, 1, 'A new lock, or one in place of an old one.'],
    ['Door hinge repair', 199, true, 1, `Repaired or changed. ${PARTS}`],
    ['New door installation', 999, true, 3, 'You have the door, we fit it.'],
    ['Cupboard repair', 89, true, 1, `Doors, drawers and shelves of a cupboard. ${PARTS}`],
    ['Shelf installation', 99, true, 1, 'Fixed to the wall.'],
    ['Curtain rod installation', 199, true, 1, 'Fixed above the window.'],
    ['Bed repair', 199, true, 1, `Beds that creak or wobble. ${PARTS}`],
    ['Single bed assembly', 449, true, 1, 'Put together from the parts.'],
    ['Double bed assembly', 599, true, 2, 'Put together from the parts.'],
    ['Wardrobe assembly, 2 doors', 849, true, 2, 'Put together from the parts.'],
    ['Drilling, one hole', 79, false, 1, 'For pictures, hooks and frames.'],
  ],
  ac: [
    ['AC service', 680, true, 1, 'The AC inside is cleaned with foam and water jet.'],
    ['AC repair', 315, true, 1, `Visit and check-up, for an AC that does not cool, leaks or is loud. ${PARTS}`],
    ['AC gas refill', 2800, false, 2, 'Check for leaks and refill.'],
    ['AC installation', 1360, true, 2, 'Split or window AC.'],
    ['AC removal', 940, true, 1, 'Taken down safely, for example before you move.'],
  ],
  appliance: [
    ['Washing machine check-up', 199, true, 1, 'The visit and the search for the fault. Repairs cost extra.'],
    ['Washing machine deep clean', 1149, true, 2, 'Drum and inner parts cleaned with a water jet.'],
    ['Refrigerator check-up', 199, true, 1, 'The visit and the search for the fault. Repairs cost extra.'],
    ['Geyser check-up', 249, true, 1, 'The visit and the search for the fault. Repairs cost extra.'],
    ['Geyser installation', 499, true, 1, 'Fixed to the wall and connected.'],
    ['TV check-up', 249, true, 1, 'The visit and the search for the fault. Repairs cost extra.'],
    ['Microwave check-up', 199, true, 1, 'The visit and the search for the fault. Repairs cost extra.'],
  ],
  painting: [
    ['Painting of a room or wall', 5999, true, 6, 'The price depends on the size and the paint.'],
    ['Full home painting', 12999, true, 6, 'You book the first day. The price depends on the size and the paint.'],
  ],
  purifier: [
    ['Water purifier service', 299, true, 1, `Check-up, filters or installation. ${PARTS}`],
  ],
};

/** Once. After that the list belongs to staff. */
export async function addFirstHomeServices() {
  const claimed = await prisma.$executeRawUnsafe(`INSERT INTO "SystemSetting" ("key", "value") VALUES ('HOME_SERVICES', 'added') ON CONFLICT DO NOTHING`);
  if (!claimed || (await prisma.homeService.count())) return;
  const data = Object.entries(FIRST).flatMap(([skill, services]) => services.map(([name, price, priceFrom, hours, description]) => ({ skill, name, price, priceFrom, hours, description })));
  await prisma.homeService.createMany({ data: data.map((service, i) => ({ ...service, sortOrder: i + 1 })) });
  console.log(`[Services] Added ${data.length} home services with prices.`);
}
