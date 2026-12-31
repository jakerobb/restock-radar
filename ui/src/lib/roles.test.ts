import type { Derived, Port } from '../api/types';
import { buildCatalog } from './catalog';
import { viewLine, type PlanLine } from './plan';
import { planChecks, type DerivedLine } from './planChecks';
import type { IspPort } from './ispPort';
import { NO_FILTERS, type FinderFilters } from './finderFilters';
import { findRoles } from './roleFinder';
import { formatRate, gatewayLabel } from './roles';
import { derived, port, product, variant } from '../test/fixtures';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const app = (...names: string[]) =>
  names.map((n) => ({ name: `app_${n}`, value: 1, unit: '', at_least: false, raw: '' }));

interface Spec {
  slug: string;
  type: string;
  category?: string;
  cents?: number;
  status?: 'Available' | 'SoldOut';
  d?: Partial<Derived>;
}
const world = (specs: Spec[]) => {
  const products = specs.map((s, i) =>
    product({
      id: s.slug,
      slug: s.slug,
      title: s.slug,
      type: s.type,
      category: s.category ?? '',
      variants: [
        variant({
          id: s.slug,
          num: i + 1,
          sku: s.slug.toUpperCase(),
          price_cents: s.cents ?? 10000,
          status: s.status ?? 'Available',
        }),
      ],
    }),
  );
  const ds = specs.map((s) => derived({ slug: s.slug, known, ports: [port({ count: 8 })], ...s.d }));
  const map = new Map(products.map((p) => [`${p.region}/${p.slug}`, p]));
  const plan = (...items: [string, number][]): DerivedLine[] =>
    items.map(([slug, qty]) => {
      const l: PlanLine = { ref: `us/${slug}`, sku: slug.toUpperCase(), qty, addedCents: null };
      return { view: viewLine(l, map), derived: ds.find((d) => d.slug === slug) ?? null };
    });
  return { rows: buildCatalog(products, ds), map, plan };
};
const roleChecks = (lines: DerivedLine[]) =>
  Object.fromEntries(
    planChecks(lines)
      .filter((c) => c.id.startsWith('role-'))
      .map((c) => [c.id, c]),
  );

const specs: Spec[] = [
  { slug: 'ap', type: 'WiFi' },
  { slug: 'switch', type: 'Switches' },
  { slug: 'ucg-ultra', type: 'Gateways', cents: 20900, d: { metrics: app('network') } },
  { slug: 'udm-pro', type: 'Gateways', cents: 37900, d: { metrics: app('network', 'protect', 'talk') } },
  { slug: 'uxg-lite', type: 'Gateways', cents: 8900 }, // a gateway that needs a controller
  { slug: 'cloud-key', type: 'Accessories', cents: 19900, d: { metrics: app('network', 'protect', 'access', 'talk') } },
  { slug: 'hub', type: 'Door Access', category: 'door-access-hub' },
  { slug: 'phone', type: 'Phones', category: 'managed-voip' },
];
const w = world(specs);

describe('roles: a gateway and the controllers', () => {
  it('says nothing for a plan with nothing on the network', () => {
    expect(roleChecks(w.plan())).toEqual({});
  });

  it('wants a gateway and a Network controller for anything on the network, and offers to fix it', () => {
    const c = roleChecks(w.plan(['ap', 2], ['switch', 1]));
    expect(c['role-gateway']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'gateway',
      text: expect.stringContaining('No gateway'),
    });
    expect(c['role-network']).toMatchObject({ verdict: 'warn', roleShortfall: 'network' });
    expect(c['role-access']).toBeUndefined();
    expect(c['role-talk']).toBeUndefined();
  });

  it('is satisfied by one product filling both roles', () => {
    const c = roleChecks(w.plan(['ap', 2], ['ucg-ultra', 1]));
    expect(c['role-gateway']).toMatchObject({ verdict: 'ok', text: 'ucg-ultra is the gateway.' });
    expect(c['role-network']).toMatchObject({ verdict: 'ok', text: 'ucg-ultra runs UniFi Network.' });
  });

  it('wants a controller even when the gateway is there, if it does not run Network', () => {
    const c = roleChecks(w.plan(['ap', 1], ['uxg-lite', 1]));
    expect(c['role-gateway']?.verdict).toBe('ok');
    expect(c['role-network']).toMatchObject({ verdict: 'warn', roleShortfall: 'network' });
    // A console fills it without being a gateway.
    expect(roleChecks(w.plan(['ap', 1], ['uxg-lite', 1], ['cloud-key', 1]))['role-network']?.verdict).toBe('ok');
  });

  it('wants an Access controller for door hubs and a Talk controller for phones', () => {
    const c = roleChecks(w.plan(['hub', 2], ['phone', 3], ['ucg-ultra', 1]));
    expect(c['role-access']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'access',
      text: expect.stringContaining('2 door access devices need an Access controller'),
    });
    expect(c['role-talk']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'talk',
      text: expect.stringContaining('3 phones need a Talk controller'),
    });
    const ok = roleChecks(w.plan(['hub', 2], ['phone', 3], ['cloud-key', 1]));
    expect(ok['role-access']).toMatchObject({ verdict: 'ok', text: 'cloud-key runs UniFi Access.' });
    expect(ok['role-talk']?.verdict).toBe('ok');
  });

  it('does not count a role filled only by something that can not be bought now', () => {
    const sold = world(specs.map((s) => (s.slug === 'udm-pro' ? { ...s, status: 'SoldOut' as const } : s)));
    expect(roleChecks(sold.plan(['ap', 1], ['udm-pro', 1]))['role-gateway']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'gateway',
      text: expect.stringContaining("isn't in stock"),
    });
  });

  it('says the NVR check is the Protect controller', () => {
    const cam = world([
      {
        slug: 'cam',
        type: 'Cameras',
        category: 'physical-security-bullet',
        d: { metrics: [{ name: 'camera_megapixels', value: 4, unit: 'MP', at_least: false, raw: '' }] },
      },
    ]);
    expect(planChecks(cam.plan(['cam', 2])).find((c) => c.id === 'nvr')).toMatchObject({
      label: 'Protect controller (NVR)',
      text: expect.stringContaining('Protect controller'),
    });
  });
});

describe('findRoles', () => {
  const options = (...items: [string, number][]) =>
    findRoles(w.plan(...items), w.rows, w.map).options.map(
      (o) => `${o.label}: ${o.rows.map((r) => r.product.slug).join(' + ')}`,
    );

  it('suggests the cheapest product that fills every missing role, and the one running the most applications', () => {
    expect(options(['ap', 2])).toEqual([
      'Cheapest that fits: ucg-ultra',
      'Runs the most applications: udm-pro',
      'Cheapest as separate products: uxg-lite + cloud-key',
    ]);
  });

  it('suggests only a controller when the gateway is there', () => {
    // uxg-lite is a gateway without Network; anything running Network fills the rest (a gateway, or the console, which is cheaper).
    expect(options(['ap', 1], ['uxg-lite', 1])[0]).toBe('Cheapest that fits: cloud-key');
  });

  it('suggests a pair when nothing does it all', () => {
    // A Talk controller and an Access controller, with only the console running Access: the console does both, so one product.
    expect(options(['hub', 1], ['phone', 1], ['ucg-ultra', 1])).toEqual(['Cheapest that fits: cloud-key']);
    // Without it, the gateway and the Access controller come from different products.
    const noKey = world(
      specs
        .filter((s) => s.slug !== 'udm-pro')
        .map((s) => (s.slug === 'cloud-key' ? { ...s, d: { metrics: app('access') } } : s)),
    );
    const found = findRoles(noKey.plan(['hub', 1], ['phone', 1], ['ucg-ultra', 1]), noKey.rows, noKey.map);
    expect(found.missing).toEqual(['access', 'talk']);
    expect(found.options).toEqual([]);
  });

  it('replaces what fills a role but can not be bought now', () => {
    const sold = world(specs.map((s) => (s.slug === 'ucg-ultra' ? { ...s, status: 'SoldOut' as const } : s)));
    const found = findRoles(sold.plan(['ap', 1], ['ucg-ultra', 1]), sold.rows, sold.map);
    expect(found.options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/ucg-ultra']);
    expect(found.options[0]?.rows[0]?.product.slug).not.toBe('ucg-ultra');
  });

  it('offers a cheaper product that is out of stock as such', () => {
    const x = world([
      ...specs,
      { slug: 'ucg-max', type: 'Gateways', cents: 15900, status: 'SoldOut', d: { metrics: app('network') } },
    ]);
    const found = findRoles(x.plan(['ap', 2]), x.rows, x.map);
    expect(found.options.map((o) => `${o.label}: ${o.rows[0]?.product.slug}`)).toContain(
      'Cheaper, but not in stock: ucg-max',
    );
    expect(found.all.find((o) => o.rows[0]?.product.slug === 'ucg-max')).toMatchObject({
      inStock: false,
      covers: ['gateway', 'network'],
    });
  });

  it('offers the cheapest that is out of stock when none in stock fills the roles', () => {
    const x = world([
      { slug: 'ap', type: 'WiFi' },
      { slug: 'ucg', type: 'Gateways', cents: 20900, status: 'SoldOut', d: { metrics: app('network') } },
    ]);
    expect(
      findRoles(x.plan(['ap', 1]), x.rows, x.map).options.map((o) => `${o.label}: ${o.rows[0]?.product.slug}`),
    ).toEqual(['Cheapest, but not in stock: ucg']);
  });

  it('has nothing to suggest when nothing is missing', () => {
    expect(findRoles(w.plan(['ap', 1], ['udm-pro', 1]), w.rows, w.map).options).toEqual([]);
  });

  it('only counts applications among those within twice the price of the cheapest', () => {
    // The SE runs more applications than the Pro, but costs more than twice the Ultra.
    const x = world([
      ...specs,
      { slug: 'udm-se', type: 'Gateways', cents: 49900, d: { metrics: app('network', 'protect', 'access', 'talk') } },
    ]);
    expect(
      findRoles(x.plan(['ap', 2]), x.rows, x.map).options.find((o) => o.label === 'Runs the most applications')?.rows[0]
        ?.product.slug,
    ).toBe('udm-pro');
  });

  it('does not suggest a console that would leave the switch ports short, unless they already were', () => {
    // A gateway takes no switch port; a console does. The gateway has one port left besides the internet connection and the switch, and the switch four.
    const x = world([
      { slug: 'ap', type: 'WiFi', d: { ports: [port({ count: 1 })] } },
      { slug: 'switch', type: 'Switches', d: { ports: [port({ count: 5 })] } },
      { slug: 'uxg-lite', type: 'Gateways', cents: 8900, d: { ports: [port({ count: 3 })] } },
      {
        slug: 'cloud-key',
        type: 'Accessories',
        cents: 9900,
        d: { metrics: app('network'), ports: [port({ count: 1 })] },
      },
      { slug: 'ucg', type: 'Gateways', cents: 20900, d: { metrics: app('network'), ports: [port({ count: 5 })] } },
    ]);
    const fits = (aps: number) =>
      findRoles(x.plan(['switch', 1], ['ap', aps], ['uxg-lite', 1]), x.rows, x.map).all.map(
        (o) => o.rows[0]?.product.slug,
      );
    expect(fits(4)).toEqual(['cloud-key', 'ucg']);
    expect(fits(5)).toEqual(['ucg']);
    expect(fits(6)).toEqual(['cloud-key', 'ucg']); // short already: the console doesn't make it worse
  });
});

describe('findRoles with the finder filters', () => {
  const m = (name: string, value = 1) => ({ name, value, unit: '', at_least: false, raw: '' });
  const set: Spec[] = [
    { slug: 'ap', type: 'WiFi' },
    {
      slug: 'plain',
      type: 'Gateways',
      cents: 20000,
      d: {
        metrics: [...app('network'), m('ids_ips_throughput_mbps', 2300)],
        rack: { mountable: false, units: 0, full_depth: false },
      },
    },
    {
      slug: 'fiber',
      type: 'Gateways',
      cents: 30000,
      d: {
        metrics: [...app('network'), m('ids_ips_throughput_mbps', 5000), m('pppoe_acceleration')],
        rack: { mountable: false, units: 0, full_depth: false },
      },
    },
    {
      slug: 'ucg-industrial',
      type: 'Gateways',
      cents: 70000,
      d: {
        metrics: [...app('network'), m('ids_ips_throughput_mbps', 5000), m('pppoe_acceleration')],
        rack: { mountable: true, units: 0, full_depth: false },
      },
    },
    { slug: 'uacc-ucg-industrial-rm', type: 'Accessories', cents: 5000 },
  ];
  const v = world(set);
  const found = (f: FinderFilters) =>
    findRoles(v.plan(['ap', 1]), v.rows, v.map, {}, f).all.map(
      (o) =>
        `${o.rows.map((r) => r.product.slug).join('+')}${o.mounts.length ? `+${o.mounts.map((x) => x.product.slug).join('+')}` : ''}: ${o.cents}`,
    );

  it('lists them all with no filter, and narrows to the gateways with PPPoE acceleration', () => {
    expect(found(NO_FILTERS)).toEqual(['plain: 20000', 'fiber: 30000', 'ucg-industrial: 70000']);
    expect(found({ ...NO_FILTERS, pppoe: true })).toEqual(['fiber: 30000', 'ucg-industrial: 70000']);
    expect(found({ ...NO_FILTERS, minIdsMbps: 5000 })).toEqual(['fiber: 30000', 'ucg-industrial: 70000']);
  });

  it('leaves out what has a rack mount that is not in stock, when in stock only is asked for', () => {
    const sold = world(
      set.map((x) => (x.slug === 'uacc-ucg-industrial-rm' ? { ...x, status: 'SoldOut' as const } : x)),
    );
    const all = (f: FinderFilters) =>
      findRoles(sold.plan(['ap', 1]), sold.rows, sold.map, {}, f).all.map((o) =>
        o.rows.map((r) => r.product.slug).join('+'),
      );
    expect(all(NO_FILTERS)).toEqual(['plain', 'fiber', 'ucg-industrial']);
    // The Industrial is in stock; its rack mount is not, so with rackmount asked for it can't be had.
    expect(all({ ...NO_FILTERS, rack: 'rack' })).toEqual(['ucg-industrial']);
    expect(all({ ...NO_FILTERS, inStock: true, rack: 'rack' })).toEqual([]);
    expect(all({ ...NO_FILTERS, inStock: true })).toEqual(['plain', 'fiber', 'ucg-industrial']);
  });

  it('suggests the gateway with its rack mount, at the price of both, when rackmount is asked for', () => {
    expect(found({ ...NO_FILTERS, rack: 'rack' })).toEqual(['ucg-industrial+uacc-ucg-industrial-rm: 75000']);
    expect(found({ ...NO_FILTERS, rack: 'desk' })).toEqual(['plain: 20000', 'fiber: 30000', 'ucg-industrial: 70000']);
  });
});

describe('what a controller manages', () => {
  const m = (name: string, value: number, at_least = false) => ({ name, value, unit: '', at_least, raw: '' });
  const set: Spec[] = [
    { slug: 'ap', type: 'WiFi' },
    { slug: 'sw', type: 'Switches' },
    { slug: 'hub', type: 'Door Access', category: 'door-access-hub' },
    { slug: 'ups-2u-us', type: 'Integrations', category: 'integrations-power-tech' },
    { slug: 'usp-pdu-pro', type: 'Integrations', category: 'integrations-power-tech' },
    { slug: 'battery', type: 'Accessories', category: 'accessories-poe-power' },
    {
      slug: 'small',
      type: 'Gateways',
      cents: 14000,
      d: { metrics: [...app('network'), m('managed_devices', 3, true), m('ids_ips_throughput_mbps', 1000)] },
    },
    {
      slug: 'exact',
      type: 'Gateways',
      cents: 20000,
      d: {
        metrics: [
          ...app('network', 'access'),
          m('managed_devices', 3),
          m('managed_access_hubs', 2),
          m('ids_ips_throughput_mbps', 5000),
        ],
      },
    },
    {
      slug: 'big',
      type: 'Gateways',
      cents: 40000,
      d: {
        metrics: [
          ...app('network', 'access'),
          m('managed_devices', 100, true),
          m('managed_access_hubs', 50),
          m('ids_ips_throughput_mbps', 3500),
        ],
      },
    },
    { slug: 'silent', type: 'Gateways', cents: 9000, d: { metrics: app('network') } },
  ];
  const x = world(set);
  const caps = (...items: [string, number][]) =>
    Object.fromEntries(
      planChecks(x.plan(...items))
        .filter((c) => c.id.endsWith('-capacity'))
        .map((c) => [c.id, c]),
    );

  it('is satisfied when the controller manages at least as many UniFi devices as the plan has', () => {
    // 2 access points, a switch and the gateway itself: 4 devices.
    expect(caps(['ap', 2], ['sw', 1], ['big', 1])['role-network-capacity']).toMatchObject({
      verdict: 'ok',
      text: '4 UniFi devices in the plan; big manages 100+.',
    });
    expect(caps(['ap', 2], ['exact', 1])['role-network-capacity']).toMatchObject({ verdict: 'ok' }); // 3 of 3
  });

  it('is bad when the plan has more than a controller that states an exact number manages, and offers to fix it', () => {
    expect(caps(['ap', 3], ['exact', 1])['role-network-capacity']).toMatchObject({
      verdict: 'bad',
      roleShortfall: 'network',
      text: 'The plan has 4 UniFi devices, over the 3 that exact manages.',
    });
  });

  it('counts UPSes and PDUs, but not their accessories', () => {
    expect(
      caps(['sw', 1], ['ups-2u-us', 1], ['usp-pdu-pro', 1], ['battery', 1], ['big', 1])['role-network-capacity'],
    ).toMatchObject({ verdict: 'ok', text: '4 UniFi devices in the plan; big manages 100+.' });
  });

  it('only warns when the figure is a minimum ("3+"), since it may manage more', () => {
    expect(caps(['ap', 3], ['small', 1])['role-network-capacity']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'network',
      text: expect.stringContaining('only listed for 3+'),
    });
  });

  it('says it can’t tell when the store gives no figure', () => {
    expect(caps(['ap', 3], ['silent', 1])['role-network-capacity']).toMatchObject({
      verdict: 'unknown',
      text: expect.stringContaining("Can't tell how many UniFi devices silent manages"),
    });
    expect(caps(['ap', 3], ['silent', 1])['role-network-capacity']?.roleShortfall).toBeUndefined();
  });

  it('goes by the largest controller when there are several', () => {
    expect(caps(['ap', 5], ['exact', 1], ['big', 1])['role-network-capacity']).toMatchObject({
      verdict: 'ok',
      text: expect.stringContaining('big manages 100+'),
    });
  });

  it('counts door access hubs against what the Access controller manages', () => {
    expect(caps(['hub', 2], ['exact', 1])['role-access-capacity']).toMatchObject({
      verdict: 'ok',
      text: '2 access hubs in the plan; exact manages 2.',
    });
    expect(caps(['hub', 3], ['exact', 1])['role-access-capacity']).toMatchObject({
      verdict: 'bad',
      text: 'The plan has 3 access hubs, over the 2 that exact manages.',
    });
  });

  it('does not check capacity when the role is missing or nothing counts against it', () => {
    expect(caps(['ap', 3])).toEqual({});
    expect(caps(['hub', 2], ['small', 1])['role-access-capacity']).toBeUndefined(); // small doesn't run Access
  });

  it('names the gateway’s throughput in the check', () => {
    expect(roleChecks(x.plan(['ap', 1], ['exact', 1]))['role-gateway']?.text).toBe(
      'exact (5 Gbps IDS/IPS) is the gateway.',
    );
  });

  it('suggests a bigger controller, replacing the one that is too small', () => {
    const found = findRoles(x.plan(['ap', 5], ['exact', 1]), x.rows, x.map);
    expect(found.options[0]).toMatchObject({
      rows: [expect.objectContaining({ product: expect.objectContaining({ slug: 'big' }) })],
    });
    expect(found.options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/exact']);
    expect(found.options[0]?.undersized).toHaveLength(1);
    // One that doesn't state its capacity is in the full list, flagged, but isn't suggested.
    const all = findRoles(x.plan(['ap', 5], ['exact', 1]), x.rows, x.map).all;
    expect(all.map((o) => `${o.rows[0]?.product.slug}${o.unverified ? ' (unverified)' : ''}`)).toEqual([
      'silent (unverified)',
      'big',
    ]);
    expect(found.options.map((o) => o.rows[0]?.product.slug)).toEqual(['big']);
  });

  it('formats the gateway figure for the finder', () => {
    expect([
      gatewayLabel(x.plan(['big', 1])[0]!.derived),
      gatewayLabel(x.plan(['silent', 1])[0]!.derived),
      formatRate(800),
      formatRate(10000),
    ]).toEqual(['3.5 Gbps gateway', 'gateway', '800 Mbps', '10 Gbps']);
  });
});

describe('running a controller somewhere else', () => {
  const lines = (...items: [string, number][]) => w.plan(...items);
  const hostedBy = (lines2: DerivedLine[], hosting: Parameters<typeof planChecks>[1]) =>
    Object.fromEntries(planChecks(lines2, hosting).map((c) => [c.id, c]));

  it('counts a self-hosted controller as filling the role, and says capacity is not checked', () => {
    const plan = lines(['ap', 2], ['uxg-lite', 1]);
    expect(hostedBy(plan, {})['role-network']).toMatchObject({ verdict: 'warn', roleShortfall: 'network' });
    expect(hostedBy(plan, { network: 'self' })['role-network']).toMatchObject({
      verdict: 'ok',
      hosted: 'network',
      text: expect.stringContaining('Self-hosted'),
    });
    expect(hostedBy(plan, { network: 'self' })['role-network-capacity']).toBeUndefined();
  });

  it('does not fill a gateway, which has to be hardware', () => {
    expect(hostedBy(lines(['ap', 2]), { network: 'self' })['role-gateway']).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'gateway',
    });
  });

  it('offers the missing controllers (not the gateway) to be run elsewhere, and then wants only the gateway', () => {
    const plan = lines(['ap', 2], ['hub', 1]);
    const found = findRoles(plan, w.rows, w.map);
    expect(found.missing).toEqual(['gateway', 'network', 'access']);
    expect(found.hostable).toEqual(['network', 'access']);
    const hosted = findRoles(plan, w.rows, w.map, { network: 'self', access: 'self' });
    expect(hosted.missing).toEqual(['gateway']);
    expect(hosted.hostable).toEqual([]);
    // Any gateway does then; the cheapest is the one that does nothing else.
    expect(hosted.options[0]).toMatchObject({
      label: 'Cheapest that fits',
      rows: [expect.objectContaining({ product: expect.objectContaining({ slug: 'uxg-lite' }) })],
    });
  });

  it('offers a gateway and a controller as separate products, so a UXG and a Cloud Key can be chosen', () => {
    const found = findRoles(lines(['ap', 2]), w.rows, w.map);
    const split = found.all.filter((o) => o.split).map((o) => o.rows.map((r) => r.product.slug).join(' + '));
    expect(split).toContain('uxg-lite + cloud-key');
    expect(
      found.options.find((o) => o.label === 'Cheapest as separate products')?.rows.map((r) => r.product.slug),
    ).toEqual(['uxg-lite', 'cloud-key']);
  });

  it('warns when more than one thing runs UniFi Network, whatever it is', () => {
    const many = (l: DerivedLine[], h: Parameters<typeof planChecks>[1] = {}) => hostedBy(l, h)['role-network-many'];
    expect(many(lines(['ap', 1], ['ucg-ultra', 1]))).toBeUndefined();
    expect(many(lines(['ap', 1], ['ucg-ultra', 1], ['cloud-key', 1]))).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('2 things in the plan run UniFi Network (ucg-ultra, cloud-key)'),
    });
    expect(many(lines(['ap', 1], ['ucg-ultra', 2]))).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('2 × ucg-ultra'),
    });
    expect(many(lines(['ap', 1], ['ucg-ultra', 1]), { network: 'self' })).toMatchObject({
      text: expect.stringContaining('a self-hosted controller'),
    });
    expect(many(lines(['ap', 1], ['uxg-lite', 1], ['cloud-key', 1]))).toBeUndefined(); // a gateway that runs nothing doesn't count
  });
});

describe('gateways filed as accessories, and Official UniFi Hosting', () => {
  const ids = [{ name: 'ids_ips_throughput_mbps', value: 1000, unit: 'Mbps', at_least: false, raw: '' }];
  const x = world([
    { slug: 'ap', type: 'WiFi' },
    {
      slug: 'uxg-lite',
      type: 'Accessories',
      category: 'accessories-advanced-hosting',
      cents: 6900,
      d: { metrics: ids },
    },
    {
      slug: 'cloud-key',
      type: 'Accessories',
      category: 'accessories-advanced-hosting',
      cents: 499900,
      d: {
        metrics: [
          ...app('network'),
          { name: 'managed_devices', value: 1000, unit: 'devices', at_least: false, raw: '' },
        ],
      },
    },
    {
      slug: 'unifi-hosting',
      type: 'Accessories',
      category: 'accessories-advanced-hosting',
      cents: 2900,
      d: { ports: [], known: { ...known, ports: false } },
    },
    {
      slug: 'ucg-ultra',
      type: 'Gateways',
      cents: 12900,
      d: {
        metrics: [
          ...app('network'),
          { name: 'managed_devices', value: 30, unit: 'devices', at_least: true, raw: '' },
          ...ids,
        ],
      },
    },
  ]);

  it('treats a UXG as a gateway although the store files it as an accessory', () => {
    const c = roleChecks(x.plan(['ap', 1], ['uxg-lite', 1]));
    expect(c['role-gateway']).toMatchObject({
      verdict: 'ok',
      text: expect.stringContaining('uxg-lite (1 Gbps IDS/IPS) is the gateway'),
    });
    expect(c['role-network']).toMatchObject({ verdict: 'warn', roleShortfall: 'network' });
  });

  it('treats Official UniFi Hosting as a Network controller for up to 1,000 devices, with no specifications of its own', () => {
    const c = Object.fromEntries(
      planChecks(x.plan(['ap', 3], ['uxg-lite', 1], ['unifi-hosting', 1])).map((p) => [p.id, p]),
    );
    expect(c['role-network']).toMatchObject({ verdict: 'ok', text: 'unifi-hosting runs UniFi Network.' });
    expect(c['role-network-capacity']).toMatchObject({
      verdict: 'ok',
      text: '4 UniFi devices in the plan; unifi-hosting manages 1,000.',
    });
    expect(c['role-access']).toBeUndefined();
  });

  it('offers a UXG and hosting or a Cloud Key as separate products alongside the consoles that do both', () => {
    const found = findRoles(x.plan(['ap', 2]), x.rows, x.map);
    const labels = found.options.map((o) => `${o.label}: ${o.rows.map((r) => r.product.slug).join(' + ')}`);
    expect(labels[0]).toBe('Cheapest that fits: ucg-ultra');
    expect(labels).toContain('Cheapest as separate products: uxg-lite + unifi-hosting');
    expect(found.all.filter((o) => o.split).map((o) => o.rows.map((r) => r.product.slug).join(' + '))).toEqual([
      'uxg-lite + unifi-hosting',
      'uxg-lite + cloud-key',
    ]);
  });

  it('offers only the Network controller to be hosted (cloud hosting is a product), and hosting is the cheapest when that is all that is missing', () => {
    const found = findRoles(x.plan(['ap', 2], ['uxg-lite', 1]), x.rows, x.map);
    expect(found.options[0]).toMatchObject({
      label: 'Cheapest that fits',
      rows: [expect.objectContaining({ product: expect.objectContaining({ slug: 'unifi-hosting' }) })],
    });
  });
});

describe('the port the internet connection comes in on', () => {
  const p = (media: string, mbps: number, count = 1): Port => ({
    label: '',
    media,
    role: 'data',
    count,
    max_speed_mbps: mbps,
    speeds_mbps: [mbps],
    poe_class: '',
    poe_direction: '',
  });
  const gateway = (slug: string, cents: number, ids: number, ports: Port[]): Spec => ({
    slug,
    type: 'Gateways',
    cents,
    d: {
      ports,
      known: { ...known, ports: ports.length > 0 },
      metrics: [...app('network'), { name: 'ids_ips_throughput_mbps', value: ids, unit: '', at_least: false, raw: '' }],
    },
  });
  // Like a Gateway Lite, a Cloud Gateway Max, a Dream Machine Pro and a Cloud Gateway Fiber.
  const x = world([
    { slug: 'ap', type: 'WiFi' },
    gateway('lite', 10000, 1000, [p('rj45', 1000, 2)]),
    gateway('max', 20000, 2300, [p('rj45', 2500, 5)]),
    gateway('pro', 30000, 3500, [p('rj45', 1000, 9), p('sfp+', 10000, 2)]),
    gateway('fiber', 40000, 8000, [p('rj45', 2500, 4), p('rj45', 10000), p('sfp+', 10000, 2)]),
    gateway('mystery', 5000, 1000, []),
  ]);
  const check = (port: IspPort, mbps: number | undefined, ...items: [string, number][]) =>
    planChecks(x.plan(['ap', 1], ...items), {}, {}, undefined, undefined, mbps, port).find(
      (c) => c.id === 'role-gateway-port',
    );
  const find = (port: IspPort, mbps: number | undefined, ...items: [string, number][]) =>
    findRoles(x.plan(['ap', 1], ...items), x.rows, x.map, {}, NO_FILTERS, mbps, port);
  const slugs = (xs: { rows: { product: { slug: string } }[] }[]) =>
    xs.map((o) => o.rows.map((r) => r.product.slug).join('+'));

  it('is checked against the gateway, by kind and speed', () => {
    expect(check('rj45', 1000, ['lite', 1])).toMatchObject({
      verdict: 'ok',
      text: 'lite has a 1 GbE RJ45 port for your 1 Gbps RJ45 connection.',
    });
    expect(check('rj45', 2000, ['lite', 1])).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'gateway',
      text: "lite's 1 GbE RJ45 port is slower than your 2 Gbps RJ45 connection.",
    });
    expect(check('sfp', undefined, ['max', 1])).toMatchObject({
      verdict: 'warn',
      text: expect.stringContaining('max has no SFP port for your SFP connection.'),
    });
    expect(check('sfp', undefined, ['pro', 1])?.text).toBe('pro has a 10 GbE SFP+ port for your SFP connection.');
    // Copper can go in a cage with a module, up to 10 Gbps.
    expect(check('rj45', 2000, ['pro', 1])).toMatchObject({
      verdict: 'ok',
      text: 'pro can take your 2 Gbps RJ45 connection on a 10 GbE SFP+ port, with an RJ45 module in it.',
    });
    expect(check('rj45', 20000, ['fiber', 1])?.verdict).toBe('warn');
    expect(check('rj45', 1000, ['mystery', 1])?.verdict).toBe('unknown');
    // The best of several counts.
    expect(check('sfp', undefined, ['max', 1], ['pro', 1])?.verdict).toBe('ok');
  });

  it('is not checked without a gateway', () => {
    expect(check('sfp', 1000)).toBeUndefined();
  });

  it('has the finder prefer the gateways with a port for it, and say what is wrong with the others', () => {
    const found = find('sfp', undefined);
    expect(slugs(found.options)).toEqual(['pro']);
    expect(slugs(found.all)).toEqual(['pro', 'fiber', 'mystery', 'lite', 'max']);
    expect(found.all.map((o) => o.port?.fit)).toEqual(['ok', 'ok', 'unknown', 'none', 'none']);
    expect(found.onlySuited).toBe(false);
  });

  it('replaces a gateway with no port for it, only with one that has', () => {
    const found = find('sfp', undefined, ['max', 1]);
    expect(slugs(found.all)).toEqual(['pro', 'fiber']);
    expect(found.options[0]?.portless).toHaveLength(1);
    expect(found.options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/max']);
    // Fast enough too, when there is a speed.
    expect(slugs(find('sfp', 5000, ['max', 1]).all)).toEqual(['fiber']);
    expect(find('sfp', 1000, ['pro', 1]).missing).toEqual([]);
  });
});

describe('the speed of the internet connection', () => {
  const m = (name: string, value: number, at_least = false) => ({ name, value, unit: '', at_least, raw: '' });
  const gateway = (slug: string, cents: number, ids: number | null, over: Partial<Spec> = {}): Spec => ({
    slug,
    type: 'Gateways',
    cents,
    d: {
      ports: [port({ max_speed_mbps: 10000 })],
      metrics: [...app('network'), ...(ids === null ? [] : [m('ids_ips_throughput_mbps', ids)])],
    },
    ...over,
  });
  const x = world([
    { slug: 'ap', type: 'WiFi' },
    gateway('silent', 5000, null),
    gateway('one', 10000, 1000),
    gateway('two', 20000, 2300),
    gateway('five', 30000, 5000),
    gateway('eight', 40000, 8000),
  ]);
  const speed = (ispMbps: number | undefined, ...items: [string, number][]) =>
    planChecks(x.plan(...items), {}, {}, undefined, undefined, ispMbps).find((c) => c.id === 'role-gateway-speed');
  const find = (ispMbps: number | undefined, ...items: [string, number][]) =>
    findRoles(x.plan(...items), x.rows, x.map, {}, NO_FILTERS, ispMbps);
  const slugs = (xs: { rows: { product: { slug: string } }[] }[]) =>
    xs.map((o) => o.rows.map((r) => r.product.slug).join('+'));

  it('is checked against what the gateway can inspect, and only warns', () => {
    expect(speed(1000, ['ap', 1], ['one', 1])).toMatchObject({
      verdict: 'ok',
      text: 'one inspects traffic (IDS/IPS) at up to 1 Gbps, enough for your 1 Gbps connection.',
    });
    expect(speed(1200, ['ap', 1], ['one', 1])).toMatchObject({
      verdict: 'warn',
      roleShortfall: 'gateway',
      text: "one inspects traffic (IDS/IPS) at up to 1 Gbps, slower than your 1.2 Gbps connection. With IDS/IPS on, you won't get its full speed.",
    });
  });

  describe('when the ports of a gateway are what limits it', () => {
    const cage = (mbps: number, media: string) => port({ media, count: 2, max_speed_mbps: mbps });
    const with_ = (slug: string, cents: number, ids: number | null, ports: Port[], k = known): Spec => {
      const g = gateway(slug, cents, ids);
      return { ...g, d: { ...g.d, ports, known: k } };
    };
    const y = world([
      { slug: 'ap', type: 'WiFi' },
      // Like a Dream Machine Beast: it inspects as fast as its fastest port.
      with_('beast', 50000, 25000, [port({ max_speed_mbps: 10000 }), cage(25000, 'sfp28')]),
      with_('pro', 30000, 3500, [port(), cage(10000, 'sfp+')]),
      with_('narrow', 10000, 5000, [port({ max_speed_mbps: 2500 })]),
      with_('quiet', 5000, null, [port()]),
      with_('unlisted', 40000, 5000, [], { ...known, ports: false }),
      with_('roomy', 60000, 5000, [cage(10000, 'sfp+')]),
    ]);
    const speedY = (ispMbps: number, ...items: [string, number][]) =>
      planChecks(y.plan(['ap', 1], ...items), {}, {}, undefined, undefined, ispMbps).find(
        (c) => c.id === 'role-gateway-speed',
      );
    const findY = (ispMbps: number, ispPort?: IspPort, ...items: [string, number][]) =>
      findRoles(y.plan(['ap', 1], ...items), y.rows, y.map, {}, NO_FILTERS, ispMbps, ispPort);

    it('says so, and not that turning IDS/IPS off would help', () => {
      expect(speedY(25000, ['beast', 1])?.verdict).toBe('ok');
      expect(speedY(30000, ['beast', 1])).toMatchObject({
        verdict: 'warn',
        roleShortfall: 'gateway',
        text: "beast's fastest port is 25 GbE SFP28, slower than your 30 Gbps connection, so you won't get its full speed.",
      });
    });

    it('adds what IDS/IPS leaves when that is slower still', () => {
      expect(speedY(30000, ['pro', 1])?.text).toBe(
        "pro's fastest port is 10 GbE SFP+, slower than your 30 Gbps connection, so you won't get its full speed. With IDS/IPS on, you'll get up to 3.5 Gbps.",
      );
      expect(speedY(5000, ['pro', 1])?.text).toContain('pro inspects traffic (IDS/IPS) at up to 3.5 Gbps, slower than');
    });

    it('warns though it could inspect that much, or does not say what it inspects', () => {
      expect(speedY(5000, ['narrow', 1])?.text).toBe(
        "narrow's fastest port is 2.5 GbE RJ45, slower than your 5 Gbps connection, so you won't get its full speed.",
      );
      expect(speedY(5000, ['quiet', 1])?.verdict).toBe('warn');
      expect(speedY(1000, ['quiet', 1])?.verdict).toBe('unknown');
    });

    it('goes by IDS/IPS alone when its ports are not known', () => {
      expect(speedY(5000, ['unlisted', 1])?.verdict).toBe('ok');
      expect(speedY(30000, ['unlisted', 1])?.text).toContain('unlisted inspects traffic (IDS/IPS) at up to 5 Gbps');
    });

    it('reports on the gateway that comes closest', () => {
      expect(speedY(30000, ['pro', 1], ['beast', 1])?.text).toContain("beast's fastest port");
      expect(speedY(5000, ['narrow', 1], ['pro', 1])?.text).toContain('pro inspects traffic');
      expect(speedY(5000, ['narrow', 1], ['roomy', 1])?.verdict).toBe('ok');
    });

    it('is weighed by the finder too', () => {
      const found = findY(5000);
      const speeds = Object.fromEntries(found.all.map((o) => [o.rows[0]!.product.slug, o.speed]));
      expect(speeds).toEqual({
        unlisted: null,
        beast: null,
        roomy: null,
        quiet: 'port',
        narrow: 'port',
        pro: 'slower',
      });
      expect(slugs(findY(5000, undefined, ['narrow', 1]).all)).toEqual(['unlisted', 'beast', 'roomy']);
    });
  });

  it('is not checked when it is not given, or there is no gateway to check', () => {
    expect(speed(undefined, ['ap', 1], ['one', 1])).toBeUndefined();
    expect(speed(1000, ['ap', 1])).toBeUndefined();
  });

  it("can't be told when a gateway's throughput isn't known, unless another is fast enough", () => {
    expect(speed(1000, ['ap', 1], ['silent', 1])?.verdict).toBe('unknown');
    expect(speed(2000, ['ap', 1], ['silent', 1], ['one', 1])?.verdict).toBe('unknown');
    expect(speed(2000, ['ap', 1], ['silent', 1], ['five', 1])?.verdict).toBe('ok');
  });

  it('has the finder prefer the gateways that keep up with it, and list the others after them', () => {
    expect(slugs(find(undefined, ['ap', 1]).all)).toEqual(['silent', 'one', 'two', 'five', 'eight']);
    const found = find(2500, ['ap', 1]);
    expect(slugs(found.options)).toEqual(['five']);
    expect(slugs(found.all)).toEqual(['five', 'eight', 'silent', 'one', 'two']);
    expect(found.all.map((o) => o.speed)).toEqual([null, null, 'unknown', 'slower', 'slower']);
  });

  it('still suggests a gateway when none keeps up with it', () => {
    expect(slugs(find(10000, ['ap', 1]).options)).toEqual(['silent']);
  });

  it('replaces a gateway that is too slow, only with one that is not', () => {
    const found = find(2500, ['ap', 1], ['one', 1]);
    expect(slugs(found.all)).toEqual(['five', 'eight']);
    expect(found.options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/one']);
    expect(found.options[0]?.slow).toHaveLength(1);
    // Even when nothing but the gateway needs one.
    expect(slugs(find(2500, ['one', 1]).all)).toEqual(['five', 'eight']);
    expect(find(10000, ['ap', 1], ['one', 1])).toMatchObject({ onlySuited: true, options: [], all: [] });
  });

  it('is not needed to replace a sold-out gateway that is all the plan has', () => {
    const y = world([gateway('gone', 10000, 1000, { status: 'SoldOut' }), gateway('here', 20000, 1000)]);
    const found = findRoles(y.plan(['gone', 1]), y.rows, y.map);
    expect(slugs(found.options)).toEqual(['here']);
    expect(found.options[0]?.replaces.map((l) => l.view.line.ref)).toEqual(['us/gone']);
  });

  it('is left out of it when the plan has a gateway that is fast enough', () => {
    expect(find(5000, ['ap', 1], ['five', 1]).missing).toEqual([]);
  });
});
