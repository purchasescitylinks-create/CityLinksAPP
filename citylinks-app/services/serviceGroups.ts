import { Droplets, LayoutGrid, LucideIcon, PaintBucket, Scissors, Snowflake, Sparkles, Wrench, Zap } from 'lucide-react-native';

export interface ServiceGroup {
  id: string;
  name: string;
  icon: LucideIcon;
  color: string;
  tint: string;
  /** Names of services and kinds of work that belong here */
  has: RegExp;
  /** Offered to workers when they name a service, so that the same work has the same name everywhere */
  ideas: string[];
}

/** The same groups as on the website (service-groups.ts). The first group that fits counts, so the special ones come first. */
const GROUPS: ServiceGroup[] = [
  { id: 'water-purifier', name: 'Water Purifier', icon: Droplets, color: '#0e7490', tint: '#ecfeff', has: /purifier|\bro\b/i,
    ideas: ['Water purifier service', 'Water purifier repair', 'Water purifier installation', 'Filter change'] },
  { id: 'appliances', name: 'AC & Appliance Repair', icon: Snowflake, color: '#0369a1', tint: '#f0f9ff', has: /\bac\b|air.?condition|applian|fridge|refrigerat|washing machine|geyser|microwave|\btv\b/i,
    ideas: ['AC service', 'AC repair and gas refill', 'AC installation', 'Washing machine repair', 'Refrigerator repair', 'Geyser repair', 'TV repair', 'Microwave repair'] },
  { id: 'salon', name: 'Salon & Spa', icon: Scissors, color: '#be185d', tint: '#fdf2f8', has: /salon|\bspa\b|groom|beaut|\bhair|massage|facial|make-?up|mehndi|waxing/i,
    ideas: ['Haircut for men', 'Haircut for women', 'Facial and clean-up', 'Waxing', 'Massage', 'Bridal make-up', 'Mehndi'] },
  { id: 'cleaning', name: 'Cleaning & Pest Control', icon: Sparkles, color: '#047857', tint: '#ecfdf5', has: /clean|\bpest|termite|sanit[iy]z|housekeep/i,
    ideas: ['Full home cleaning', 'Bathroom cleaning', 'Kitchen cleaning', 'Sofa and carpet cleaning', 'Water tank cleaning', 'Pest control', 'Termite control'] },
  { id: 'painting', name: 'Painting', icon: PaintBucket, color: '#c2410c', tint: '#fff7ed', has: /paint|whitewash|waterproof/i,
    ideas: ['Full home painting', 'One room painting', 'Outside wall painting', 'Waterproofing'] },
  { id: 'electrician', name: 'Electrician', icon: Zap, color: '#b45309', tint: '#fffbeb', has: /electri|wiring|\bfan\b|\blights?\b|switch|inverter/i,
    ideas: ['Fan repair and installation', 'Light repair and installation', 'Switch and socket repair', 'House wiring', 'Inverter and MCB repair'] },
  { id: 'plumber-carpenter', name: 'Plumber & Carpenter', icon: Wrench, color: '#1d4ed8', tint: '#eff6ff', has: /plumb|\btaps?\b|\bpipe|leak|toilet|carpent|wood|furniture/i,
    ideas: ['Tap repair', 'Toilet repair', 'Pipe and leak repair', 'Water tank and motor fitting', 'Door and lock repair', 'Furniture repair', 'Furniture assembly', 'New furniture'] },
];
const MORE: ServiceGroup = { id: 'more', name: 'More Services', icon: LayoutGrid, color: '#334155', tint: '#f1f5f9', has: /(?:)/, ideas: [] };

/** In the order customers see them */
export const SERVICE_GROUPS = ['salon', 'cleaning', 'electrician', 'plumber-carpenter', 'appliances', 'painting', 'water-purifier']
  .map((id) => GROUPS.find((group) => group.id === id)!).concat(MORE);

/** By the name of the service first: an AC repair stays an AC repair when an electrician does it. */
export const groupOf = (service: { title: string; category: string }) =>
  GROUPS.find(({ has }) => has.test(service.title)) ?? GROUPS.find(({ has }) => has.test(service.category)) ?? MORE;

/** The tile of a service from the price list */
export const tileOf = ({ group }: { group: string }) => SERVICE_GROUPS.find(({ id }) => id === group) ?? MORE;
