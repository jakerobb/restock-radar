import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { deployedBuild, runningBuild } from '../lib/build';

/** How often an open page checks for a newer build, besides whenever it's brought back to the front. */
const CHECK_MS = 5 * 60_000;

/**
 * Whether a newer build of the UI has been deployed since this page loaded, and what puts the question away until
 * the next one. Under `npm run dev`, which serves no build, it never is.
 */
export function useNewerBuild(): { newer: boolean; dismiss: () => void } {
  const [running] = useState(runningBuild);
  const { data: deployed } = useQuery({
    queryKey: ['build'],
    queryFn: deployedBuild,
    enabled: running !== '',
    refetchInterval: CHECK_MS,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
    retry: false,
  });
  const [dismissed, setDismissed] = useState<string>();
  const newer = !!deployed && deployed !== running && deployed !== dismissed;
  return { newer, dismiss: () => setDismissed(deployed) };
}
