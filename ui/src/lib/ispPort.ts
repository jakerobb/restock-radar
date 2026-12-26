import type { Derived, Port } from '../api/types';
import { speedLabel } from './devices';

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

const isCage = (p: Port) => /^q?sfp/.test(p.media);
const labelOf = (p: Port) => `${speedLabel(p.max_speed_mbps)} ${p.media.toUpperCase()}`;
const fastest = (ports: Port[]) =>
  ports.reduce<Port | null>((a, b) => (a === null || b.max_speed_mbps > a.max_speed_mbps ? b : a), null);

/**
 * How a product takes an internet connection that comes in on `want`, at `ispMbps` when that is given. The store doesn't say
 * which ports can be the internet port (on most gateways any can), so the fastest of the kind is taken to be one.
 */
export function ispPortFit(d: Pick<Derived, 'ports' | 'known'> | null, want: IspPort, ispMbps = 0): IspPortFit {
  const ports = (d?.known.ports ? d.ports : []).filter((p) => p.role === 'data' && p.poe_direction !== 'in');
  if (ports.length === 0 || ports.some((p) => p.max_speed_mbps <= 0)) {
    return { fit: 'unknown', port: '' };
  }
  const cage = fastest(ports.filter((p) => isCage(p) && (p.media.startsWith('sfp') || ispMbps > SFP_MBPS)));
  const same = want === 'sfp' ? cage : fastest(ports.filter((p) => p.media === 'rj45'));
  if (same && same.max_speed_mbps >= ispMbps) {
    return { fit: 'ok', port: labelOf(same) };
  }
  if (want === 'rj45' && cage && Math.min(cage.max_speed_mbps, COPPER_MODULE_MBPS) >= ispMbps) {
    return { fit: 'module', port: labelOf(cage) };
  }
  return same ? { fit: 'slow', port: labelOf(same) } : { fit: 'none', port: '' };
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
