import { lineKey } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { lineName } from '../lib/replace';
import { Select } from './ui/Select';

/** The switches and gateways by name, those of the same name told apart by their variant, or else by a number. */
function hostNames(hosts: DerivedLine[]): string[] {
  const names = hosts.map(lineName);
  const unique = (list: string[]) => (n: string, i: number) => list.every((x, j) => x !== n || j === i);
  const withVariant = names.map((n, i) => {
    const v = hosts[i]!.view.variant;
    return unique(names)(n, i) || !v ? n : `${n} (${v.title || v.sku})`;
  });
  return withVariant.map((n, i) =>
    unique(withVariant)(n, i) ? n : `${n} (${withVariant.slice(0, i + 1).filter((x) => x === n).length})`,
  );
}

/**
 * What a row of the plan plugs into: one of its switches or gateways, or "Automatic", which leaves it to the checks. Nothing is asked
 * while there are fewer than two to choose from. Without `onChange` it only says what was chosen.
 */
export function PlugsIntoField({
  line,
  hosts,
  onChange,
}: {
  line: DerivedLine;
  hosts: DerivedLine[];
  onChange?: (host: string | null) => void;
}) {
  const names = hostNames(hosts);
  const keys = hosts.map((h) => lineKey(h.view.line));
  const at = keys.indexOf(line.plugsInto ?? '');
  if (!onChange) {
    return at < 0 ? null : <div className="text-xs text-muted">Plugs into {names[at]}</div>;
  }
  if (hosts.length < 2 && at < 0) {
    return null;
  }
  return (
    <label className="mt-1 flex max-w-64 items-center gap-1.5">
      <span className="hint shrink-0">Plugs into</span>
      <Select
        className="block min-w-0 flex-1 py-1 text-sm"
        aria-label={`What ${lineName(line)} plugs into`}
        value={keys[at] ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      >
        <option value="">Automatic</option>
        {keys.map((k, i) => (
          <option key={k} value={k}>
            {names[i]}
          </option>
        ))}
      </Select>
    </label>
  );
}
