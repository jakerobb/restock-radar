import { fastestPort, wanPort } from './ispPort';
import { port } from '../test/fixtures';

const known = { ports: true, poe: true, radios: true, rack: true, dims: true };
const copper = (mbps: number) => port({ max_speed_mbps: mbps });
const cage = (mbps: number, media: string) => port({ media, max_speed_mbps: mbps });

describe('the port the internet connection takes, when no kind is given', () => {
  const ports = [copper(2500), copper(10000), cage(10000, 'sfp+'), cage(25000, 'sfp28')];

  it('is the slowest that is fast enough, copper where there is some', () => {
    expect(wanPort(ports, {})?.port).toBe(ports[0]);
    expect(wanPort(ports, { mbps: 5000 })?.port).toBe(ports[1]);
    expect(wanPort(ports, { mbps: 20000 })?.port).toBe(ports[3]);
  });

  it('is the fastest of any kind when none is fast enough', () => {
    expect(wanPort(ports, { mbps: 30000 })?.port).toBe(ports[3]);
    expect(wanPort([copper(10000), cage(1000, 'sfp')], { mbps: 30000 })?.port.media).toBe('rj45');
    // Copper when they are as fast as each other.
    expect(wanPort([cage(10000, 'sfp+'), copper(10000)], { mbps: 30000 })?.port.media).toBe('rj45');
  });
});

describe('the fastest port', () => {
  it('is among those a connection can go in', () => {
    const ports = [copper(1000), cage(10000, 'sfp+'), port({ max_speed_mbps: 25000, role: 'management' })];
    expect(fastestPort({ ports, known })).toBe(ports[1]);
  });

  it("isn't told when the ports, or the speed of any, aren't known", () => {
    expect(fastestPort(null)).toBeNull();
    expect(fastestPort({ ports: [copper(1000)], known: { ...known, ports: false } })).toBeNull();
    expect(fastestPort({ ports: [copper(1000), copper(0)], known })).toBeNull();
  });
});
