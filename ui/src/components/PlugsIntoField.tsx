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

/** The switch or gateway a row of the plan was said to plug into, by name; null when that is left to the checks. */
export function plugsIntoName(line: DerivedLine, hosts: DerivedLine[]): string | null {
  return hostNames(hosts)[hosts.findIndex((h) => lineKey(h.view.line) === line.plugsInto)] ?? null;
}

/** The choice of what a row of the plan plugs into: one of its switches or gateways, or "Automatic", which leaves it to the checks. */
export function PlugsIntoField({
  line,
  hosts,
  onChange,
}: {
  line: DerivedLine;
  hosts: DerivedLine[];
  onChange: (host: string | null) => void;
}) {
  const names = hostNames(hosts);
  const keys = hosts.map((h) => lineKey(h.view.line));
  return (
    <Select
      className="block w-full min-w-0 py-1 text-sm"
      aria-label={`What ${lineName(line)} plugs into`}
      value={keys.find((k) => k === line.plugsInto) ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
    >
      <option value="">Automatic</option>
      {keys.map((k, i) => (
        <option key={k} value={k}>
          {names[i]}
        </option>
      ))}
    </Select>
  );
}
