import { factBySlug } from './productFacts';

/** Rack-mount accessories and what each holds, by slug. */
export const RACK_MOUNTS = factBySlug('rackMount');

/** Products that go in a rack only with one of those (the store lists some as rack-mount, some as desktop, some both). */
export const NEEDS_RACK_MOUNT: ReadonlySet<string> = new Set(Object.values(RACK_MOUNTS).flatMap((m) => m.fits));

/** Rack equipment whose height the store doesn't state (it has no form factor), by slug. */
export const RACK_UNITS = factBySlug('rackUnits');

/** The posts of the open-frame racks, by slug. */
export const OPEN_FRAME_POSTS = factBySlug('openFramePosts');

/** Rack equipment too shallow for depth to matter, whose size the store doesn't give in a way we can read. */
export const SHALLOW: ReadonlySet<string> = new Set([
  ...Object.keys(RACK_MOUNTS),
  ...Object.keys(factBySlug('shallow')),
]);

/** Products sold as panels of several heights, one variant for each. */
export const RACK_PANELS: ReadonlySet<string> = new Set(Object.keys(factBySlug('unitsInSku')));

/** The height of a panel variant from its SKU; null when it doesn't say. */
export function panelUnits(sku: string): number | null {
  const m = /-(\d+)U$/i.exec(sku);
  return m ? Number(m[1]) : null;
}
