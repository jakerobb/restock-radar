import { useId, useState } from 'react';
import { cleanIspMbps } from '../lib/plan';
import { RowOption } from './PlanRow';
import { Select } from './ui/Select';

/** The units a speed can be given in, and what each is in Mbps. */
const UNITS = { Mbps: 1, Gbps: 1000 };
type Unit = keyof typeof UNITS;

/** What is typed, in a unit, as a plan keeps it; undefined when it isn't a speed a plan can have. Rounded: 1.1 × 1000 isn't quite 1100. */
const toMbps = (text: string, unit: Unit) =>
  text === '' ? undefined : cleanIspMbps(Math.round(Number(text) * UNITS[unit] * 1e6) / 1e6);

/**
 * The speed of the plan's internet connection: empty when it isn't given. The plan has no speed while what is typed isn't one it
 * can have. That stays in the box, since picking the unit can make it one: 2.5 is typed before Gbps is picked.
 */
export function InternetSpeedField({
  ispMbps,
  onChange,
}: {
  ispMbps: number | undefined;
  onChange: (ispMbps: number | undefined) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  // The unit stays as it was while a number is typed, which passes through others (1, 10, 100, 1000) on its way.
  const [picked, setPicked] = useState<Unit | null>(null);
  const unit = picked ?? ((ispMbps ?? 0) >= 1000 ? 'Gbps' : 'Mbps');
  const text = draft ?? (ispMbps === undefined ? '' : String(ispMbps / UNITS[unit]));
  const invalid = text !== '' && toMbps(text, unit) === undefined;
  return (
    <RowOption label="Internet speed" htmlFor={id}>
      <div className="flex flex-wrap items-center gap-1">
        <input
          id={id}
          type="number"
          min={0}
          step="any"
          className="w-20 rounded-lg border border-line bg-surface px-2 py-1 text-right text-ink"
          aria-invalid={invalid}
          value={text}
          onChange={(e) => {
            setDraft(e.target.value);
            setPicked(unit);
            onChange(toMbps(e.target.value, unit));
          }}
          onBlur={() => {
            if (!invalid) {
              setDraft(null);
            }
          }}
        />
        <Select
          className="px-2 py-1"
          aria-label="Unit of the internet speed"
          value={unit}
          onChange={(e) => {
            const next = e.target.value as Unit;
            setPicked(next);
            // The number stays and means the new unit, unless that is no speed a plan can have (500 Gbps): then the speed stays.
            const speed = toMbps(text, next) ?? ispMbps;
            if (speed !== undefined) {
              setDraft(null);
              onChange(speed);
            }
          }}
        >
          {Object.keys(UNITS).map((u) => (
            <option key={u}>{u}</option>
          ))}
        </Select>
        {invalid && (
          <span role="alert" className="text-sm text-bad">
            Give a whole number of Mbps, up to 100 Gbps.
          </span>
        )}
      </div>
    </RowOption>
  );
}
