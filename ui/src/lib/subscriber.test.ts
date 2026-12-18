import {
  idFromHash,
  isSubscriberId,
  newSubscriberId,
  readSubscriberId,
  recoveryLink,
  resetSubscriberId,
  storeSubscriberId,
} from './subscriber';

describe('subscriber IDs', () => {
  it('are 160 random bits as lower-case unpadded base32, as the Worker takes them', () => {
    const a = newSubscriberId();
    expect(a).toMatch(/^[a-z2-7]{32}$/);
    expect(isSubscriberId(a)).toBe(true);
    expect(newSubscriberId()).not.toBe(a);
  });

  it('are kept in browser storage, and a malformed one is ignored', () => {
    expect(readSubscriberId()).toBeNull();
    const id = newSubscriberId();
    storeSubscriberId(id);
    resetSubscriberId();
    expect(readSubscriberId()).toBe(id);
    storeSubscriberId(null);
    expect(localStorage.getItem('restock-radar.subscriber')).toBeNull();
    localStorage.setItem('restock-radar.subscriber', 'not an id');
    resetSubscriberId();
    expect(readSubscriberId()).toBeNull();
  });

  it('travel in a recovery link fragment, never its path or query', () => {
    const id = newSubscriberId();
    const link = recoveryLink(id, 'https://restock-radar.dev');
    expect(link).toBe(`https://restock-radar.dev/alerts#id=${id}`);
    expect(idFromHash(new URL(link).hash)).toBe(id);
    expect(idFromHash('#id=short')).toBeNull();
    expect(idFromHash('')).toBeNull();
  });
});
