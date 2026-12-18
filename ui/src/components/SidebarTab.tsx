import { cn } from '../lib/cn';

/**
 * The wide-screen control for the filter column: a tab on the boundary between it and the results while it is shown,
 * and on the window's left edge while it is hidden. Its parent must be positioned, 1rem in from the window's edge, and
 * have an 18rem filter column and a 1.5rem gap. While hidden, what is beside it must leave it room.
 */
export function SidebarTab({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const label = open ? 'Hide Filters' : 'Show Filters';
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        'absolute top-[2.625rem] z-10 hidden h-10 w-5 cursor-pointer items-center justify-center border border-line bg-surface text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent lg:flex',
        // 18.125rem centres the 1.25rem tab in the gap after the column; -1rem is the window's edge.
        open ? 'left-[18.125rem] rounded-md' : '-left-4 rounded-r-md border-l-0',
      )}
    >
      <svg
        aria-hidden
        viewBox="0 0 16 16"
        className={cn('h-3.5 w-3.5', !open && 'rotate-180')}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M13 8H5M8 5 5 8l3 3M2.5 3v10" />
      </svg>
    </button>
  );
}
