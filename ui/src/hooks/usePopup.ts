import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * A popup under a button, `width` pixels wide and kept inside the window. It closes on a click elsewhere, Escape (which gives the
 * button the focus back), or the button being scrolled away or the window changing size. Its place is for fixed positioning, which lets it escape
 * any scrolling container around the button; null while it is closed.
 */
export function usePopup(width: number) {
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const isOpen = place !== null;
  const close = useCallback(() => setPlace(null), []);
  const open = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (rect) {
      // The width without the scrollbar, which would cover the popup's edge.
      const right = document.documentElement.getBoundingClientRect().width - 8;
      setPlace({ top: rect.bottom + 4, left: Math.max(8, Math.min(rect.left, right - width)) });
    }
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const inside = (target: EventTarget | null) =>
      target instanceof Node && (popRef.current?.contains(target) || buttonRef.current?.contains(target));
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) {
        close();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        return;
      }
      close();
      buttonRef.current?.focus();
    };
    // Only if the button moved: the event for a scroll that ended just before this opened comes just after.
    const at = buttonRef.current?.getBoundingClientRect();
    const onScroll = () => {
      const now = buttonRef.current?.getBoundingClientRect();
      if (now?.top !== at?.top || now?.left !== at?.left) {
        close();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [isOpen, close]);

  return { place, open, close, buttonRef, popRef };
}
