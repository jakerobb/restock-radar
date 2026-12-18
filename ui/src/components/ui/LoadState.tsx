import type { UseQueryResult } from '@tanstack/react-query';
import { cn } from '../../lib/cn';
import { Notice } from './Notice';
import { PageMessage } from './Page';

type Loadable = Pick<UseQueryResult<unknown>, 'data' | 'isPending' | 'isError' | 'refetch'>;

interface LoadStateProps {
  /**
   * What the page or card loads. "Loading…" shows while the first is pending, since nothing can be shown without it;
   * the others are waited for by what uses them.
   */
  queries: Loadable[];
  /** What couldn't be loaded, to finish "Couldn't load …": "the catalog", say. */
  what: string;
  /** Drawn small, as a line inside a card, rather than across a page. */
  compact?: boolean;
  /** Classes for the error, such as its margin; the loading line has spacing of its own. */
  className?: string;
}

/**
 * What a page or card shows while its data loads, or if some of it couldn't be: "Loading…", or what failed with a way
 * to try again. Nothing once loaded. A query that fails while it still has data from before keeps showing that data,
 * so it counts as loaded.
 */
export function LoadState({ queries, what, compact = false, className }: LoadStateProps) {
  const failed = queries.filter((q) => q.isError && q.data === undefined);
  if (failed.length > 0) {
    const message = (
      <>
        Couldn't load {what}.{' '}
        {/* Trying again puts the query back to pending, so "Loading…" shows until it succeeds or fails again. */}
        <button
          type="button"
          className="cursor-pointer underline"
          onClick={() => failed.forEach((q) => void q.refetch())}
        >
          Retry
        </button>
      </>
    );
    return compact ? (
      <p role="alert" className={cn('text-sm text-bad', className ?? 'mt-1')}>
        {message}
      </p>
    ) : (
      <Notice tone="bad" className={className}>
        {message}
      </Notice>
    );
  }
  if (queries[0]?.isPending) {
    return compact ? <p className="hint mt-1">Loading…</p> : <PageMessage>Loading…</PageMessage>;
  }
  return null;
}
