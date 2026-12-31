import { useId } from 'react';
import { cleanIspPort } from '../lib/plan';
import type { IspPort } from '../lib/ispPort';
import { RowOption } from './PlanRow';
import { Select } from './ui/Select';

/** The kind of port the plan's internet connection comes in on. */
export function InternetPortField({
  ispPort,
  onChange,
}: {
  ispPort: IspPort | undefined;
  onChange: (ispPort: IspPort | undefined) => void;
}) {
  const id = useId();
  return (
    <RowOption label="Comes in on" htmlFor={id}>
      <Select
        id={id}
        className="min-w-0 px-2 py-1"
        value={ispPort ?? ''}
        onChange={(e) => onChange(cleanIspPort(e.target.value))}
      >
        <option value="">Not given</option>
        <option value="rj45">RJ45 (copper)</option>
        <option value="sfp">SFP (fiber)</option>
      </Select>
    </RowOption>
  );
}
