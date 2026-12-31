import type { Derived, Port } from '../api/types';
import { speedLabel } from './devices';
import { POE_CLASSES } from './requirements';

/** The kinds of port an internet connection can need: copper (most modems), or an SFP cage for a fiber module. */
export const ISP_PORTS = ['rj45', 'sfp'] as const;
export type IspPort = (typeof ISP_PORTS)[number];
export const ISP_PORT_NAME: Record<IspPort, string> = { rj45: 'RJ45', sfp: 'SFP' };

/** The fastest copper module there is for an SFP-style cage, in Mbps. */
const COPPER_MODULE_MBPS = 10_000;
/** The fastest SFP-style cage; anything faster is a QSFP one, which only a connection that fast would use. */
const SFP_MBPS = 25_000;

/** How well a gateway (or a WAN switch) can take the internet connection. */
export interface IspPortFit {
  /**
   * 'ok' when it has a port for it, 'module' when it takes copper only with an RJ45 module in an SFP-style cage, 'slow' when its
   * ports of the kind are slower than the connection, 'none' when it has none, and 'unknown' when its ports aren't known.
   */
  fit: 'ok' | 'module' | 'slow' | 'none' | 'unknown';
  /** The port that is about, as "10 GbE SFP+"; empty for 'none' and 'unknown'. */
  port: string;
}

/** Whether a fit is as good as a port of the right kind: a module is a small thing to add. */
export const takesConnection = (f: IspPortFit | null): boolean => f === null || f.fit === 'ok' || f.fit === 'module';

/** What a plan says about its internet connection: how fast it is, and the kind of port it comes in on. */
export interface Internet {
  mbps?: number;
  port?: IspPort;
}

const isCage = (p: Port) => /^q?sfp/.test(p.media);
/** "10 GbE SFP+": a port, by speed and kind. */
export const labelOf = (p: Port) => `${speedLabel(p.max_speed_mbps)} ${p.media.toUpperCase()}`;
/** An unknown speed never causes a complaint, but ranks below every known one when ports are compared. */
const speedOf = (p: Port) => (p.max_speed_mbps > 0 ? p.max_speed_mbps : Infinity);
/** The ports an internet connection can go in. */
const usablePorts = (ports: Port[]) => ports.filter((p) => p.role === 'data' && p.poe_direction !== 'in');
const poeOf = (p: Port) => (p.poe_class === '' ? 0 : POE_CLASSES.findIndex((c) => c === p.poe_class) + 1);

/** The fastest port an internet connection could go in, of any kind. Null when a product's ports, or how fast they all are, aren't known. */
export function fastestPort(d: Pick<Derived, 'ports' | 'known'> | null): Port | null {
  const ports = d?.known.ports ? usablePorts(d.ports) : [];
  return ports.length === 0 || ports.some((p) => p.max_speed_mbps <= 0)
    ? null
    : ports.reduce((a, b) => (b.max_speed_mbps > a.max_speed_mbps ? b : a));
}

/**
 * The port the internet connection takes, and how well it suits. Any port of a UniFi gateway can be the internet port, so it is the one that
 * leaves the most for everything else: of the right kind and fast enough, not a PoE port where there is a choice, then the slowest that does.
 * With no speed given any is fast enough, and with no kind given it is copper where there is some, as a guess shouldn't cost a device a fast port.
 * When none suits it still takes one: the fastest of its kind (of any kind, with none given), or one of the other kind through a media converter.
 * Null when there is no port at all.
 */
export function wanPort(
  ports: Port[],
  { mbps, port: want }: Internet,
): { port: Port; fit: 'ok' | 'module' | 'slow' | 'none' } | null {
  const usable = usablePorts(ports);
  const enough = (p: Port) => speedOf(p) >= (mbps ?? 0);
  const pick = (ps: Port[]): Port | undefined => {
    const rank = (p: Port) => Math.max(1, p.max_speed_mbps);
    const key = (p: Port) => [
      ...(enough(p) ? [0, Number(poeOf(p) > 0), rank(p)] : [1, 0, -rank(p)]),
      poeOf(p),
      Number(!!p.combo),
    ];
    return [...ps].sort((a, b) => {
      const kb = key(b);
      return key(a).reduce((d, x, i) => d || x - kb[i]!, 0);
    })[0];
  };
  const copper = pick(usable.filter((p) => p.media === 'rj45'));
  const cage = pick(usable.filter((p) => isCage(p) && (p.media.startsWith('sfp') || (mbps ?? 0) > SFP_MBPS)));
  if (want === undefined) {
    const either = [copper, cage].filter((p) => p !== undefined);
    const port = either.find(enough) ?? either.sort((a, b) => speedOf(b) - speedOf(a))[0];
    return port ? { port, fit: 'ok' } : null;
  }
  const [same, other] = want === 'sfp' ? [cage, copper] : [copper, cage];
  if (same && enough(same)) {
    return { port: same, fit: 'ok' };
  }
  if (want === 'rj45' && cage && enough(cage) && COPPER_MODULE_MBPS >= (mbps ?? 0)) {
    return { port: cage, fit: 'module' };
  }
  return same ? { port: same, fit: 'slow' } : other ? { port: other, fit: 'none' } : null;
}

/** Ports with one of `port` taken: for a combo position, the other half of it too. */
export function withoutPort(ports: Port[], port: Port | null | undefined): Port[] {
  const twin = port?.combo ? ports.find((p) => p.combo && isCage(p) !== isCage(port)) : undefined;
  return ports.flatMap((p) => (p !== port && p !== twin ? [p] : p.count > 1 ? [{ ...p, count: p.count - 1 }] : []));
}

/** How a product takes an internet connection that comes in on `want`, at `ispMbps` when that is given: on the port `wanPort` picks. */
export function ispPortFit(d: Pick<Derived, 'ports' | 'known'> | null, want: IspPort, ispMbps?: number): IspPortFit {
  const ports = usablePorts(d?.known.ports ? d.ports : []);
  const at = wanPort(ports, { mbps: ispMbps, port: want });
  if (!d?.known.ports || ports.length === 0 || ports.some((p) => p.max_speed_mbps <= 0)) {
    return { fit: 'unknown', port: '' };
  }
  return at && at.fit !== 'none' ? { fit: at.fit, port: labelOf(at.port) } : { fit: 'none', port: '' };
}

const ORDER: IspPortFit['fit'][] = ['ok', 'module', 'unknown', 'slow', 'none'];
/** The better of several fits; null for none. */
export const bestFit = <T extends { fit: IspPortFit }>(xs: T[]): T | null =>
  xs.reduce<T | null>((a, b) => (a && ORDER.indexOf(a.fit.fit) <= ORDER.indexOf(b.fit.fit) ? a : b), null);

/** What is wrong with a fit, or has to be added, as a sentence about `name` and the `connection` ("2 Gbps RJ45 connection"). */
export function fitText(name: string, f: IspPortFit, want: IspPort, connection: string): string {
  switch (f.fit) {
    case 'ok':
      return `${name} has a ${f.port} port for your ${connection}.`;
    case 'module':
      return `${name} can take your ${connection} on a ${f.port} port, with an RJ45 module in it.`;
    case 'slow':
      return `${name}'s ${f.port} port is slower than your ${connection}.`;
    case 'none':
      return `${name} has no ${ISP_PORT_NAME[want]} port for your ${connection}. A media converter could join them, which isn't checked.`;
    case 'unknown':
      return `Can't tell whether ${name} has a port for your ${connection}: its ports aren't known.`;
  }
}
