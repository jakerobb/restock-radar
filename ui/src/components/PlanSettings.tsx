import { useId, type ReactNode } from 'react';
import { ISP_PORT_NAME, type Internet } from '../lib/ispPort';
import { formatRate } from '../lib/roles';
import { OptionsToggle } from './PlanRow';

const internetWords = ({ mbps, port }: Internet): string =>
  [
    mbps === undefined ? 'Internet' : `${formatRate(mbps)} internet`,
    ...(port ? [`on ${ISP_PORT_NAME[port]}`] : []),
  ].join(' ');

/**
 * What the owner has said about the plan as a whole, which its checks and finders go by: the internet connection, and how long
 * to keep footage. In words, as in the plan's rows, which open the fields. Without fields (a shared plan) it says only what was given.
 */
export function PlanSettings({
  internet,
  keepDays,
  asksInternet,
  asksFootage,
  open,
  onToggle,
  children,
}: {
  internet: Internet;
  keepDays: number | undefined;
  /** Whether anything in the plan has to do with the internet connection. */
  asksInternet: boolean;
  /** Whether anything in the plan has to do with footage. */
  asksFootage: boolean;
  open: boolean;
  onToggle: () => void;
  /** The fields, as RowOptions; none for a plan that can't be changed. */
  children?: ReactNode;
}) {
  const panel = useId();
  const given = internet.mbps !== undefined || internet.port !== undefined;
  const words = [
    ...(given ? [internetWords(internet)] : asksInternet && children ? ['Internet speed not given'] : []),
    ...(keepDays !== undefined
      ? [`${keepDays} ${keepDays === 1 ? 'day' : 'days'} of footage`]
      : asksFootage && children
        ? ['No footage target']
        : []),
  ].join(' · ');
  if (words === '') {
    return null;
  }
  if (!children) {
    return <p className="text-xs text-muted">{words}</p>;
  }
  return (
    <div>
      <OptionsToggle name="the whole plan" words={words} open={open} panel={panel} onToggle={onToggle} />
      {open && (
        <div
          id={panel}
          role="group"
          aria-label="Options for the whole plan"
          className="mt-2 grid max-w-[28rem] grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-lg border border-line p-3 text-sm"
        >
          {children}
        </div>
      )}
    </div>
  );
}
