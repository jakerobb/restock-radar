import { addTarget, AlertsError, deleteTarget, register } from '../api/alerts';
import { devicePushSubscription, pushSupport } from './push';
import { newSubscriberId, readSubscriberId, storeSubscriberId } from './subscriber';

/**
 * Gets this device ready to be sent alerts: an ID (made and registered with the Turnstile token when it has none yet)
 * and its push subscription added to it. Answers the ID. Notifications must be allowed first (askPermission).
 */
export async function readyThisDevice(turnstile: string | null): Promise<string> {
  let id = readSubscriberId();
  if (!id) {
    if (!turnstile) {
      throw new Error("Cloudflare's check hasn't finished yet.");
    }
    const fresh = newSubscriberId();
    await register(fresh, turnstile);
    storeSubscriberId(fresh);
    id = fresh;
  }
  const sub = await devicePushSubscription(true);
  if (!sub) {
    throw new Error("This browser can't receive push alerts.");
  }
  await addTarget(id, sub.toJSON());
  return id;
}

/**
 * Run once a page load: adds this device's push subscription to its ID again, so the service has it after the
 * browser renewed it, or after it was removed as gone. A device removed on purpose has no subscription left, so it
 * stays removed. An ID the service no longer knows (deleted on another device, or expired) is forgotten.
 */
export async function syncThisDevice(): Promise<void> {
  const id = readSubscriberId();
  if (!id || pushSupport() !== 'ok' || Notification.permission !== 'granted') {
    return;
  }
  const sub = await devicePushSubscription(false);
  if (!sub) {
    return;
  }
  try {
    await addTarget(id, sub.toJSON());
  } catch (err) {
    if (err instanceof AlertsError && err.code === 'unknown_id') {
      storeSubscriberId(null);
      await sub.unsubscribe();
    }
  }
}

/** Stops sending to this device: removes its target from the ID and its push subscription from the browser. */
export async function stopThisDevice(id: string, targetId: string | undefined): Promise<void> {
  if (targetId) {
    await deleteTarget(id, targetId);
  }
  const sub = await devicePushSubscription(false);
  await sub?.unsubscribe();
}

/** Forgets the ID here, after it was deleted, and stops the push subscription that went with it. */
export async function forgetThisDevice(): Promise<void> {
  storeSubscriberId(null);
  const sub = await devicePushSubscription(false).catch(() => null);
  await sub?.unsubscribe();
}
