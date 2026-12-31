import { useState } from 'react';
import { useCopy } from '../../hooks/useCopy';
import { recoveryLink } from '../../lib/subscriber';
import { Button } from '../ui/Button';
import { QrCode } from './QrCode';

/**
 * The link that carries this device's alerts to another device: as text to copy or share, and as a QR code to scan
 * with a phone. It holds the subscriber ID, so it is shown only when asked for.
 */
export function RecoveryLink({ id }: { id: string }) {
  const [shown, setShown] = useState(false);
  const { copied, copy } = useCopy();
  const link = recoveryLink(id);
  if (!shown) {
    return (
      <Button variant="secondary" onClick={() => setShown(true)}>
        Show my recovery link
      </Button>
    );
  }
  return (
    <div className="space-y-3">
      <p className="hint">Anyone with this link can see and change your alerts, so keep it to yourself.</p>
      <input
        readOnly
        value={link}
        aria-label="Recovery link"
        onFocus={(e) => e.currentTarget.select()}
        className="w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs"
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void copy(link)}>
          {copied ? 'Copied' : 'Copy link'}
        </Button>
        {'share' in navigator && (
          <Button
            variant="secondary"
            onClick={() => void navigator.share({ title: 'Restock Radar alerts', url: link }).catch(() => {})}
          >
            Share…
          </Button>
        )}
        <Button variant="secondary" onClick={() => setShown(false)}>
          Hide
        </Button>
      </div>
      <QrCode text={link} label="Recovery link as a QR code" className="size-48 rounded-lg" />
    </div>
  );
}
