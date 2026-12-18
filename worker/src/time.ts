export const DAY = 86400;

export function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}
