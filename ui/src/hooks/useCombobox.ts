import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';

interface ComboboxOptions<T> {
  /** The options listed now. */
  items: readonly T[];
  /** Whether the list is showing. Leave it out for a list that shows whenever it has options. */
  open?: boolean;
  /** Called on an arrow key while the list is closed, to open it. */
  onOpen?: () => void;
  /** Called when an option is chosen with the keyboard; a click calls the caller's own handler. */
  onPick: (item: T) => void;
  /**
   * A list to choose from rather than suggestions for a text box: Home and End go to the first and last option, and
   * Space chooses as Enter does. In a text box those keys are left for typing.
   */
  selectOnly?: boolean;
}

/**
 * The keyboard and ARIA wiring of a combobox: a box (or button) with a list under it, moved through with the arrow keys
 * while the box keeps the focus, the active option chosen with Enter. Spread `inputProps` on the box, `listProps` on the
 * list and `optionProps(i)` on each option. Esc is left to the caller, since what it closes differs.
 */
export function useCombobox<T>({ items, open = true, onOpen, onPick, selectOnly = false }: ComboboxOptions<T>) {
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const listed = open && items.length > 0;
  const current = Math.max(0, Math.min(active, items.length - 1));
  const optionId = (i: number) => `${listId}-${i}`;

  const move = (to: number) => {
    setActive(to);
    // A long list scrolls to keep the active option in view.
    listRef.current?.children[to]?.scrollIntoView?.({ block: 'nearest' });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (items.length === 0) {
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        onOpen?.();
        return;
      }
      move((current + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (selectOnly && open && (e.key === 'Home' || e.key === 'End')) {
      e.preventDefault();
      move(e.key === 'Home' ? 0 : items.length - 1);
    } else if (open && (e.key === 'Enter' || (selectOnly && e.key === ' '))) {
      e.preventDefault();
      onPick(items[current]!);
    }
  };

  return {
    /** The active option's index. */
    current,
    /** Makes an option the active one, such as the one already chosen when the list opens. */
    setActive,
    inputProps: {
      role: 'combobox',
      'aria-expanded': listed,
      'aria-controls': listed ? listId : undefined,
      'aria-activedescendant': listed ? optionId(current) : undefined,
      onKeyDown,
      ...(selectOnly
        ? { 'aria-haspopup': 'listbox' as const }
        : { 'aria-autocomplete': 'list' as const, autoComplete: 'off' }),
    },
    listProps: { ref: listRef, id: listId, role: 'listbox' },
    optionProps: (i: number) => ({
      id: optionId(i),
      role: 'option',
      'aria-selected': i === current,
      onMouseMove: () => i !== current && setActive(i),
    }),
  };
}

/** How a suggestion in a search box's list is drawn, the active one highlighted. */
export const suggestionClasses = (active: boolean) =>
  cn('flex cursor-pointer items-baseline justify-between gap-3 px-3 py-2 text-sm', active && 'bg-accent/10');
