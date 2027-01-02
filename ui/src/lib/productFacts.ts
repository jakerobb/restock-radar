import data from '../data/product-facts.json';
import type { HostedRole } from './roles';

/** A rack-mount accessory and what it holds. It takes `units` of rack space and holds up to `capacity` of the products. */
export interface RackMount {
  /** The products it fits, by slug. */
  fits: readonly string[];
  capacity: number;
  units: number;
}

/** Equipment that gives AC sockets to the plan instead of only taking an outlet. */
export interface AcSockets {
  kind: 'pdu' | 'ups';
  sockets: number;
  /** Whether it goes in a rack, which the store doesn't always say. */
  rack: boolean;
}

/** An RJ45 module: what turns an SFP-style port into a copper one. */
export interface Rj45Module {
  /** The port it is made for. An SFP module also goes in a faster cage; an SFP+ one doesn't go in an SFP cage. */
  form: 'sfp' | 'sfp+';
  /** The slowest and the fastest link it makes, in Mbps. */
  min: number;
  max: number;
}

/** A product that is a hosted controller: the applications it runs, and how many devices it manages. */
export interface HostedController {
  roles: readonly HostedRole[];
  managedDevices: number;
  note: string;
}

/** What `data/product-facts.json` says of a product. */
export interface ProductFacts {
  /** Why a fact is what it is, for whoever edits the file. Not shown. */
  comment?: string;
  rackMount?: RackMount;
  /** The height of rack equipment; 0 for what is in the rack but takes none of its units. */
  rackUnits?: number;
  /** It is a panel sold in several heights, one variant for each, which says so in its SKU ("...-Vented-2U"). */
  unitsInSku?: true;
  /** It is rack equipment too shallow for depth to matter. Rack-mount accessories all are, without saying so. */
  shallow?: true;
  /** The posts of an open-frame rack. A cabinet's are in its specs. */
  openFramePosts?: number;
  acSockets?: AcSockets;
  /** It is an AC adapter sold separately, of this many watts. */
  acAdapterWatts?: number;
  rj45Module?: Rj45Module;
  hostedController?: HostedController;
  /** It is a recorder sold with a drive of this size already in a bay. */
  includedDriveTb?: number;
}

/**
 * What the plan needs to know of some products and the store doesn't say, or says only in words the derivation doesn't
 * read, by slug without its region.
 */
export const PRODUCT_FACTS = data as Record<string, ProductFacts>;

/** One of the facts, for each product that has it, by slug. */
export function factBySlug<K extends keyof ProductFacts>(name: K): Record<string, NonNullable<ProductFacts[K]>> {
  return Object.fromEntries(
    Object.entries(PRODUCT_FACTS).flatMap(([slug, f]) => {
      const v = f[name];
      return v === undefined ? [] : [[slug, v as NonNullable<ProductFacts[K]>] as const];
    }),
  );
}
