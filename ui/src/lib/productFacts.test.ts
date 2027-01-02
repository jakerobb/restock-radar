// Checks the real file for mistakes TypeScript can't see in JSON, not for what it says of a product.
import { baseSlug } from './convertPlan';
import { PRODUCT_FACTS, type ProductFacts } from './productFacts';
import { HOSTED_ROLES } from './roles';

const count = (v: unknown, min = 1) => Number.isInteger(v) && (v as number) >= min;
const text = (v: unknown) => typeof v === 'string' && v.trim() !== '';
const hasOnly = (v: object, keys: string[]) => expect(Object.keys(v).sort()).toEqual([...keys].sort());

/** What each fact has to look like. Required<> makes a fact added to ProductFacts need an entry here. */
const CHECKS: { [K in keyof Required<ProductFacts>]: (v: NonNullable<ProductFacts[K]>) => void } = {
  comment: (v) => expect(text(v)).toBe(true),
  rackMount: (v) => {
    hasOnly(v, ['fits', 'capacity', 'units']);
    expect(v.fits.length).toBeGreaterThan(0);
    expect(v.fits.every(text)).toBe(true);
    expect(count(v.capacity) && count(v.units)).toBe(true);
  },
  rackUnits: (v) => expect(count(v, 0)).toBe(true),
  unitsInSku: (v) => expect(v).toBe(true),
  shallow: (v) => expect(v).toBe(true),
  openFramePosts: (v) => expect([2, 4]).toContain(v),
  acSockets: (v) => {
    hasOnly(v, ['kind', 'sockets', 'rack']);
    expect(['pdu', 'ups']).toContain(v.kind);
    expect(count(v.sockets)).toBe(true);
    expect(typeof v.rack).toBe('boolean');
  },
  acAdapterWatts: (v) => expect(count(v)).toBe(true),
  rj45Module: (v) => {
    hasOnly(v, ['form', 'min', 'max']);
    expect(['sfp', 'sfp+']).toContain(v.form);
    expect(count(v.min) && count(v.max) && v.min <= v.max).toBe(true);
  },
  hostedController: (v) => {
    hasOnly(v, ['roles', 'managedDevices', 'note']);
    expect(v.roles.length).toBeGreaterThan(0);
    expect(v.roles.every((r) => HOSTED_ROLES.includes(r))).toBe(true);
    expect(count(v.managedDevices)).toBe(true);
    expect(text(v.note)).toBe(true);
  },
  includedDriveTb: (v) => expect(v).toBeGreaterThan(0),
};

const products = Object.entries(PRODUCT_FACTS);

describe('data/product-facts.json', () => {
  it.each(products)('%s is well formed', (slug, facts) => {
    // Facts are looked up by the slug without its region, so one written with it would never be found.
    expect(baseSlug(slug)).toBe(slug);
    const names = Object.keys(facts) as (keyof ProductFacts)[];
    expect(names.filter((n) => n !== 'comment')).not.toEqual([]);
    for (const name of names) {
      const check = CHECKS[name] as ((v: unknown) => void) | undefined;
      expect(check, `"${name}" is a fact the app knows`).toBeDefined();
      check!(facts[name]);
    }
  });

  it('has one accessory for each product that needs one, and one adapter of each wattage', () => {
    const fits = products.flatMap(([, f]) => f.rackMount?.fits ?? []);
    expect(new Set(fits).size).toBe(fits.length);
    const watts = products.flatMap(([, f]) => f.acAdapterWatts ?? []);
    expect(new Set(watts).size).toBe(watts.length);
  });
});
