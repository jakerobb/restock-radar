import { useCallback, useState } from 'react';

const KEY = 'restock-radar.sidebar-open';

function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * Whether the wide-screen filter column is shown, remembered in browser storage across visits. `openNow` shows it on
 * this visit whatever was remembered, without changing what is: for arriving with a search already in its box.
 */
export function useSidebarOpen(openNow = false): [boolean, () => void] {
  const [open, setOpen] = useState(() => openNow || read());
  const toggle = useCallback(() => {
    setOpen((prev) => {
      try {
        localStorage.setItem(KEY, String(!prev));
      } catch {
        // Storage unavailable: the choice just won't be remembered.
      }
      return !prev;
    });
  }, []);
  return [open, toggle];
}
