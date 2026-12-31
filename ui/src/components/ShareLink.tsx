import { useEffect, useState, type ReactNode } from 'react';
import { Dialog } from './Dialog';
import { Button } from './ui/Button';
import { TextInput } from './ui/TextInput';

const icon = (children: ReactNode) => (
  <svg
    aria-hidden
    viewBox="0 0 24 24"
    className="size-5"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {children}
  </svg>
);

/** How long the copy button shows a checkmark before it offers to copy again. */
const COPIED_MS = 2000;

/** A button, at the far end of its row, that offers the link to a plan or a comparison. */
export function ShareLink({ what, url }: { what: 'plan' | 'comparison'; url: string }) {
  const [open, setOpen] = useState(false);
  // When the link was last copied, so that copying it again starts the wait over.
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copied = copiedAt !== null;
  useEffect(() => {
    if (copiedAt === null) {
      return;
    }
    const timer = setTimeout(() => setCopiedAt(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copiedAt]);
  const title = `Share this ${what}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedAt(Date.now());
    } catch {
      // The link is in the box to copy by hand.
    }
  };
  return (
    <div className="flex flex-1 items-center justify-end">
      <Button variant="secondary" className="px-2 py-1" onClick={() => setOpen(true)} aria-label={title} title={title}>
        {icon(
          <>
            <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
            <path d="M16 6l-4-4-4 4" />
            <path d="M12 2v13" />
          </>,
        )}
      </Button>
      {open && (
        <Dialog
          title={title}
          onClose={() => {
            setOpen(false);
            setCopiedAt(null);
          }}
        >
          <div className="flex items-center gap-2">
            <TextInput
              readOnly
              className="min-w-0 flex-1 py-1 text-sm"
              value={url}
              aria-label={`Link to this ${what}`}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              variant="secondary"
              className="px-2 py-1"
              onClick={() => void copy()}
              aria-label={copied ? 'Copied' : 'Copy link'}
              title={copied ? 'Copied' : 'Copy link'}
            >
              {icon(
                copied ? (
                  <path d="M5 13l4 4L19 7" />
                ) : (
                  <>
                    <rect x="9" y="9" width="11" height="11" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </>
                ),
              )}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
