import { useNewerBuild } from '../hooks/useNewerBuild';
import { Button } from './ui/Button';

/**
 * Offers a reload once a newer build of the UI is deployed than the one this page runs. It sits over the page's
 * corner rather than in its flow, so it moves nothing on pages laid out to the window's height.
 */
export function NewBuildNotice() {
  const { newer, dismiss } = useNewerBuild();
  if (!newer) {
    return null;
  }
  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-40 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-line bg-surface px-3.5 py-2.5 text-sm shadow-lg sm:left-auto sm:max-w-md"
    >
      <span>A newer version of Restock Radar is available.</span>
      <span className="flex gap-2">
        <Button variant="secondary" className="px-3 py-1" onClick={dismiss}>
          Not now
        </Button>
        <Button className="px-3 py-1" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </span>
    </div>
  );
}
