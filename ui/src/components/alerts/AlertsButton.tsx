import { useState } from 'react';
import type { Product } from '../../api/types';
import { useSubscriber } from '../../hooks/useAlerts';
import { Button } from '../ui/Button';
import { SubscribeDialog } from './SubscribeDialog';

/** The product page's way in to alerts for the product, saying how many this device's ID has for it. */
export function AlertsButton({ product }: { product: Product }) {
  const [open, setOpen] = useState(false);
  const n = useSubscriber().data?.subscriptions.filter((s) => s.product === product.id).length ?? 0;
  return (
    <>
      <Button
        variant="secondary"
        className="inline-flex items-center gap-1.5 px-3 py-1 text-sm"
        onClick={() => setOpen(true)}
      >
        <span aria-hidden>🔔</span>
        {n === 0 ? 'Get alerts' : n === 1 ? 'Alerts on' : `Alerts on (${n})`}
      </Button>
      {open && <SubscribeDialog product={product} onClose={() => setOpen(false)} />}
    </>
  );
}
