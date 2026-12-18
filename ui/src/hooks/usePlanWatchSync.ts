import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { deletePlanWatch, watchPlan } from '../api/alerts';
import { useProducts } from '../api/queries';
import { getPlans, subscribePlan } from '../lib/planStore';
import { unmarkWatchedHere, watchedHere, watchSteps } from '../lib/planWatch';
import { useRefreshAlerts, useSubscriber } from './useAlerts';

/** How long a plan must stay unchanged before its watch is sent again, so a run of edits is one call. */
export const WATCH_SYNC_DELAY_MS = 2000;

/**
 * Keeps the subscriber's plan watches in step with the plans on this device (see lib/planWatch.ts), for as long as the
 * app is open. Mounted once, on the public site.
 */
export function usePlanWatchSync(): void {
  const { id, data } = useSubscriber();
  const { data: productData } = useProducts();
  const plans = useSyncExternalStore(subscribePlan, getPlans);
  const refresh = useRefreshAlerts();
  const products = useMemo(
    () => new Map((productData?.products ?? []).map((p) => [`${p.region}/${p.slug}`, p])),
    [productData?.products],
  );
  const watches = data?.plans;

  useEffect(() => {
    // Lines are named by product id, so nothing is judged before the catalog is here.
    if (!id || !watches || watches.length === 0 || products.size === 0) {
      return;
    }
    const steps = watchSteps(watches, plans, products, watchedHere());
    if (steps.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      void (async () => {
        let changed = false;
        for (const step of steps) {
          try {
            if (step.kind === 'delete') {
              await deletePlanWatch(id, step.watch.id);
              unmarkWatchedHere(step.watch.key);
            } else {
              const { key, events, paused } = step.watch;
              await watchPlan(id, { key, name: step.name, lines: step.lines, events, paused });
            }
            changed = true;
          } catch {
            // Tried again the next time the plans or the watches change, or the app opens. Reading the watches again
            // only after a success keeps a refusal from being retried over and over.
          }
        }
        if (changed) {
          await refresh();
        }
      })();
    }, WATCH_SYNC_DELAY_MS);
    return () => clearTimeout(timer);
  }, [id, watches, plans, products, refresh]);
}
