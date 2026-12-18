import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AlertsError, getSubscriber } from '../api/alerts';
import { forgetThisDevice } from '../lib/alertsDevice';
import { devicePushSubscription, pushSupport } from '../lib/push';
import { onSubscriberIdChange, readSubscriberId } from '../lib/subscriber';

/** The subscriber ID kept on this device, or null. */
export function useSubscriberId(): string | null {
  return useSyncExternalStore(onSubscriberIdChange, readSubscriberId);
}

/** What the subscriber service holds for this device's ID: its subscriptions and devices. An ID it no longer knows is forgotten. */
export function useSubscriber() {
  const id = useSubscriberId();
  const query = useQuery({
    queryKey: ['subscriber', id],
    queryFn: () => getSubscriber(id!),
    enabled: id !== null,
    retry: (n, err) => !(err instanceof AlertsError && err.status >= 400 && err.status < 500) && n < 1,
  });
  const unknown = query.error instanceof AlertsError && query.error.code === 'unknown_id';
  useEffect(() => {
    if (unknown) {
      void forgetThisDevice();
    }
  }, [unknown]);
  return { id, ...query };
}

/** This device's push endpoint, which is how its entry among an ID's devices is found; null when it has none. */
export function useThisDeviceEndpoint() {
  return useQuery({
    queryKey: ['push-endpoint'],
    queryFn: async () => (await devicePushSubscription(false))?.endpoint ?? null,
    enabled: pushSupport() === 'ok',
    staleTime: Infinity,
  });
}

/** Reads the ID's subscriptions and this device's push subscription again, after a change. */
export function useRefreshAlerts(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['subscriber'] }),
      client.invalidateQueries({ queryKey: ['push-endpoint'] }),
    ]);
  }, [client]);
}
