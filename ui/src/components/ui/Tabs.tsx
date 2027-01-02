import { Link, type LinkProps } from '@tanstack/react-router';
import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** The row the tabs sit in: a hairline along its foot, which the chosen tab's underline covers. */
const row = 'flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-line)]';

/** One tab, chosen or not. The only place a tab's look is defined; Tabs and TabLinks both use it. */
function tabClasses(selected: boolean) {
  return cn(
    'shrink-0 cursor-pointer whitespace-nowrap border-b-2 px-3 py-2',
    'focus-ring-inset',
    selected ? 'border-current font-semibold' : 'border-transparent text-muted hover:text-ink',
  );
}

interface Tab<Id extends string> {
  id: Id;
  label: string;
}

interface TabsProps<Id extends string> {
  /** The tab list's accessible name, such as "Status sections". */
  label: string;
  tabs: readonly Tab<Id>[];
  selected: Id;
  /** Called with the tab chosen, and whether the arrow keys chose it, which leaves the focus on the tab. */
  onSelect: (id: Id, byArrow: boolean) => void;
  /** Classes for the tab row, such as its top margin. */
  className?: string;
  /** Classes for the panel below the row. */
  panelClassName?: string;
  /** The chosen tab's content. */
  children: ReactNode;
}

/**
 * Tabs that swap what is shown on the page: ARIA tabs, moved between with the arrow keys, Home and End. For tabs that
 * are each a page of their own, use TabLinks.
 */
export function Tabs<Id extends string>({
  label,
  tabs,
  selected,
  onSelect,
  className,
  panelClassName,
  children,
}: TabsProps<Id>) {
  const base = useId();
  const tabId = (id: Id) => `${base}-tab-${id}`;
  const panelId = (id: Id) => `${base}-panel-${id}`;

  const move = (e: KeyboardEvent, i: number) => {
    const next =
      e.key === 'ArrowRight'
        ? i + 1
        : e.key === 'ArrowLeft'
          ? i - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? tabs.length - 1
              : null;
    if (next === null) {
      return;
    }
    e.preventDefault();
    const t = tabs[(next + tabs.length) % tabs.length]!;
    onSelect(t.id, true);
    document.getElementById(tabId(t.id))?.focus();
  };

  return (
    <>
      <div role="tablist" aria-label={label} className={cn(row, className)}>
        {tabs.map((t, i) => (
          <button
            key={t.id}
            id={tabId(t.id)}
            type="button"
            role="tab"
            aria-selected={selected === t.id}
            aria-controls={panelId(t.id)}
            tabIndex={selected === t.id ? 0 : -1}
            onClick={() => onSelect(t.id, false)}
            onKeyDown={(e) => move(e, i)}
            className={tabClasses(selected === t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panelId(selected)} aria-labelledby={tabId(selected)} className={panelClassName}>
        {children}
      </div>
    </>
  );
}

interface TabLinksProps {
  /** The navigation's accessible name, such as "About". */
  label: string;
  tabs: readonly { to: LinkProps['to']; label: string }[];
  /** Classes for the tab row, such as its top margin. */
  className?: string;
}

/**
 * Tabs that are each a page of their own, so another page can link straight to one. They are links in a nav, not ARIA
 * tabs, and the one for the current page is marked as such. Drawn the same as Tabs.
 */
export function TabLinks({ label, tabs, className }: TabLinksProps) {
  return (
    <nav aria-label={label} className={cn(row, className)}>
      {tabs.map((t) => (
        <Link
          key={t.to}
          to={t.to}
          activeOptions={{ exact: true }}
          activeProps={{ className: tabClasses(true) }}
          inactiveProps={{ className: tabClasses(false) }}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
