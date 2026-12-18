import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { changePlanWatch, DEFAULT_PLAN_EVENTS, deletePlanWatch, watchPlan, type PlanEvents } from '../../api/alerts';
import type { Product } from '../../api/types';
import { useRefreshAlerts, useSubscriber } from '../../hooks/useAlerts';
import { readyThisDevice } from '../../lib/alertsDevice';
import type { PlanLine } from '../../lib/plan';
import { markWatchedHere, unmarkWatchedHere, watchLines } from '../../lib/planWatch';
import { askPermission, pushSupport } from '../../lib/push';
import { Dialog } from '../Dialog';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { AddToHomeScreen } from './AddToHomeScreen';
import { RecoveryLink } from './RecoveryLink';
import { alertsErrorMessage, BLOCKED } from './SubscribeDialog';
import { Turnstile } from './Turnstile';

/** The events a plan watch can choose, in the order they are offered. */
export const PLAN_EVENT_LABELS: [keyof PlanEvents, string][] = [
  ['buyable', 'Everything still to buy is in stock or open for pre-order at once'],
  ['line_back', 'Any item comes back in stock or opens for pre-order'],
  ['line_price_drop', "Any item's price drops"],
];

interface PlanWatchDialogProps {
  /** The plan, as this device keeps it: its id is the watch's key. */
  plan: { id: string; name: string; lines: readonly PlanLine[] };
  products: ReadonlyMap<string, Product>;
  onClose: () => void;
}

/** Choosing what to be alerted about for a whole plan, and turning it on, on the public site. */
export function PlanWatchDialog({ plan, products, onClose }: PlanWatchDialogProps) {
  const { id, data } = useSubscriber();
  const refresh = useRefreshAlerts();
  const existing = data?.plans?.find((w) => w.key === plan.id);
  const [events, setEvents] = useState<PlanEvents>(existing?.events ?? DEFAULT_PLAN_EVENTS);
  const [token, setToken] = useState<string | null>(null);
  const [check, setCheck] = useState(0);
  const [checkError, setCheckError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<'first' | 'again'>();
  const support = pushSupport();
  const needsCheck = id === null;
  const { lines, skipped } = watchLines(plan.lines, products);
  const nothing = !Object.values(events).some(Boolean);

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      // First, before anything else is awaited: Safari asks for permission only in answer to the click.
      await askPermission();
      const ready = await readyThisDevice(token);
      if (existing) {
        await changePlanWatch(ready, existing.id, { events });
      } else {
        await watchPlan(ready, { key: plan.id, name: plan.name, lines, events, paused: false });
      }
      markWatchedHere(plan.id);
      await refresh();
      setSaved(needsCheck ? 'first' : 'again');
    } catch (err) {
      setError(alertsErrorMessage(err));
      if (needsCheck) {
        setToken(null);
        setCheck((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!existing || !id) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await deletePlanWatch(id, existing.id);
      unmarkWatchedHere(plan.id);
      await refresh();
      onClose();
    } catch (err) {
      setError(alertsErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  let body: React.ReactNode;
  if (saved) {
    body = (
      <div className="space-y-4">
        <Notice tone="ok">
          {saved === 'first' ? "This plan is watched. You'll get a notification here when it happens." : 'Saved.'} The
          watch follows the plan as you change it on this device.
        </Notice>
        {saved === 'first' && id && (
          <div className="space-y-2">
            <p>Keep this link to restore your alerts on another device, or if this browser's data is cleared.</p>
            <RecoveryLink id={id} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={onClose}>Done</Button>
          <Link to="/alerts" className="text-accent underline-offset-2 hover:underline">
            See all your alerts
          </Link>
        </div>
      </div>
    );
  } else if (support === 'ios-install') {
    body = <AddToHomeScreen />;
  } else if (support === 'unsupported') {
    body = <Notice tone="warn">This browser can't receive push alerts. Try Chrome, Edge, Firefox or Safari.</Notice>;
  } else if (Notification.permission === 'denied') {
    body = <Notice tone="warn">{BLOCKED}</Notice>;
  } else if (lines.length === 0 && !existing) {
    body = <Notice tone="warn">There's nothing left to buy in this plan, so there's nothing to watch.</Notice>;
  } else {
    body = (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-4"
      >
        <p className="text-sm text-muted">
          Watches the {lines.length === 1 ? 'item' : `${lines.length} items`} still to buy, exactly as they are in the
          plan. What you own already is left out.
        </p>
        {skipped > 0 && (
          <Notice tone="warn">
            {skipped === 1 ? "1 line isn't" : `${skipped} lines aren't`} tracked by Restock Radar, so the watch leaves{' '}
            {skipped === 1 ? 'it' : 'them'} out.
          </Notice>
        )}
        {existing?.paused && <p className="text-sm text-muted">This watch is paused. Resume it on the Alerts page.</p>}
        <fieldset>
          <legend className="mb-1 font-medium">Alert me when</legend>
          {PLAN_EVENT_LABELS.map(([key, label]) => (
            <label key={key} className="flex items-center gap-2 py-0.5">
              <input
                type="checkbox"
                checked={events[key]}
                onChange={(e) => setEvents({ ...events, [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {needsCheck && <Turnstile key={check} onToken={setToken} onError={setCheckError} />}
        {checkError && <Notice tone="bad">{checkError}. Reload the page and try again.</Notice>}
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy || nothing || (needsCheck && !token)}>
            {busy ? 'Saving…' : existing ? 'Save' : 'Watch this plan'}
          </Button>
          {existing && (
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void remove()}>
              Stop watching
            </Button>
          )}
          {needsCheck && !token && !checkError && (
            <span className="text-sm text-muted">Checking you're not a bot…</span>
          )}
        </div>
      </form>
    );
  }
  return (
    <Dialog title={`Alerts for ${plan.name}`} onClose={onClose}>
      {body}
    </Dialog>
  );
}

/** The plan page's way in to alerts for the whole plan, saying whether it is watched. */
export function PlanWatchButton(props: Omit<PlanWatchDialogProps, 'onClose'>) {
  const [open, setOpen] = useState(false);
  const watch = useSubscriber().data?.plans?.find((w) => w.key === props.plan.id);
  return (
    <>
      <Button
        variant="secondary"
        className="inline-flex items-center gap-1.5 py-1 text-sm"
        onClick={() => setOpen(true)}
      >
        <span aria-hidden>🔔</span>
        {watch ? (watch.paused ? 'Watching (paused)' : 'Watching') : 'Watch this plan'}
      </Button>
      {open && <PlanWatchDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
