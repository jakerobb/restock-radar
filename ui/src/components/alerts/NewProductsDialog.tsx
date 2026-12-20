import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { setNewProducts } from '../../api/alerts';
import { useRefreshAlerts, useSubscriber } from '../../hooks/useAlerts';
import { useRegion } from '../../hooks/useRegion';
import { readyThisDevice } from '../../lib/alertsDevice';
import { askPermission, pushSupport } from '../../lib/push';
import { regionName } from '../../lib/region';
import { Dialog } from '../Dialog';
import { Button } from '../ui/Button';
import { Notice } from '../ui/Notice';
import { AddToHomeScreen } from './AddToHomeScreen';
import { RecoveryLink } from './RecoveryLink';
import { alertsErrorMessage, BLOCKED } from './SubscribeDialog';
import { Turnstile } from './Turnstile';

/** What new-product alerts are for, in a few words: "the United States store" or "any store". */
export function newProductsWhere(region: string | null): string {
  return region === null ? 'any store' : `the ${regionName(region)} store`;
}

/** Turning on alerts for new products, or changing which store they're for, on the public site. */
export function NewProductsDialog({ onClose }: { onClose: () => void }) {
  const { id, data } = useSubscriber();
  const refresh = useRefreshAlerts();
  const { region: shown } = useRegion();
  const existing = data?.new_products ?? undefined;
  // The stores offered: the one these alerts are for already, the one the site shows, and any.
  const stores = [...new Set([existing?.region ?? shown, shown])];
  const [region, setRegion] = useState<string | null>(existing ? existing.region : shown);
  const [token, setToken] = useState<string | null>(null);
  const [check, setCheck] = useState(0);
  const [checkError, setCheckError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<'first' | 'again'>();
  const ids = useId();
  const support = pushSupport();
  const needsCheck = id === null;

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      // First, before anything else is awaited: Safari asks for permission only in answer to the click.
      await askPermission();
      const ready = await readyThisDevice(token);
      await setNewProducts(ready, region);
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

  let body: React.ReactNode;
  if (saved) {
    body = (
      <div className="space-y-4">
        <Notice tone="ok">
          {saved === 'first'
            ? `New-product alerts are on. You'll get a notification here when ${newProductsWhere(region)} lists something new.`
            : 'Saved.'}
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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-4"
      >
        <p className="hint">
          You'll get a notification when the store lists a product Restock Radar hasn't seen before. Several found at
          once come as one notification.
        </p>
        <fieldset>
          <legend className="mb-1 font-medium">In</legend>
          {stores.map((r) => (
            <label key={r} className="flex items-center gap-2 py-0.5">
              <input type="radio" name={`${ids}-region`} checked={region === r} onChange={() => setRegion(r)} />
              The {regionName(r)} store
            </label>
          ))}
          <label className="flex items-center gap-2 py-0.5">
            <input type="radio" name={`${ids}-region`} checked={region === null} onChange={() => setRegion(null)} />
            Any store
          </label>
          {region === null && (
            <p className="hint mt-1">A product sold in several stores alerts once, from the first one to list it.</p>
          )}
        </fieldset>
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
        {error && <Notice tone="bad">{error}</Notice>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={busy || (needsCheck && !token)}>
            {busy ? 'Saving…' : existing ? 'Save' : 'Turn on alerts'}
          </Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {needsCheck && !token && !checkError && <span className="hint">Checking you're not a bot…</span>}
        </div>
      </form>
    );
  }
  return (
    <Dialog title="Alerts for new products" onClose={onClose}>
      {body}
    </Dialog>
  );
}
