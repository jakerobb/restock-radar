import { useEffect, useState } from 'react';

/**
 * Copies text, and says so for a while. Then `copied` is false again, so that a later copy can be seen to work too.
 * Copying again before that starts the wait over.
 */
export function useCopy(shownMs = 2000) {
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  useEffect(() => {
    if (copiedAt === null) {
      return;
    }
    const timer = setTimeout(() => setCopiedAt(null), shownMs);
    return () => clearTimeout(timer);
  }, [copiedAt, shownMs]);
  const reset = () => setCopiedAt(null);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAt(Date.now());
    } catch {
      // No clipboard, or not allowed. Every caller also shows what it copies, to take by hand.
      reset();
    }
  };
  return { copied: copiedAt !== null, copy, reset };
}
