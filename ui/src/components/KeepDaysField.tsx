import { useId, useState } from 'react';
import { cleanKeepDays, MAX_KEEP_DAYS } from '../lib/plan';
import { RowOption } from './PlanRow';

/**
 * How many days of footage the plan's NVRs are to keep: empty for no target. Only a whole number from 1 to MAX_KEEP_DAYS
 * (or clearing it) changes the plan, and leaving the box shows what the plan has.
 */
export function KeepDaysField({
  keepDays,
  onChange,
}: {
  keepDays: number | undefined;
  onChange: (keepDays: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  return (
    <RowOption label="Keep footage for" htmlFor={id}>
      <input
        id={id}
        type="number"
        min={1}
        max={MAX_KEEP_DAYS}
        className="w-20 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
        aria-label="Days of footage to keep"
        value={draft ?? keepDays ?? ''}
        onChange={(e) => {
          setDraft(e.target.value);
          const next = e.target.value === '' ? undefined : cleanKeepDays(Number(e.target.value));
          // A box with something in it that isn't a number reads as empty, which isn't clearing it.
          if (next !== undefined || (e.target.value === '' && !e.target.validity.badInput)) {
            onChange(next);
          }
        }}
        onBlur={() => setDraft(null)}
      />
      days
    </RowOption>
  );
}
