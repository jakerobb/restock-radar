import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { cn } from '../lib/cn';
import { Dialog } from './Dialog';
import { Button } from './ui/Button';
import { Tabs } from './ui/Tabs';

const TABS = [
  { id: 'products', label: 'UniFi products', short: 'Products' },
  { id: 'devices', label: 'Devices & drops', short: 'Devices' },
  { id: 'gear', label: 'Third-party gear', short: 'Third-party' },
  { id: 'ap', label: 'Access points', short: 'APs' },
  { id: 'camera', label: 'Cameras', short: 'Cameras' },
] as const;

export type AddTab = (typeof TABS)[number]['id'];

/** What came of adding something: what was added, or why it wasn't. */
export interface AddOutcome {
  text: string;
  /** Something short to go after it, which is never cut off as a long name is. */
  note?: string;
  ok: boolean;
}

/**
 * Everything that puts something in a plan, a tab for each way to. It stays open as things are added, saying what the last
 * one was, until it is closed. A tab keeps what was typed in it while another is shown, and the first thing to type in gets
 * the focus. On a phone it fills the screen, with "Done" and what was added at the top, clear of the keyboard.
 */
export function PlanAddDialog({
  start,
  panel,
  onImport,
  onClose,
}: {
  /** The tab to open on. */ start: AddTab;
  /** A tab's content, which is to say what came of each thing added. */
  panel: (tab: AddTab, onAdded: (outcome: AddOutcome) => void) => ReactNode;
  /** Goes to importing from UniFi instead, which makes a plan of its own. */ onImport: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<AddTab>(start);
  // A tab's content is made when it is first shown, and kept.
  const [shown, setShown] = useState<ReadonlySet<AddTab>>(() => new Set([start]));
  const [outcome, setOutcome] = useState<AddOutcome | null>(null);
  const phone = useMediaQuery('(width < 40rem)'); // Tailwind's max-sm, as in Dialog

  // Once the tab chosen is on the page, and not when the arrow keys chose it: they go on from tab to tab.
  const current = useRef<HTMLDivElement>(null);
  const [toFocus, setToFocus] = useState<object | null>(null);
  useEffect(() => {
    if (toFocus) {
      current.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  }, [toFocus]);

  const said = (
    <p
      role="status"
      aria-label="Last added"
      className={cn('flex min-h-5 gap-1 text-sm sm:justify-center', outcome && !outcome.ok ? 'text-warn' : 'text-ok')}
    >
      {outcome && (
        <>
          <span className={cn(outcome.ok && 'truncate')}>{outcome.text}</span>
          {outcome.note && <span className="shrink-0"> ({outcome.note})</span>}
        </>
      )}
    </p>
  );
  const done = (
    <Button type="button" variant="secondary" className="shrink-0 py-1.5" onClick={onClose}>
      Done
    </Button>
  );
  return (
    <Dialog
      title="Add to the plan"
      size="tall"
      subtitle={phone && said}
      closer={phone ? done : undefined}
      onClose={onClose}
    >
      <Tabs
        label="What to add"
        tabs={TABS.map((t) => ({ id: t.id, label: phone ? t.short : t.label }))}
        selected={tab}
        onSelect={(id, byArrow) => {
          setTab(id);
          setShown((s) => new Set([...s, id]));
          if (!byArrow) {
            setToFocus({});
          }
        }}
        className="shrink-0 px-5 max-sm:gap-0 max-sm:px-3 max-sm:text-sm max-sm:[&>button]:px-2"
        panelClassName="min-h-0 flex-1"
      >
        {TABS.filter((t) => shown.has(t.id)).map((t) => (
          <div
            key={t.id}
            ref={t.id === tab ? current : undefined}
            hidden={t.id !== tab}
            className="h-full overflow-y-auto px-5 py-4"
          >
            {panel(t.id, setOutcome)}
          </div>
        ))}
      </Tabs>
      <div className="flex shrink-0 items-center gap-4 border-t border-line px-5 py-3 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Button type="button" variant="secondary" className="shrink-0 py-1.5" onClick={onImport}>
          Import from UniFi
        </Button>
        {!phone && (
          <>
            <div className="min-w-0 flex-1">{said}</div>
            {done}
          </>
        )}
      </div>
    </Dialog>
  );
}
