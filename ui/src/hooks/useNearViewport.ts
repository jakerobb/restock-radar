import { useEffect, useRef, useState } from 'react';

/** How far beyond the window something counts as near, so it is ready before it scrolls into view. */
const MARGIN = '800px 0px';

/**
 * The nearest ancestor that scrolls, or null for the window. The margin applies only to what is observed against,
 * so against the window, something in a scrolling pane (the product list on a wide screen) would come near only
 * once it was in view.
 */
function scrollingAncestor(element: Element): Element | null {
  for (let e = element.parentElement; e; e = e.parentElement) {
    // overflow-x: auto makes overflow-y auto too, so whether it has more than it shows is what says it scrolls.
    if (e.scrollHeight > e.clientHeight && /auto|scroll/.test(getComputedStyle(e).overflowY)) {
      return e;
    }
  }
  return null;
}

/**
 * Whether the element given the returned ref has come near the window. Once true it stays true, so what it
 * shows is made once, not again each time it scrolls away and back. True from the start where the browser
 * can't tell (no IntersectionObserver), and before printing, so a printout has everything.
 */
export function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (near || !ref.current) {
      return;
    }
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), {
      root: scrollingAncestor(ref.current),
      rootMargin: MARGIN,
    });
    observer.observe(ref.current);
    const beforePrint = () => setNear(true);
    window.addEventListener('beforeprint', beforePrint);
    return () => {
      observer.disconnect();
      window.removeEventListener('beforeprint', beforePrint);
    };
  }, [near]);
  return [ref, near] as const;
}
