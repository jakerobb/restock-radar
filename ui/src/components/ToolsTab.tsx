import { useBackUp } from '../api/queries';
import { formatBytes } from '../lib/format';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

/** Things an admin may have the server do on demand. */
export function ToolsTab() {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <BackupCard />
    </div>
  );
}

function BackupCard() {
  const backUp = useBackUp();
  return (
    <Card title="Database backup">
      <p className="hint mt-1">
        Backs up the database now instead of waiting for the next scheduled backup, which then comes one full interval
        after this one. Only the newest few are kept, so the oldest may be deleted to make room.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          variant="secondary"
          className="px-3 text-sm"
          disabled={backUp.isPending}
          onClick={() => backUp.mutate()}
        >
          {backUp.isPending ? 'Backing up…' : 'Back up now'}
        </Button>
        {backUp.isSuccess && (
          <span role="status" className="hint wrap-anywhere">
            Saved {backUp.data.file} ({formatBytes(backUp.data.bytes)}).
          </span>
        )}
        {backUp.isError && (
          <span role="alert" className="text-sm text-bad">
            {backUp.error.message}
          </span>
        )}
      </div>
    </Card>
  );
}
