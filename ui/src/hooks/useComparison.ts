import { useSyncExternalStore } from 'react';
import { getCompared, getDiffOnly, setCompared, setDiffOnly, subscribeCompare } from '../lib/compareStore';

/** The comparison kept in this browser, and the ways to change it. */
export function useComparison() {
  const refs = useSyncExternalStore(subscribeCompare, getCompared);
  const diff = useSyncExternalStore(subscribeCompare, getDiffOnly);
  return { refs, diff, setRefs: setCompared, setDiff: setDiffOnly };
}
