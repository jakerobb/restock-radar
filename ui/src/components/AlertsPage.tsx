import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  AlertsError,
  changePlanWatch,
  changeSubscription,
  deleteAllSubscriptions,
  deleteNewProducts,
  deletePlanWatch,
  deleteSubscriber,
  deleteSubscription,
  deleteTarget,
  getSubscriber,
  rotate,
  type AlertSubscription,
  type AlertTarget,
  type NewProductAlerts,
  type PlanWatch,
} from '../api/alerts';
import { useProducts } from '../api/queries';
import type { Product } from '../api/types';
import { useRefreshAlerts, useSubscriber, useThisDeviceEndpoint } from '../hooks/useAlerts';
import { useRegion } from '../hooks/useRegion';
import { forgetThisDevice, readyThisDevice, stopThisDevice } from '../lib/alertsDevice';
import { cn } from '../lib/cn';
import { formatPrice, formatRelative } from '../lib/format';
import { askPermission, pushServiceName, pushSupport } from '../lib/push';
import { regionName } from '../lib/region';
import { variantName } from '../lib/status';
import { getPlans } from '../lib/planStore';
import { unmarkWatchedHere } from '../lib/planWatch';
import { idFromHash, storeSubscriberId } from '../lib/subscriber';
import { AddToHomeScreen } from './alerts/AddToHomeScreen';
import { NewProductsDialog, newProductsWhere } from './alerts/NewProductsDialog';
import { RecoveryLink } from './alerts/RecoveryLink';
import { PLAN_EVENT_LABELS } from './alerts/PlanWatchDialog';
import { alertsErrorMessage, EVENT_LABELS, SubscribeDialog } from './alerts/SubscribeDialog';
import { Dialog } from './Dialog';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Notice } from './ui/Notice';
import { Page, PageMessage } from './ui/Page';

/** Runs one change against the service, with its busy state and error, and reads everything again after it. */
function useAction() {
  const refresh = useRefreshAlerts();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      await refresh();
    } catch (err) {
      setError(alertsErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** The listing a subscription is shown with: its own region's, or, for any region, the one in the picked store if it is sold there. */
function productFor(s: AlertSubscription, products: Product[], chosen: string): Product | undefined {
  const same = products.filter((p) => p.id === s.product);
  return same.find((p) => p.region === (s.region ?? chosen)) ?? same[0];
}

/** What a subscription alerts on, in a few words. */
function describe(s: AlertSubscription, product: Product | undefined): string {
  const parts = EVENT_LABELS.filter(([k]) => s.events[k]).map(([k, label]) => {
    if (k !== 'price_drop' || !s.price_drop_min) {
      return label;
    }
    if ('percent' in s.price_drop_min) {
      return `${label} of at least ${s.price_drop_min.percent}%`;
    }
    const currency = product?.variants[0]?.currency ?? '';
    return `${label} to ${formatPrice(s.price_drop_min.below, currency)} or less`;
  });
  return parts.length ? parts.join(' · ') : 'Nothing';
}

function SubscriptionRow({ id, s, product }: { id: string; s: AlertSubscription; product: Product | undefined }) {
  const { busy, error, run } = useAction();
  const [changing, setChanging] = useState(false);
  const variant = s.sku ? product?.variants.find((v) => v.sku === s.sku) : undefined;
  const what = s.sku ? (variant ? variantName(variant).title : s.sku) : 'Any variant';
  return (
    <li className="py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          {product ? (
            <Link
              to="/p/$region/$slug"
              params={{ region: product.region, slug: product.slug }}
              className="font-medium text-accent underline-offset-2 hover:underline"
            >
              {product.title}
            </Link>
          ) : (
            <span className="font-medium">A product no longer tracked</span>
          )}
          <span className="text-muted">
            {' '}
            · {what} · {s.region ? `${regionName(s.region)} store` : 'any store'}
          </span>
          {s.paused && <span className="ml-2 text-sm text-warn">Paused</span>}
          <p className="hint mt-1">{describe(s, product)}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          {product && (
            <Button variant="secondary" className="px-3 py-1 text-sm" disabled={busy} onClick={() => setChanging(true)}>
              Change
            </Button>
          )}
          <Button
            variant="secondary"
            className="px-3 py-1 text-sm"
            disabled={busy}
            onClick={() => void run(() => changeSubscription(id, s.id, { paused: !s.paused }))}
          >
            {s.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            variant="secondary"
            className="px-3 py-1 text-sm"
            disabled={busy}
            onClick={() => void run(() => deleteSubscription(id, s.id))}
          >
            Remove
          </Button>
        </div>
      </div>
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
      {changing && product && (
        <SubscribeDialog
          product={product}
          sku={s.sku}
          anyRegion={s.region === null}
          onClose={() => setChanging(false)}
        />
      )}
    </li>
  );
}

function Subscriptions({
  id,
  subscriptions,
  limit,
}: {
  id: string;
  subscriptions: AlertSubscription[];
  limit: number;
}) {
  const products = useProducts().data?.products ?? [];
  const { region } = useRegion();
  const { busy, error, run } = useAction();
  const [confirm, setConfirm] = useState(false);
  return (
    <Card
      title="Your alerts"
      titleClassName="text-lg"
      aside={
        <span className="hint">
          {subscriptions.length} of {limit}
        </span>
      }
    >
      {subscriptions.length === 0 ? (
        <p className="mt-2 text-muted">
          None. Open a product and choose Get alerts.{' '}
          <Link to="/catalog" className="text-accent underline-offset-2 hover:underline">
            Catalog
          </Link>
        </p>
      ) : (
        <>
          <ul className="mt-0 divide-y divide-line">
            {subscriptions.map((s) => (
              <SubscriptionRow key={s.id} id={id} s={s} product={productFor(s, products, region)} />
            ))}
          </ul>
          <Button
            variant="secondary"
            className="mt-2 px-3 py-1 text-sm"
            disabled={busy}
            onClick={() => setConfirm(true)}
          >
            Remove all
          </Button>
        </>
      )}
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
      {confirm && (
        <Dialog title="Remove all your alerts?" onClose={() => setConfirm(false)}>
          <p>
            Your plan watches and new-product alerts go too. Your devices and recovery link stay, so you can add alerts
            again.
          </p>
          <div className="mt-4 flex gap-2">
            <Button
              onClick={() => {
                setConfirm(false);
                void run(() => deleteAllSubscriptions(id));
              }}
            >
              Remove all
            </Button>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

function PlanWatchRow({ id, w }: { id: string; w: PlanWatch }) {
  const { busy, error, run } = useAction();
  // A watch's plan is kept on the device it was made on.
  const here = getPlans().some((p) => p.id === w.key);
  const units = w.lines.reduce((n, l) => n + l.qty, 0);
  const events = PLAN_EVENT_LABELS.filter(([k]) => w.events[k]).map(([, label]) => label);
  return (
    <li className="py-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          {here ? (
            <Link
              to="/plan"
              search={{ open: w.key }}
              className="font-medium text-accent underline-offset-2 hover:underline"
            >
              {w.name}
            </Link>
          ) : (
            <span className="font-medium">{w.name}</span>
          )}
          <span className="text-muted">
            {' '}
            · {units === 1 ? '1 item' : `${units} items`} to buy{here ? '' : ' · kept on another device'}
          </span>
          {w.paused && <span className="ml-2 text-sm text-warn">Paused</span>}
          <p className="hint mt-1">{events.length ? events.join(' · ') : 'Nothing'}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="secondary"
            className="px-3 py-1 text-sm"
            disabled={busy}
            onClick={() => void run(() => changePlanWatch(id, w.id, { paused: !w.paused }))}
          >
            {w.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button
            variant="secondary"
            className="px-3 py-1 text-sm"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await deletePlanWatch(id, w.id);
                unmarkWatchedHere(w.key);
              })
            }
          >
            Remove
          </Button>
        </div>
      </div>
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
    </li>
  );
}

function PlanWatches({ id, watches, limit }: { id: string; watches: PlanWatch[]; limit: number | undefined }) {
  return (
    <Card
      title="Plans you watch"
      titleClassName="text-lg"
      aside={
        limit !== undefined && (
          <span className="hint">
            {watches.length} of {limit}
          </span>
        )
      }
    >
      {watches.length === 0 ? (
        <p className="mt-2 text-muted">
          None. Open a plan and choose Watch this plan.{' '}
          <Link to="/plan" className="text-accent underline-offset-2 hover:underline">
            Plan
          </Link>
        </p>
      ) : (
        <ul className="mt-0 divide-y divide-line">
          {watches.map((w) => (
            <PlanWatchRow key={w.id} id={id} w={w} />
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The switch at the top of the Alerts page for new-product alerts. Turning them on asks which store, as Get alerts does. */
function NewProducts({
  id,
  current,
  onChoose,
}: {
  id: string | null;
  current: NewProductAlerts | null;
  /** Opens the dialog, which the page keeps, so that it stays open while turning them on gives this device its ID. */
  onChoose: () => void;
}) {
  const { busy, error, run } = useAction();
  const on = current !== null;
  return (
    <Card
      title="New products"
      titleClassName="text-lg"
      aside={
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Alerts for new products"
          disabled={busy}
          onClick={() => (on && id ? void run(() => deleteNewProducts(id)) : onChoose())}
          className={cn(
            'focus-ring relative inline-flex h-6 w-11 cursor-pointer items-center rounded-full transition-colors',
            'disabled:cursor-not-allowed disabled:opacity-50',
            on ? 'bg-accent' : 'bg-muted',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'inline-block size-5 rounded-full bg-white shadow transition-transform',
              on ? 'translate-x-5.5' : 'translate-x-0.5',
            )}
          />
        </button>
      }
    >
      {on ? (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p>On, for {newProductsWhere(current.region)}.</p>
          <Button variant="secondary" className="px-3 py-1 text-sm" disabled={busy} onClick={onChoose}>
            Change
          </Button>
        </div>
      ) : (
        <p className="mt-2 text-muted">Get a notification when the store lists something new.</p>
      )}
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
    </Card>
  );
}

/** Whether alerts come to this device, and a way to start or stop them. */
function ThisDevice({ id, targets }: { id: string; targets: AlertTarget[] }) {
  const endpoint = useThisDeviceEndpoint().data;
  const { busy, error, run } = useAction();
  const support = pushSupport();
  const mine = targets.find((t) => t.endpoint === endpoint);
  let body: React.ReactNode;
  if (support === 'ios-install') {
    body = <AddToHomeScreen />;
  } else if (support === 'unsupported') {
    body = (
      <p>
        This browser can't receive push alerts. Open your recovery link in Chrome, Edge, Firefox or Safari to get them
        there.
      </p>
    );
  } else if (mine) {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <p>Your alerts come to this device.</p>
        <Button
          variant="secondary"
          className="px-3 py-1 text-sm"
          disabled={busy}
          onClick={() => void run(() => stopThisDevice(id, mine.id))}
        >
          Stop alerts here
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <p>Your alerts don't come to this device.</p>
        <Button
          className="px-3 py-1 text-sm"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await askPermission();
              await readyThisDevice(null);
            })
          }
        >
          Send them here
        </Button>
      </div>
    );
  }
  return (
    <Card title="This device" titleClassName="mb-2 text-lg">
      {body}
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
    </Card>
  );
}

function Devices({ id, targets, limit }: { id: string; targets: AlertTarget[]; limit: number }) {
  const endpoint = useThisDeviceEndpoint().data;
  const { busy, error, run } = useAction();
  return (
    <Card
      title="Devices your alerts go to"
      titleClassName="text-lg"
      aside={
        <span className="hint">
          {targets.length} of {limit}
        </span>
      }
    >
      {targets.length === 0 ? (
        <p className="mt-2 text-muted">None, so no alerts are sent.</p>
      ) : (
        <ul className="mt-0 divide-y divide-line">
          {targets.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>
                {pushServiceName(t.endpoint)}
                {t.endpoint === endpoint && <strong className="ml-2 font-medium">(this device)</strong>}
                <span className="hint ml-2">added {formatRelative(t.created_at)}</span>
              </span>
              <Button
                variant="secondary"
                className="px-3 py-1 text-sm"
                disabled={busy}
                onClick={() =>
                  void run(() => (t.endpoint === endpoint ? stopThisDevice(id, t.id) : deleteTarget(id, t.id)))
                }
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
    </Card>
  );
}

/** The recovery link, a new one for a link given away by mistake, and deleting everything. */
function Keeping({ id }: { id: string }) {
  const { busy, error, run } = useAction();
  const [rotated, setRotated] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <Card title="Your recovery link" titleClassName="mb-2 text-lg">
      <p className="mb-3">
        Open it on another device to get your alerts there too, or here again if this browser's data is cleared.
      </p>
      {rotated && (
        <Notice tone="ok" className="mb-3">
          This is your new link. The old one no longer works.
        </Notice>
      )}
      <RecoveryLink key={id} id={id} />
      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const r = await rotate(id);
              storeSubscriberId(r.id);
              setRotated(true);
            })
          }
        >
          Make a new link
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => setConfirmDelete(true)}>
          Delete everything
        </Button>
      </div>
      <p className="hint mt-2">
        A new link replaces this one everywhere: the old one stops working, and your other devices need the new one.
      </p>
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
      {confirmDelete && (
        <Dialog title="Delete all your alerts?" onClose={() => setConfirmDelete(false)}>
          <p>
            This deletes your alerts, your devices and your recovery link from the alerts service, everywhere, at once.
            It can't be undone.
          </p>
          <div className="mt-4 flex gap-2">
            <Button
              onClick={() => {
                setConfirmDelete(false);
                void run(async () => {
                  await deleteSubscriber(id);
                  await forgetThisDevice();
                });
              }}
            >
              Delete everything
            </Button>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

/** Offers to follow the alerts of a recovery link that was opened, in place of this device's own. */
function Adopt({ linked, current, onDone }: { linked: string; current: string | null; onDone: () => void }) {
  const { busy, error, run } = useAction();
  return (
    <Card title="Use the alerts from this link?" titleClassName="mb-2 text-lg">
      {current && (
        <p className="mb-2">
          This device follows other alerts now. Keep their recovery link first if you want them back.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await getSubscriber(linked).catch((err: unknown) => {
                throw err instanceof AlertsError && err.code === 'unknown_id'
                  ? new Error("The alerts in this link don't exist any more.")
                  : err;
              });
              storeSubscriberId(linked);
              onDone();
            })
          }
        >
          Use them here
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onDone}>
          Not now
        </Button>
      </div>
      {error && (
        <Notice tone="bad" className="mt-2">
          {error}
        </Notice>
      )}
    </Card>
  );
}

export default function AlertsPage() {
  const { id, data, isPending, error } = useSubscriber();
  // A recovery link's ID is taken out of the address at once, so it isn't left in the history or a screenshot.
  const hash = useRouterState({ select: (s) => s.location.hash });
  const navigate = useNavigate();
  const [linked, setLinked] = useState(() => idFromHash(hash));
  useEffect(() => {
    if (hash) {
      void navigate({ to: '/alerts', hash: '', replace: true });
    }
  }, [hash, navigate]);
  const offer = linked !== null && linked !== id;
  const [choosingNew, setChoosingNew] = useState(false);
  // Undefined while loading, or from a service from before new-product alerts.
  const newProducts = id === null ? null : data?.new_products;

  return (
    <Page title="Alerts" width="3xl" className="space-y-5">
      {offer && <Adopt linked={linked} current={id} onDone={() => setLinked(null)} />}
      {newProducts !== undefined && <NewProducts id={id} current={newProducts} onChoose={() => setChoosingNew(true)} />}
      {choosingNew && <NewProductsDialog onClose={() => setChoosingNew(false)} />}
      {id === null ? (
        <Card title="You have no alerts yet" titleClassName="mb-2 text-lg">
          <p>
            Open a product and choose Get alerts to hear when it's back in stock or its price drops.{' '}
            <Link to="/catalog" className="text-accent underline-offset-2 hover:underline">
              Catalog
            </Link>
          </p>
        </Card>
      ) : isPending ? (
        <PageMessage>Loading…</PageMessage>
      ) : error || !data ? (
        <Notice tone="bad">{alertsErrorMessage(error)}</Notice>
      ) : (
        <>
          <ThisDevice id={id} targets={data.targets} />
          <Subscriptions id={id} subscriptions={data.subscriptions} limit={data.limits.subscriptions} />
          {data.plans && <PlanWatches id={id} watches={data.plans} limit={data.limits.plans} />}
          <Devices id={id} targets={data.targets} limit={data.limits.targets} />
          <Keeping id={id} />
        </>
      )}
      <p className="hint">
        No account, name or email address.{' '}
        <Link to="/about/privacy" className="text-accent underline-offset-2 hover:underline">
          What alerts store
        </Link>
      </p>
    </Page>
  );
}
