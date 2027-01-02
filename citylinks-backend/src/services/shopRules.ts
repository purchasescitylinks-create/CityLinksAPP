import { Prisma } from '@prisma/client';

/*
 * What may be sold here. Names and categories with a forbidden word are refused. Words that are often harmless, and
 * forbidden words in a description ("free of alcohol"), only send the entry to staff, who decide.
 */

const list = (words: string) => words.trim().split(/\s*\n\s*/);

/** Regular expressions for whole words, in small letters */
const FORBIDDEN = list(`
  ganja|marijuana|cannabis|charas|hashish|heroin|cocaine|opium|mdma|lsd|bhang|narcotics?
  whisk(?:e)?y|vodka|liquors?|arrack|wine (?:shop|store)|bar (?:and|&) restaurant
  cigars?|cigarettes?(?! (?:lighter|socket|plug))|be?edis?|bidis?|gutk?ha|gutka|khaini|hookah|vapes?|e-?cigarettes?|tobacco|nicotine
  fire ?arms?|revolvers?|ammunition|explosives?|gelatin sticks?|detonators?
  fire ?works?|fire ?crackers?|(?:diwali|deepavali) crackers|patakh?as?|pataki
  ivory tusks?|elephant tusks?|tiger (?:skin|claw)s?|red sanders|pangolin|star tortoises?
  porn\\w*|sex toys?|adult toys?|escort (?:service|girl)s?|dildos?
  casinos?|betting|gambling|satta|lottery|lotteries
  pharmac(?:y|ies|ist)|pharma|chemists?|druggists?|drug ?stores?|medical (?:stores?|shops?|halls?)|medicals|medicines?(?! (?:box|boxes|organi[sz]ers?|balls?|cabinets?|dabba))
  antibiotics?|paracetamol|dolo|crocin|ibuprofen|aspirin|azithromycin|amoxicillin|insulin|tramadol|alprazolam|codeine|cough syrups?|sildenafil|viagra|abortion pills?|misoprostol|steroids?
`).join('|');
const UNCLEAR = list(`
  weed(?! (?:killer|cutter|remover|control|mat))|drugs?|alcohol\\w*|beers?|wines?|rum|brandy|toddy|gin|zarda|pan masala|paan masala
  guns?|pistols?|rifles?|swords?|daggers?|bullets|crackers|sparklers?|antlers?|deer horns?|ivory
  medical|capsules?|injections?|syringes?|pills|\\d+ ?mg|ayurvedic|homeopath\\w*|condoms?|steroidal
  acid|cyanide|mercury|counterfeit|first copy|replica|matka
`).join('|');

// Kannada and Hindi words get endings, so only their start counts.
const FORBIDDEN_LOCAL = 'ಔಷಧ|ಮದ್ಯ|ಸಿಗರೇಟ್|ಬೀಡಿ|ಗಾಂಜಾ|ಪಟಾಕಿ|ತಂಬಾಕು|ಗುಟ್ಕಾ|दवा|शराब|सिगरेट|बीड़ी|गांजा|पटाखे|पटाखा|तंबाकू|तम्बाकू|गुटखा|सट्टा';

const words = (latin: string, local = '') => new RegExp(`(?<![\\p{L}\\p{N}])(?:(?:${latin})(?![\\p{L}\\p{N}])${local ? `|(?:${local})` : ''})`, 'u');
const forbidden = words(FORBIDDEN, FORBIDDEN_LOCAL);
const unclear = words(UNCLEAR);
// "Gan_ja" and "GANJA" are the same word. Invisible signs between letters do not hide one either.
const plain = (text: unknown) => String(text ?? '').normalize('NFKC').toLowerCase().replace(/\p{Cf}/gu, '').replace(/[\s_.,/|+*]+/g, ' ');
const find = (rule: RegExp, texts: unknown[]) => { for (const text of texts) { const hit = rule.exec(plain(text)); if (hit) return hit[0].trim(); } return null; };

/** Why names or categories like these are refused, or null */
export function refusal(...names: unknown[]): string | null {
  const word = find(forbidden, names);
  return word && `"${word}" is not allowed here. Medicines, alcohol, tobacco, drugs, weapons, fireworks, wildlife, adult items and gambling cannot be sold.`;
}

/** The word staff have to look at before customers see the entry, or null */
export const doubt = (name: unknown, description?: unknown): string | null => find(unclear, [name]) ?? find(forbidden, [description]) ?? find(unclear, [description]);

// --- Food licence (FSSAI) ---

const FOOD = words(`
  grocer(?:y|ies)?|grocers|kirana|provisions?|food\\w*|super ?markets?|restaurants?|hotels?|cafe|café|canteen|mess|tiffins?|catering|caterers?
  |baker(?:y|ies|s)|cakes?|sweets?|snacks?|dairy|milk|ice ?creams?|juices?|beverages?|fruits?|vegetables?|meat|chicken|mutton|fish|eggs?
  |spices?|masala|rice|dry fruits|general stores?
`.replace(/\s*\n\s*/g, ''), 'ಕಿರಾಣಿ|ದಿನಸಿ|ಹೋಟೆಲ್|ಬೇಕರಿ|किराना|होटल|बेकरी');
/** Whoever sells food needs a licence. What counts is the type and the name of the shop. */
export const needsFoodLicence = (...names: unknown[]) => find(FOOD, names) !== null;

export type Licence = { foodLicence: string; foodLicenceExpiry: string; foodLicencePhoto: string };
/** All shops are in India, which has one time zone. */
export const today = (now = new Date()) => new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
export const daysLeft = (expiry: string, now = new Date()) => Math.round((Date.parse(expiry) - Date.parse(today(now))) / 86_400_000);
/** The last day still counts. */
export const isExpired = (expiry?: string | null, now = new Date()) => !!expiry && daysLeft(expiry, now) < 0;

/** The licence in a request: null when there is none, a text when something is wrong with it. */
export function readLicence(body: any): Licence | string | null {
  const { foodLicence, foodLicenceExpiry, foodLicencePhoto } = body ?? {};
  if (!foodLicence && !foodLicenceExpiry && !foodLicencePhoto) return null;
  const number = String(foodLicence ?? '').replace(/[\s-]/g, '');
  if (!/^[12]\d{13}$/.test(number)) return 'The FSSAI licence number has 14 digits and starts with 1 or 2.';
  const day = String(foodLicenceExpiry ?? '');
  const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
  if (!real) return 'Enter until when the FSSAI licence is valid.';
  if (isExpired(day)) return 'This FSSAI licence has expired.';
  if (daysLeft(day) > 6 * 366) return 'An FSSAI licence is valid for 5 years at most. Check the date.';
  if (typeof foodLicencePhoto !== 'string' || !/^https?:\/\/\S+$/.test(foodLicencePhoto.trim())) return 'Add a photo of the FSSAI licence.';
  return { foodLicence: number, foodLicenceExpiry: day, foodLicencePhoto: foodLicencePhoto.trim() };
}

export const LICENCE_MISSING = 'Shops that sell food need an FSSAI licence: its number, the date it is valid until and a photo. If your app does not ask for them, update the app or apply on our website.';

// --- Suspended shops and changes that wait for staff ---

export const SUSPENDED = 'Suspended';
/** For lists that customers see */
export const LISTED = { status: { not: SUSPENDED } } satisfies Prisma.ShopWhereInput;

/** What an owner wants to change and staff have to approve. `sentAt` tells two of them apart. */
export type PendingChange = { name?: string; category?: string; sentAt: string } & Partial<Licence>;
export const pendingOf = (shop: { pendingChange: Prisma.JsonValue }) => shop.pendingChange as unknown as PendingChange | null;
/** The fields that only the owner and staff read */
export const PRIVATE = { ownerId: false, ownerEmail: false, foodLicencePhoto: false, pendingChange: false, suspendReason: false } as const;
