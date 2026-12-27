import type { Port } from '../api/types';
import type { DerivedLine, PlanCheck, UnitRef } from './planChecks';
import {
  bestFit,
  fitText,
  ispPortFit,
  wanPort,
  withoutPort,
  type Internet,
  type IspPort,
  type IspPortFit,
} from './ispPort';
import {
  canShadow,
  connectionName,
  formatRate,
  isGatewayLine,
  isWanSwitchLine,
  shadowPair,
  type ShadowPair,
} from './roles';

/*
 * Shadow mode (help.ui.com, "Shadow Mode High Availability on UniFi Cloud Gateways"): two gateways of the same model as an
 * active and a standby. A cable of their own joins them, and the shadow's internet and network connections mirror the primary's.
 */

const name = (l: DerivedLine) => l.label ?? l.view.product?.title ?? l.view.line.ref;

/** Which of a pair a unit is; undefined for neither. */
export function pairRole(u: UnitRef, pair: ShadowPair | null): 'primary' | 'shadow' | undefined {
  return (['primary', 'shadow'] as const).find((r) => pair?.[r].line === u.line && pair[r].n === u.n);
}

/** What to call one unit of a line: by its part in a shadow mode pair, else by number when the line has several. */
export const unitLabel = (u: UnitRef, role?: 'primary' | 'shadow'): string =>
  `${name(u.line)}${role ? ` (${role})` : u.line.view.line.qty > 1 ? ` #${u.n + 1}` : ''}`;

/**
 * A product's ports less one of its slowest copper ones: the port that joins the gateways of a pair (port 7 of a Dream
 * Machine Pro, port 2 of an Enterprise Firewall), or that manages a WAN switch. The store doesn't say which it is, but on each
 * of them it is one of those. One that gives no PoE is taken first.
 */
export function withoutSlowestCopper(ports: Port[]): Port[] {
  const speed = (p: Port) => (p.max_speed_mbps > 0 ? p.max_speed_mbps : Infinity);
  const [port] = ports
    .filter((p) => p.role === 'data' && p.media === 'rj45' && p.poe_direction !== 'in' && !p.combo)
    .sort((a, b) => (speed(a) === speed(b) ? 0 : speed(a) - speed(b)) || Number(!!a.poe_class) - Number(!!b.poe_class));
  return withoutPort(ports, port);
}

/** The fastest link between a gateway and a WAN switch by a port of the same kind on each, leaving out the port each has for something else. */
export function wanLink(
  gateway: Pick<DerivedLine, 'derived'>,
  wan: Pick<DerivedLine, 'derived'>,
): { mbps: number; media: string } | null {
  const open = (l: Pick<DerivedLine, 'derived'>) =>
    withoutSlowestCopper(l.derived?.ports ?? []).filter((p) => p.role === 'data' && p.max_speed_mbps > 0);
  const kind = (media: string) => (media.startsWith('sfp') ? 'sfp' : media);
  const theirs = open(gateway);
  return open(wan)
    .flatMap((p) =>
      theirs
        .filter((g) => kind(g.media) === kind(p.media))
        .map((g) => ({ mbps: Math.min(g.max_speed_mbps, p.max_speed_mbps), media: p.media })),
    )
    .reduce<{ mbps: number; media: string } | null>((a, b) => (a === null || b.mbps > a.mbps ? b : a), null);
}

/** The internet connection as it reaches the gateways: as the plan describes it, or from the WAN switch that splits it between a pair. */
export function internetAtGateways(lines: DerivedLine[], internet: Internet): Internet {
  const pair = shadowPair(lines);
  const wan = lines.find(isWanSwitchLine);
  if (!pair || !wan) {
    return internet;
  }
  const link = wanLink(pair.primary.line, wan);
  return { mbps: internet.mbps, port: link ? (link.media === 'rj45' ? 'rj45' : 'sfp') : undefined };
}

/**
 * The ports of a switch or gateway that the plan can plug things into. The gateways of a pair have one less, for the cable that joins them,
 * and every gateway one less for the internet connection (`wan`), which on a UniFi gateway any port can take. A third-party gateway is
 * described by its LAN ports, so all of those are left.
 */
export function openPorts(
  l: DerivedLine,
  role: 'primary' | 'shadow' | undefined,
  internet: Internet,
): { ports: Port[]; wan: Port | null } {
  const all = l.derived?.ports ?? [];
  const ports = role ? withoutSlowestCopper(all) : all;
  const wan = isGatewayLine(l) && !l.stands ? (wanPort(ports, internet)?.port ?? null) : null;
  return { ports: withoutPort(ports, wan), wan };
}

/** How fast a WAN switch passes the internet connection on, in Mbps: its fastest port. 0 when it isn't known. */
export const wanSpeed = (l: Pick<DerivedLine, 'derived'>): number =>
  Math.max(0, ...(l.derived?.ports ?? []).filter((p) => p.role === 'data').map((p) => p.max_speed_mbps));

/** How a WAN switch takes the internet connection: on any port but the one it is managed by. */
export const wanPortFit = (l: Pick<DerivedLine, 'derived'>, port: IspPort, ispMbps?: number): IspPortFit =>
  ispPortFit(l.derived && { ...l.derived, ports: withoutSlowestCopper(l.derived.ports) }, port, ispMbps);

/** How a plan with no shadow mode pair could have one: another of the gateway that supports it, or other gateways. */
function pairAdvice(lines: DerivedLine[], able: DerivedLine[]): string {
  if (able.length === 1) {
    return ` A second ${name(able[0]!)} would make one.`;
  }
  const gateways = lines.filter(isGatewayLine);
  return able.length === 0 && gateways.length > 0
    ? ` ${gateways.map(name).join(', ')} ${gateways.length === 1 ? "doesn't" : "don't"} support shadow mode, so a pair would have to replace ${gateways.length === 1 ? 'it' : 'them'}.`
    : '';
}

/**
 * Whether the plan's gateways back each other up, and whether there is a WAN switch to split its internet connection between
 * them. `onPrimary` is how many devices are plugged into the pair's primary itself, which a failover cuts off.
 */
export function shadowChecks(
  lines: DerivedLine[],
  onPrimary: number,
  ispMbps?: number,
  ispPort?: IspPort,
): PlanCheck[] {
  const pair = shadowPair(lines);
  const wan = lines.filter(isWanSwitchLine);
  const wanBase = { id: 'net-wan', label: 'WAN switch' };
  const wanNames = wan.map(name).join(', ');
  if (!pair) {
    const able = lines.filter(canShadow);
    return [
      ...(able.length > 1
        ? [
            {
              id: 'net-shadow',
              label: 'Shadow mode',
              verdict: 'warn' as const,
              text: `${able.map(name).join(' and ')} support shadow mode, but only two of the same model can back each other up, so these are counted as separate gateways.`,
            },
          ]
        : []),
      ...(wan.length > 0
        ? [
            {
              ...wanBase,
              verdict: 'warn' as const,
              text: `${wanNames} ${wan.length === 1 ? 'is' : 'are'} for splitting an internet connection between a shadow mode pair of gateways, and the plan has no such pair.${pairAdvice(lines, able)}`,
            },
          ]
        : []),
    ];
  }
  const model = name(pair.primary.line);
  const shadow: PlanCheck = {
    id: 'net-shadow',
    label: 'Shadow mode',
    verdict: onPrimary > 0 ? 'warn' : 'ok',
    text: `Two ${model} back each other up: one is the gateway, and the other takes over if it fails. A cable between them takes a port on each, and the shadow's other ports mirror the primary's, so they aren't spare.${
      onPrimary > 0
        ? ` ${onPrimary} ${onPrimary === 1 ? 'device is' : 'devices are'} plugged into the primary itself, and would lose ${onPrimary === 1 ? 'its' : 'their'} connection when the shadow takes over. On a switch, which is connected to both, ${onPrimary === 1 ? "it wouldn't" : "they wouldn't"}.`
        : ''
    }`,
  };
  if (wan.length === 0) {
    return [
      shadow,
      {
        ...wanBase,
        verdict: 'warn',
        wanShortfall: true,
        text: 'Both gateways of a shadow mode pair need your internet connection. A WAN switch is recommended to split it between them; without one, you would need a connection for each, or to split it on another switch.',
      },
    ];
  }
  const speed = Math.max(...wan.map(wanSpeed));
  if (ispMbps !== undefined && speed > 0 && speed < ispMbps) {
    return [
      shadow,
      {
        ...wanBase,
        verdict: 'warn',
        text: `${wanNames} ${wan.length === 1 ? 'passes' : 'pass'} on up to ${formatRate(speed)}, slower than your ${formatRate(ispMbps)} connection.`,
      },
    ];
  }
  const best = ispPort && bestFit(wan.map((l) => ({ l, fit: wanPortFit(l, ispPort, ispMbps) })));
  const portText = best ? fitText(name(best.l), best.fit, ispPort, connectionName(ispPort, ispMbps)) : '';
  if (best && best.fit.fit !== 'ok' && best.fit.fit !== 'module') {
    return [shadow, { ...wanBase, verdict: best.fit.fit === 'unknown' ? 'unknown' : 'warn', text: portText }];
  }
  return [
    shadow,
    {
      ...wanBase,
      verdict: 'ok',
      text: `${wanNames} ${wan.length === 1 ? 'splits' : 'split'} your internet connection between the two gateways.${portText && ` ${portText}`}`,
    },
  ];
}
