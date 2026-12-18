/**
 * Web push on this device: whether the browser can do it, the service worker (pwa/sw.js) that shows the alerts, and
 * the push subscription the home server sends them to.
 */

/**
 * The home server's VAPID public key (its private half is the server's push.vapid_private_key; the server logs this at
 * start). A push subscription made with another key can't receive the server's pushes, so it is replaced.
 */
export const VAPID_PUBLIC_KEY =
  'BAo8FZ2Hi1aL7TWG1Db5n4I8jGqbZaMo24MJBjChfF2iqpJDuNWX768PBnIw2q75JNYEAFB6w4QslL2NIqJ97Q0';

/**
 * - `ok`: it can subscribe here.
 * - `ios-install`: iOS, in Safari rather than from the home screen, where web push isn't offered until the site is added there.
 * - `unsupported`: no web push in this browser.
 */
export type PushSupport = 'ok' | 'ios-install' | 'unsupported';

export function isIOS(): boolean {
  // iPadOS reports itself as a Mac, but no Mac has a touch screen.
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  );
}

/** Whether the site is running as an installed app (from the home screen) rather than in a browser tab. */
export function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

export function pushSupport(): PushSupport {
  if (isIOS() && !isStandalone()) {
    return 'ios-install';
  }
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window ? 'ok' : 'unsupported';
}

/** Registers the service worker; on the public site only, where it is published at /sw.js. */
export function registerServiceWorker(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) {
    return Promise.resolve(undefined);
  }
  return navigator.serviceWorker.register('/sw.js').catch((err: unknown) => {
    console.warn("Couldn't register the service worker", err);
    return undefined;
  });
}

/** Notifications are blocked or dismissed: there's nothing to send to until the visitor allows them. */
export class PushDenied extends Error {
  constructor(readonly permission: NotificationPermission) {
    super(permission === 'denied' ? 'Notifications are blocked for this site.' : "Notifications weren't allowed.");
    this.name = 'PushDenied';
  }
}

/**
 * Asks to show notifications, if that isn't settled. Call it first thing in a click handler: Safari asks only in
 * answer to a click, and not once anything else has been awaited.
 */
export async function askPermission(): Promise<void> {
  const p = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
  if (p !== 'granted') {
    throw new PushDenied(p);
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function sameKey(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) {
    return false;
  }
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  return (await navigator.serviceWorker.getRegistration('/')) ?? (await registerServiceWorker());
}

/**
 * This device's push subscription for the home server's key: the one it has, or, with create, a new one (which needs
 * notifications allowed first: askPermission). Null when there is none and create is false, or the browser can't.
 */
export async function devicePushSubscription(create: boolean): Promise<PushSubscription | null> {
  if (pushSupport() !== 'ok') {
    return null;
  }
  const reg = await registration();
  if (!reg) {
    throw new Error("This browser wouldn't start the site's service worker.");
  }
  const key = keyBytes(VAPID_PUBLIC_KEY);
  const sub = await reg.pushManager.getSubscription();
  // One made for another key (before the server's key changed) is made again: notifications are allowed already.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) {
    await sub.unsubscribe();
  } else if (sub || !create) {
    return sub;
  }
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

/** Which browser's push service an endpoint is, to tell devices apart in a list. */
export function pushServiceName(endpoint: string): string {
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return 'Unknown browser';
  }
  if (host === 'fcm.googleapis.com') {
    return 'Chrome or Android';
  }
  if (host.endsWith('.mozilla.com')) {
    return 'Firefox';
  }
  if (host.endsWith('push.apple.com')) {
    return 'Safari or an Apple device';
  }
  if (host.endsWith('.notify.windows.com')) {
    return 'Edge or Windows';
  }
  return host;
}
