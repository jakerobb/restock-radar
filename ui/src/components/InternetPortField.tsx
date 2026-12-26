import { cleanIspPort } from '../lib/plan';
import type { IspPort } from '../lib/ispPort';
import { Select } from './ui/Select';

/** The kind of port the plan's internet connection comes in on. */
export function InternetPortField({
  ispPort,
  onChange,
}: {
  ispPort: IspPort | undefined;
  onChange: (ispPort: IspPort | undefined) => void;
}) {
  return (
    <label className="mt-1 flex items-center gap-2">
      Comes in on
      <Select className="px-2 py-1" value={ispPort ?? ''} onChange={(e) => onChange(cleanIspPort(e.target.value))}>
        <option value="">Not given</option>
        <option value="rj45">RJ45 (copper)</option>
        <option value="sfp">SFP (fiber)</option>
      </Select>
    </label>
  );
}
