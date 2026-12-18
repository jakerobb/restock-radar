import { groupAttached, listTitles, type Attachable } from './attached';

const item = (ref: string, adds: string[] = [], title = ref): Attachable => ({ key: `${ref}:X`, ref, title, adds });
const order = (items: Attachable[]) =>
  groupAttached(items).map((p) => (p.for.length ? `${p.item.ref} (for ${p.for.join(', ')})` : p.item.ref));

describe('grouping lines under the line they belong to', () => {
  it('puts a line directly under its item, keeping the rest in order', () => {
    expect(order([item('nvr', ['hdd-8', 'hdd-16']), item('ap'), item('sw'), item('hdd-16')])).toEqual([
      'nvr',
      'hdd-16 (for nvr)',
      'ap',
      'sw',
    ]);
  });
  it('puts a line serving several under the first of them, naming them all', () => {
    expect(
      order([item('ap'), item('flex', ['adapter'], 'Flex'), item('ultra', ['adapter'], 'Ultra'), item('adapter')]),
    ).toEqual(['ap', 'flex', 'adapter (for Flex, Ultra)', 'ultra']);
  });
  it('names a title once when two lines of the same product share it', () => {
    const a = { ...item('nvr', ['hdd'], 'UNVR'), key: 'nvr:A' };
    const b = { ...item('nvr', ['hdd'], 'UNVR'), key: 'nvr:B' };
    expect(groupAttached([a, b, item('hdd')]).map((p) => [p.item.key, p.for])).toEqual([
      ['nvr:A', []],
      ['hdd:X', ['UNVR']],
      ['nvr:B', []],
    ]);
  });
  it('keeps the order of several lines under one item', () => {
    expect(order([item('ssd-1'), item('gw', ['ssd-2', 'ssd-1', 'adapter']), item('adapter')])).toEqual([
      'gw',
      'ssd-1 (for gw)',
      'adapter (for gw)',
    ]);
  });
  it('leaves at the top level two lines that each list the other, and a line others belong to', () => {
    expect(order([item('a', ['b']), item('b', ['a'])])).toEqual(['a', 'b']);
    expect(order([item('ups', ['pdu']), item('pdu', ['x']), item('x')])).toEqual(['ups', 'pdu', 'x (for pdu)']);
  });
  it('does not attach a line to itself', () => {
    expect(order([item('a', ['a'])])).toEqual(['a']);
  });
});

describe('listing titles', () => {
  it('joins one, two or more', () => {
    expect(listTitles(['UNVR'])).toBe('UNVR');
    expect(listTitles(['UNVR', 'UNAS Pro'])).toBe('UNVR and UNAS Pro');
    expect(listTitles(['A', 'B', 'C'])).toBe('A, B and C');
  });
});
