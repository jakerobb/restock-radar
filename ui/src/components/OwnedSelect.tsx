import { cn } from '../lib/cn';
import { Select } from './ui/Select';

/** How many of a line's units are already owned, from none to all of them. */
export function OwnedSelect({
  name,
  qty,
  owned,
  onChange,
  className,
}: {
  /** What the line is, for the accessible name. */
  name: string;
  qty: number;
  owned: number;
  onChange: (owned: number) => void;
  className?: string;
}) {
  return (
    <Select
      className={cn('py-1 text-sm', className)}
      aria-label={`How many of ${name} you already own`}
      value={owned}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {Array.from({ length: qty + 1 }, (_, n) => (
        <option key={n} value={n}>
          {n === 0 ? 'None owned' : n === qty ? (qty === 1 ? 'Owned' : 'All owned') : `${n} owned`}
        </option>
      ))}
    </Select>
  );
}
