// ipBucket is the part of a client address the registration limit counts by:
// the whole IPv4 address, or an IPv6 address's /64, since one connection
// usually has a whole /64 to pick from.
export function ipBucket(ip: string): string {
  if (!ip.includes(':')) {
    return ip;
  }
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped?.[1]) {
    return mapped[1];
  }
  const [head = '', tail = ''] = ip.split('::', 2);
  const h = head === '' ? [] : head.split(':');
  const t = ip.includes('::') && tail !== '' ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return (
    groups
      .slice(0, 4)
      .map((g) => (parseInt(g, 16) || 0).toString(16))
      .join(':') + '::/64'
  );
}
