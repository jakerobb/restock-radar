import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import {
  addSubscription,
  AlertsError,
  DEFAULT_EVENTS,
  deleteSubscription,
  type AlertEvents,
  type AlertSubscription,
  type PriceDropMin,
} from '../../api/alerts';
import type { Product } from '../../api/types';
import { useRefreshAlerts, useSubscriber, useSubscriberId } from '../../hooks/useAlerts';
import { readyThisDevice } from '../../lib/alertsDevice';
import { formatPrice, minorPerUnit } from '../../lib/format';
import { askPermission, PushDenied, pushSupport } from '../../lib/push';
import { regionName } from '../../lib/region';
import { variantName } from '../../lib/status';
import { Dialog } from '../Dialog';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { AddToHomeScreen } from './AddToHomeScreen';
import { RecoveryLink } from './RecoveryLink';
import { Turnstile } from './Turnstile';

/** The events a subscription can choose, in the order they are offered. */
export const EVENT_LABELS: [keyof AlertEvents, string][] = [
  ['restock', 'Back in stock or open for pre-order'],
  ['price_drop', 'Price drops'],
  ['sold_out', 'Sold out or pre-orders full'],
  ['other_status', 'Other stock changes (coming soon and the like)'],
  ['date_change', 'Restock or pre-order launch date set or moved'],
  ['price_increase', 'Price increases'],
];

export const BLOCKED = `Notifications are blocked for this site. Allow them in your browser's settings for ${window.location.host}, then try again.`;

/** What a refusal means for somebody subscribing, in words they can act on. */
export function alertsErrorMessage(err: unknown): string {
  if (err instanceof PushDenied) {
    return err.permission === 'denied' ? BLOCKED : "Notifications weren't allowed, so alerts can't be sent here.";
  }
  // What pushManager.subscribe throws: the browser or its push service said no.
  if (err instanceof DOMException && err.name === 'NotAllowedError') {
    return "This browser wouldn't let the site send it push alerts. Check its notification settings for this site.";
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return "This browser's push service isn't available, so it can't receive alerts.";
  }
  if (err instanceof AlertsError) {
    switch (err.code) {
      case 'subscription_limit':
        return 'You have as many alerts as one ID can hold. Remove some on the Alerts page first.';
      case 'plan_limit':
        return 'You watch as many plans as one ID can. Stop watching one on the Alerts page first.';
      case 'target_limit':
        return 'Your alerts already go to as many devices as they can. Remove one on the Alerts page first.';
      case 'too_many_registrations':
        return 'Too many people on your network signed up for alerts in the last hour. Try again later.';
      case 'turnstile_failed':
        return "Cloudflare's check didn't pass. Try again.";
    }
    return err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

type MinKind = 'any' | 'percent' | 'below';

/** The events and price-drop minimum of one subscription, as a form. */
function Settings({
  product,
  sku,
  region,
  existing,
  needsCheck,
  onSaved,
}: {
  product: Product;
  sku: string | null;
  region: string | null;
  existing: AlertSubscription | undefined;
  /** This device has no ID yet, so Turnstile has to pass before it can register one. */
  needsCheck: boolean;
  onSaved: (first: boolean) => void;
}) {
  const refresh = useRefreshAlerts();
  const id = useSubscriberId();
  const [events, setEvents] = useState<AlertEvents>({ ...DEFAULT_EVENTS, ...existing?.events });
  const min = existing?.price_drop_min ?? null;
  const [minKind, setMinKind] = useState<MinKind>(min === null ? 'any' : 'percent' in min ? 'percent' : 'below');
  const currency = (product.variants.find((v) => v.sku === sku) ?? product.variants[0])?.currency ?? '';
  const per = minorPerUnit(currency);
  const [percent, setPercent] = useState(min && 'percent' in min ? String(min.percent) : '10');
  const [below, setBelow] = useState(min && 'below' in min ? String(min.below / per) : '');
  const [token, setToken] = useState<string | null>(null);
  // A token is good for one try: after a failed one, the widget is made again for a new one.
  const [check, setCheck] = useState(0);
  const [checkError, setCheckError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ids = useId();

  // A price limit is in one store's currency, so it needs a region.
  const kind = minKind === 'below' && region === null ? 'any' : minKind;
  let priceDropMin: PriceDropMin = null;
  let invalid: string | undefined;
  if (events.price_drop && kind === 'percent') {
    const n = Number(percent);
    if (!(n > 0 && n <= 100)) {
      invalid = 'The percentage must be over 0 and at most 100.';
    }
    priceDropMin = { percent: n };
  } else if (events.price_drop && kind === 'below') {
    const n = Math.round(Number(below) * per);
    if (!(n > 0) || !Number.isSafeInteger(n)) {
      invalid = 'Enter the price to alert at.';
    }
    priceDropMin = { below: n };
  }
  const nothing = !Object.values(events).some(Boolean);

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      // First, before anything else is awaited: Safari asks for permission only in answer to the click.
      await askPermission();
      const first = needsCheck;
      const ready = await readyThisDevice(token);
      await addSubscription(ready, {
        product: product.id,
        sku,
        region,
        events,
        price_drop_min: priceDropMin,
        paused: existing?.paused ?? false,
      });
      await refresh();
      onSaved(first);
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
    if (!existing) {
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      if (id) {
        await deleteSubscription(id, existing.id);
      }
      await refresh();
    } catch (err) {
      setError(alertsErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      className="space-y-4"
    >
      <fieldset>
        <legend className="mb-1 font-medium">Alert me when</legend>
        {EVENT_LABELS.map(([key, label]) => (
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
      {events.price_drop && (
        <fieldset>
          <legend className="mb-1 font-medium">Which price drops</legend>
          <label className="flex items-center gap-2 py-0.5">
            <input type="radio" name={`${ids}-min`} checked={kind === 'any'} onChange={() => setMinKind('any')} />
            Any drop
          </label>
          <label className="flex flex-wrap items-center gap-2 py-0.5">
            <input
              type="radio"
              name={`${ids}-min`}
              checked={kind === 'percent'}
              onChange={() => setMinKind('percent')}
            />
            At least
            <input
              type="number"
              min="1"
              max="100"
              inputMode="decimal"
              aria-label="Smallest drop, in percent"
              value={percent}
              onFocus={() => setMinKind('percent')}
              onChange={(e) => setPercent(e.target.value)}
              className="w-20 rounded-lg border border-line bg-canvas px-2 py-1"
            />
            %
          </label>
          {region !== null && (
            <label className="flex flex-wrap items-center gap-2 py-0.5">
              <input type="radio" name={`${ids}-min`} checked={kind === 'below'} onChange={() => setMinKind('below')} />
              To
              <input
                type="number"
                min="0"
                step={per === 1 ? '1' : '0.01'}
                inputMode="decimal"
                aria-label={`Price, in ${currency}`}
                value={below}
                onFocus={() => setMinKind('below')}
                onChange={(e) => setBelow(e.target.value)}
                className="w-28 rounded-lg border border-line bg-canvas px-2 py-1"
              />
              {currency} or less
            </label>
          )}
        </fieldset>
      )}
      {needsCheck && <Turnstile key={check} onToken={setToken} onError={setCheckError} />}
      {needsCheck && (
        <p className="hint">
          No account, name or email address.{' '}
          <a href="/about/privacy" target="_blank" className="text-accent underline-offset-2 hover:underline">
            What alerts store
          </a>
        </p>
      )}
      {checkError && <Notice tone="bad">{checkError}. Reload the page and try again.</Notice>}
      {invalid && <p className="text-sm text-bad">{invalid}</p>}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={busy || nothing || invalid !== undefined || (needsCheck && !token)}>
          {busy ? 'Saving…' : existing ? 'Save' : 'Turn on alerts'}
        </Button>
        {existing && (
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void remove()}>
            Remove this alert
          </Button>
        )}
        {needsCheck && !token && !checkError && <span className="hint">Checking you're not a bot…</span>}
      </div>
    </form>
  );
}

interface SubscribeDialogProps {
  product: Product;
  /** What the dialog starts on, for changing a subscription: a variant's SKU, and whether it is for any store. */
  sku?: string | null;
  anyRegion?: boolean;
  onClose: () => void;
}

/** Choosing what to be alerted about for a product, and turning it on, on the public site. */
export function SubscribeDialog({ product, onClose, ...start }: SubscribeDialogProps) {
  const { id, data } = useSubscriber();
  const [sku, setSku] = useState<string | null>(start.sku ?? null);
  const [anyRegion, setAnyRegion] = useState(start.anyRegion ?? false);
  const [saved, setSaved] = useState<'first' | 'again'>();
  const ids = useId();
  const support = pushSupport();
  const region = anyRegion ? null : product.region;
  const existing = data?.subscriptions.find((s) => s.product === product.id && s.sku === sku && s.region === region);

  let body: React.ReactNode;
  if (saved) {
    body = (
      <div className="space-y-4">
        <Notice tone="ok">
          {saved === 'first' ? "Alerts are on. You'll get a notification here when it happens." : 'Saved.'}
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
  } else {
    body = (
      <div className="space-y-4">
        {product.variants.length > 1 && (
          <label className="block">
            <span className="mb-1 block font-medium">For</span>
            <select
              value={sku ?? ''}
              onChange={(e) => setSku(e.target.value || null)}
              className="select-chevron w-full rounded-lg border border-line bg-canvas px-3 py-2 pr-7"
            >
              <option value="">Any of its {product.variants.length} variants</option>
              {product.variants.map((v) => {
                const n = variantName(v);
                return (
                  <option key={v.sku} value={v.sku}>
                    {n.title}
                    {n.sku ? ` (${n.sku})` : ''} ·{' '}
                    {formatPrice(v.price_with_surcharges_cents ?? v.price_cents, v.currency)}
                  </option>
                );
              })}
            </select>
          </label>
        )}
        <fieldset>
          <legend className="mb-1 font-medium">In</legend>
          <label className="flex items-center gap-2 py-0.5">
            <input type="radio" name={`${ids}-region`} checked={!anyRegion} onChange={() => setAnyRegion(false)} />
            The {regionName(product.region)} store
          </label>
          <label className="flex items-center gap-2 py-0.5">
            <input type="radio" name={`${ids}-region`} checked={anyRegion} onChange={() => setAnyRegion(true)} />
            Any store
          </label>
        </fieldset>
        {existing && (
          <p className="hint">
            You have this alert already{existing.paused ? ', paused' : ''}. Change it here, or remove it.
          </p>
        )}
        <Settings
          key={`${sku}|${region}|${existing?.id ?? ''}`}
          product={product}
          sku={sku}
          region={region}
          existing={existing}
          needsCheck={id === null}
          onSaved={(first) => setSaved(first ? 'first' : 'again')}
        />
      </div>
    );
  }
  return (
    <Dialog title={`Alerts for ${product.title}`} onClose={onClose}>
      {body}
    </Dialog>
  );
}
