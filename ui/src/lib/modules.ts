import { baseSlug } from './convertPlan';
import { wanPort, type Internet } from './ispPort';
import type { DerivedLine, PlanCheck } from './planChecks';
import { formatSpeed } from './requirements';
import { isGatewayLine, isWanSwitchLine, shadowPair } from './roles';
import { internetAtGateways, unitLabel, wanPortFit, withoutSlowestCopper } from './shadow';

/** An RJ45 module: what turns an SFP-style port into a copper one. */
export interface Rj45Module {
  /** The port it is made for. An SFP module also goes in a faster cage; an SFP+ one doesn't go in an SFP cage. */
  form: 'sfp' | 'sfp+';
  /** The slowest and the fastest link it makes, in Mbps. */
  min: number;
  max: number;
}

/**
 * The RJ45 modules the store sells, by slug, slowest first. Their specs say this only in words the derivation doesn't read, so it is
 * stated here.
 */
export const RJ45_MODULES: Record<string, Rj45Module> = {
  'rj45-to-sfp-module': { form: 'sfp', min: 10, max: 1000 },
  'uacc-cm-rj45-mg': { form: 'sfp+', min: 1000, max: 10_000 },
};
export const MODULE_SLUGS = Object.keys(RJ45_MODULES);

/** The module a product is (by its slug in any region), if it is one. */
export const moduleSlug = (slug: string | undefined): string | undefined =>
  MODULE_SLUGS.find((s) => s === baseSlug(slug ?? ''));

/** A copper cable in the plan that ends in an SFP-style port, which takes an RJ45 module. */
export interface ModuleLink {
  /** What is joined: "NAS → Aggregation". */
  what: string;
  /** What the link runs at, in Mbps; Infinity when the store doesn't say. */
  speed: number;
  /** The port the module goes in (SFP, SFP+, SFP28). */
  cage: string;
}

/** Whether a module (by slug) can make a link. One of unknown speed is no reason to rule a module out. */
function suits(slug: string, { speed, cage }: ModuleLink): boolean {
  const m = RJ45_MODULES[slug]!;
  if (cage === 'SFP') {
    return m.form === 'sfp';
  }
  return speed === Infinity || (speed >= m.min && speed <= m.max);
}

/** The links that the modules in the plan (how many of each, by slug) leave without one. Links with the least choice come first, and take the slowest that will do. */
export function withoutModule(links: ModuleLink[], have: Map<string, number>): ModuleLink[] {
  const left = new Map(have);
  const choice = (l: ModuleLink) => MODULE_SLUGS.filter((s) => suits(s, l)).length;
  return [...links]
    .sort((a, b) => choice(a) - choice(b))
    .filter((l) => {
      const slug = MODULE_SLUGS.find((s) => suits(s, l) && (left.get(s) ?? 0) > 0);
      if (slug) {
        left.set(slug, left.get(slug)! - 1);
      }
      return !slug;
    });
}

/**
 * The modules the internet connection takes: one where it is copper and goes in an SFP-style port, at the WAN switch or at the gateways.
 * Both gateways of a shadow mode pair need one. Of gateways that aren't a pair, the connection goes to one that needs none if there is one.
 */
export function internetModules(lines: DerivedLine[], internet: Internet): ModuleLink[] {
  const pair = shadowPair(lines);
  const wans = lines.filter(isWanSwitchLine);
  const linkTo = (to: string, cage: string): ModuleLink => ({
    what: `the internet connection → ${to}`,
    speed: Math.max(1000, internet.mbps ?? 0),
    cage,
  });
  if (pair && wans.length > 0) {
    // It comes in at the WAN switch, and is passed on between ports of the same kind.
    const fits = wans.map((l) => ({ l, fit: internet.port && wanPortFit(l, internet.port, internet.mbps) }));
    const first = fits.every((f) => f.fit?.fit === 'module') ? fits[0] : undefined;
    return first ? [linkTo(unitLabel({ line: first.l, n: 0 }), first.fit!.port.split(' ').at(-1)!)] : [];
  }
  const incoming = internetAtGateways(lines, internet);
  const at = (l: DerivedLine, paired: boolean) => {
    const ports = l.derived?.known.ports ? l.derived.ports : [];
    const found = wanPort(paired ? withoutSlowestCopper(ports) : ports, incoming);
    return found?.fit === 'module' ? found.port.media.toUpperCase() : null;
  };
  if (pair) {
    return (['primary', 'shadow'] as const).flatMap((role) => {
      const cage = at(pair[role].line, true);
      return cage ? [linkTo(unitLabel(pair[role], role), cage)] : [];
    });
  }
  // A third-party gateway is described by its LAN ports, so what its internet port is isn't known.
  const gateways = lines.filter(isGatewayLine);
  const cages = gateways.map((l) => (l.stands ? null : at(l, false)));
  const [first] = cages;
  return first && cages.every((c) => c !== null) ? [linkTo(unitLabel({ line: gateways[0]!, n: 0 }), first)] : [];
}

/** Whether the plan has an RJ45 module for each of the `links` that needs one. Nothing when none does. */
export function moduleCheck(lines: DerivedLine[], links: ModuleLink[]): PlanCheck[] {
  if (links.length === 0) {
    return [];
  }
  const have = new Map<string, number>();
  for (const l of lines) {
    const slug = moduleSlug(l.view.product?.slug);
    if (slug) {
      have.set(slug, (have.get(slug) ?? 0) + l.view.line.qty);
    }
  }
  const short = withoutModule(links, have);
  const counts = new Map<string, number>();
  for (const l of links) {
    const row = `${l.what}: ${l.speed === Infinity ? '' : `${formatSpeed(l.speed)}, `}in an ${l.cage} port`;
    counts.set(row, (counts.get(row) ?? 0) + 1);
  }
  const n = links.length;
  const needs = `${n} copper ${n === 1 ? 'link goes' : 'links go'} into an SFP-style port, which takes an RJ45 module`;
  const has =
    short.length === 0
      ? `the plan has ${n === 1 ? 'one' : 'one for each'}`
      : short.length === n
        ? `the plan has none${have.size > 0 ? ' that suits' : ''}`
        : `the plan has one for only ${n - short.length} of them`;
  return [
    {
      id: 'net-modules',
      label: 'RJ45 modules',
      verdict: short.length > 0 ? 'warn' : 'ok',
      text: `${needs}; ${has}.`,
      detail: [{ title: 'Links', rows: [...counts].map(([row, c]) => (c > 1 ? `${c} × ${row}` : row)) }],
      ...(short.length > 0 ? { modulesShort: short } : {}),
    },
  ];
}

/** Which modules (by slug, and how many) to get for `links` out of those on offer, taking the first in `order` that suits each; null when one has none that does. */
export function modulesFor(links: ModuleLink[], order: string[]): Map<string, number> | null {
  const out = new Map<string, number>();
  for (const l of links) {
    const slug = order.find((s) => suits(s, l));
    if (!slug) {
      return null;
    }
    out.set(slug, (out.get(slug) ?? 0) + 1);
  }
  return out;
}
