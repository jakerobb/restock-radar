import { useEffect, type KeyboardEvent, type ReactNode } from 'react';
import { usePopup } from '../../hooks/usePopup';
import { cn } from '../../lib/cn';
import { Button } from './Button';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

interface MenuProps {
  /** The button's accessible name, which the menu has too. */
  label: string;
  /** What the button shows. */
  children: ReactNode;
  variant?: 'primary' | 'secondary';
  /** Classes for the button. */
  className?: string;
  /** The items, in groups a line apart; an empty group is left out. */
  groups: MenuItem[][];
}

const WIDTH = 240;

/** A button that drops down a menu of things to do. The arrow keys, Home and End move in it; choosing something closes it. */
export function Menu({ label, children, variant = 'secondary', className, groups }: MenuProps) {
  const { place, open, close, buttonRef, popRef } = usePopup(WIDTH);
  const isOpen = place !== null;
  const items = () => [...(popRef.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])];

  useEffect(() => {
    if (isOpen) {
      popRef.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
    }
  }, [isOpen, popRef]);

  const move = (e: KeyboardEvent) => {
    if (e.key === 'Tab') {
      // The menu isn't a stop of its own: Tab goes on from the button.
      buttonRef.current?.focus();
      close();
      return;
    }
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown'
        ? at + 1
        : e.key === 'ArrowUp'
          ? at - 1
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? all.length - 1
              : null;
    if (next === null) {
      return;
    }
    e.preventDefault();
    all[(next + all.length) % all.length]?.focus();
  };

  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant={variant}
        className={cn('py-1 text-sm', className)}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => (isOpen ? close() : open())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !isOpen) {
            e.preventDefault();
            open();
          }
        }}
      >
        {children}
      </Button>
      {place && (
        <div
          ref={popRef}
          role="menu"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={move}
          style={{ top: place.top, left: place.left, width: WIDTH, maxHeight: `calc(100dvh - ${place.top + 8}px)` }}
          className="fixed z-50 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface shadow-lg"
        >
          {groups
            .filter((g) => g.length > 0)
            .map((g) => (
              <div key={g[0]!.label} role="group" className="py-1">
                {g.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    disabled={item.disabled}
                    className="block w-full cursor-pointer px-3 py-1.5 text-left text-sm text-ink outline-none hover:bg-line/40 focus:bg-line/40 disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => {
                      // The button first, so that a dialog the choice opens gives the focus back to it.
                      buttonRef.current?.focus({ preventScroll: true });
                      close();
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
        </div>
      )}
    </>
  );
}
