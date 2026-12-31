import { useId, type ReactNode, type Ref } from 'react';
import { cn } from '../lib/cn';

/** How many columns the plan's table has: product, each, quantity, total and stock. */
const COLUMNS = 5;

/** One choice in a row's options, or the whole plan's: what it is, and the control beside it. */
export function RowOption({
  label,
  htmlFor,
  children,
}: {
  label: string;
  /** The id of the control, when the label is its name. */ htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="contents">
      {htmlFor ? (
        <label className="hint" htmlFor={htmlFor}>
          {label}
        </label>
      ) : (
        <span className="hint">{label}</span>
      )}
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  );
}

/** A thing to do to a row, among its options. */
export function RowAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="cursor-pointer text-sm text-muted underline underline-offset-2 hover:text-ink"
      aria-label={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** What is chosen, in words, as a button that opens the choices themselves. */
export function OptionsToggle({
  name,
  words,
  open,
  panel,
  onToggle,
  buttonRef,
}: {
  /** What the choices are for, for the button's accessible name. */ name: string;
  words: string;
  open: boolean;
  /** The id of the element with the choices. */ panel: string;
  onToggle: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    // Relative, so the text for screen readers stays in the scroll area of a table it is in.
    <button
      ref={buttonRef}
      type="button"
      className="focus-ring relative flex cursor-pointer items-baseline gap-1.5 rounded text-left text-xs text-muted hover:text-ink"
      aria-expanded={open}
      aria-controls={open ? panel : undefined}
      onClick={onToggle}
    >
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        className={cn('size-3 shrink-0 translate-y-0.5 transition-transform', open && 'rotate-90')}
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 5l7 7-7 7" />
      </svg>
      <span className="underline decoration-dotted underline-offset-2">{words}</span>
      <span className="sr-only">, options for {name}</span>
    </button>
  );
}

/**
 * A row of the plan's table: what the thing is and what is chosen for it, in words. The words are a button that opens the choices
 * themselves under the row, so that a plan reads as a list and not as a form. A shared plan's rows have only the words.
 */
export function PlanRow({
  name,
  title,
  above,
  summary,
  prompt,
  each,
  qty,
  total,
  stock,
  indented,
  options,
  actions,
  open,
  onToggle,
  toggleRef,
}: {
  /** What the row is called, for its button's accessible name. */ name: string;
  title: ReactNode;
  /** Small print over the title: what the row belongs to. */ above?: ReactNode;
  /** What is chosen, the parts to be set apart by dots. */ summary: string[];
  /** What the row needs answered or offers, shown whether or not it is open. */ prompt?: ReactNode;
  each: ReactNode;
  qty: ReactNode;
  total: ReactNode;
  stock: ReactNode;
  indented?: boolean;
  /** Its choices, as RowOptions. */ options?: ReactNode;
  /** What can be done to it, as RowActions; without any, the row doesn't open. */ actions?: ReactNode;
  open: boolean;
  onToggle: () => void;
  toggleRef?: Ref<HTMLButtonElement>;
}) {
  const panel = useId();
  const editable = actions !== undefined;
  const words = summary.join(' · ');
  return (
    <>
      <tr className={cn('align-top', !(editable && open) && 'border-b border-line last:border-0')}>
        <td className={cn('min-w-40', indented && 'pl-7')}>
          {above}
          {title}
          {editable ? (
            <OptionsToggle
              name={name}
              words={words}
              open={open}
              panel={panel}
              onToggle={onToggle}
              buttonRef={toggleRef}
            />
          ) : (
            <div className="text-xs text-muted">{words}</div>
          )}
          {prompt}
        </td>
        <td className="num">{each}</td>
        <td className="text-right">{qty}</td>
        <td className="num font-medium">{total}</td>
        <td className="whitespace-nowrap">{stock}</td>
      </tr>
      {editable && open && (
        <tr className="border-b border-line last:border-0">
          <td colSpan={COLUMNS} className={cn('pt-0 pb-3', indented && 'pl-7')}>
            {/* No wider than a phone shows, since the table may be wider than that and scroll. */}
            <div
              id={panel}
              role="group"
              aria-label={`Options for ${name}`}
              className="max-w-[min(28rem,calc(100vw-5.5rem))] rounded-lg border border-line p-3"
            >
              {options && (
                <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 empty:hidden">
                  {options}
                </div>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-1">{actions}</div>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
