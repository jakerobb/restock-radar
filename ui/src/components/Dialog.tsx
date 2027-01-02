import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';

interface DialogProps {
  title: string;
  /**
   * 'wide' for content that would otherwise wrap. 'tall' for one that stays the same size whatever is in it, and fills a
   * phone's screen: its content is laid out in a column, and does its own padding and scrolling.
   */
  size?: 'normal' | 'wide' | 'tall';
  /** A line under the title. */
  subtitle?: ReactNode;
  /** What closes it, in place of the ×. */
  closer?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

const SIZE = {
  normal: 'm-auto w-[min(32rem,calc(100%-2rem))] rounded-xl border border-line p-5',
  wide: 'm-auto w-[min(44rem,calc(100%-2rem))] rounded-xl border border-line p-5',
  tall: cn(
    'm-auto h-[min(44rem,calc(100dvh-2rem))] w-[min(48rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-line',
    'max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0',
  ),
};

/** A modal dialog (native <dialog>: focus trap, Esc to close). Mount it to open it, unmount to close. An element marked data-autofocus gets the focus. */
export function Dialog({ title, size = 'normal', subtitle, closer, onClose, children }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const before = useRef<Element | null>(null);
  // Unmounting an open dialog leaves the focus nowhere, so it goes back to what had it, unless something else has it by now.
  useEffect(() => {
    before.current ??= document.activeElement;
    return () => {
      if (document.activeElement === document.body && before.current instanceof HTMLElement) {
        before.current.focus({ preventScroll: true });
      }
    };
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el || el.open) {
      return;
    }
    if (typeof el.showModal === 'function') {
      el.showModal();
    } else {
      el.setAttribute('open', '');
    }
    // showModal puts focus on the first thing it finds (the close button), after React's own autoFocus has run.
    el.querySelector<HTMLElement>('[data-autofocus]')?.focus();
  }, []);
  const tall = size === 'tall';
  const header = (
    <div className={cn('flex items-center justify-between gap-4', tall ? 'shrink-0 px-5 pt-4 pb-2' : 'mb-4')}>
      <div className="min-w-0">
        <h2 className="text-lg font-semibold">{title}</h2>
        {subtitle}
      </div>
      {closer ?? (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="cursor-pointer rounded px-2 text-2xl leading-none text-muted hover:text-ink"
        >
          ×
        </button>
      )}
    </div>
  );
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onCancel={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cn(SIZE[size], 'bg-surface text-ink backdrop:bg-black/50')}
    >
      {tall ? (
        <div className="flex h-full flex-col">
          {header}
          {children}
        </div>
      ) : (
        <>
          {header}
          {children}
        </>
      )}
    </dialog>
  );
}
