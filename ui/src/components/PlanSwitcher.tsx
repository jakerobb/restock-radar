import { useMemo, useState } from 'react';
import { usePlan } from '../hooks/usePlan';
import { DEFAULT_PLAN_NAME, type LineView } from '../lib/plan';
import { MAX_PLANS, nameTaken, uniqueName } from '../lib/planStore';
import { canConvert, ConvertPlanDialog, type ConvertPlanProps } from './ConvertPlan';
import { Dialog } from './Dialog';
import { MarkOwnedDialog } from './MarkOwnedDialog';
import { NamePlanDialog } from './NamePlanDialog';
import { Button } from './ui/Button';
import { Menu } from './ui/Menu';
import { Select } from './ui/Select';

/** Which plan is being edited, and a menu of what can be done to it as a whole: start, rename, mark as owned, convert, clear or delete one. */
export function PlanSwitcher({
  conversion,
  views,
  empty,
  onCreated,
}: {
  /** The plan, as converting it to another region takes it; absent until the catalog is here. */
  conversion?: ConvertPlanProps;
  /** The plan's lines, as the catalog has them. */
  views: LineView[];
  /** Whether there is nothing in the plan to clear. */
  empty: boolean;
  /** Called when a new plan has been started, which is then the one being edited. */
  onCreated: () => void;
}) {
  const { plans, activeId, name, select, create, rename, markOwned, replace, destroy } = usePlan();
  const [dialog, setDialog] = useState<'new' | 'rename' | 'owned' | 'convert' | 'clear' | 'delete' | null>(null);
  // Alphabetical in the list (with numbers in order: Plan 2 before Plan 10); the plans keep the order they were made in.
  const byName = useMemo(
    () => [...plans].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })),
    [plans],
  );
  const close = () => setDialog(null);
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2">
      <Select
        className="min-w-0 max-w-full py-1 text-sm font-medium"
        value={activeId}
        onChange={(e) => select(e.target.value)}
        aria-label="Which plan"
      >
        {byName.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <Menu
        label="Plan actions"
        className="shrink-0 px-2"
        groups={[
          [
            { label: 'Rename', onSelect: () => setDialog('rename') },
            { label: 'New plan', onSelect: () => setDialog('new'), disabled: plans.length >= MAX_PLANS },
          ],
          [
            {
              label: 'Mark what I own',
              onSelect: () => setDialog('owned'),
              disabled: !conversion || views.length === 0,
            },
            ...(conversion && canConvert(conversion)
              ? [{ label: 'Convert to another region', onSelect: () => setDialog('convert') }]
              : []),
          ],
          [
            { label: 'Clear the plan', onSelect: () => setDialog('clear'), disabled: empty },
            { label: 'Delete', onSelect: () => setDialog('delete') },
          ],
        ]}
      >
        <span aria-hidden>⋯</span>
      </Menu>
      {dialog === 'rename' && (
        <NamePlanDialog
          title="Rename this plan"
          label="Name"
          initial={name}
          submit="Rename"
          taken={(n) => nameTaken(plans, n, activeId)}
          onSubmit={(n) => {
            rename(n);
            close();
          }}
          onClose={close}
        />
      )}
      {dialog === 'new' && (
        <NamePlanDialog
          title="New plan"
          label="Name"
          initial={uniqueName(plans, `Plan ${plans.length + 1}`)}
          submit="Create"
          taken={(n) => nameTaken(plans, n)}
          onSubmit={(n) => {
            close();
            if (create(n) !== null) {
              onCreated();
            }
          }}
          onClose={close}
        />
      )}
      {dialog === 'owned' && (
        <MarkOwnedDialog
          views={views}
          onSave={(owned) => {
            markOwned(owned);
            close();
          }}
          onClose={close}
        />
      )}
      {dialog === 'convert' && conversion && <ConvertPlanDialog {...conversion} onClose={close} />}
      {dialog === 'clear' && (
        <Dialog title="Clear this plan?" onClose={close}>
          <p className="mb-4 text-sm">Everything in “{name}” will be removed. The plan itself stays.</p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Keep it
            </Button>
            <Button
              data-autofocus
              onClick={() => {
                replace([]);
                close();
              }}
            >
              Yes, clear the plan
            </Button>
          </div>
        </Dialog>
      )}
      {dialog === 'delete' && (
        <Dialog title="Delete this plan?" onClose={close}>
          <p className="mb-4 text-sm">
            “{name}” will be gone for good
            {plans.length === 1
              ? ' (you always have a plan, so it will be emptied and named “' + DEFAULT_PLAN_NAME + '” again)'
              : ''}
            .
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Keep it
            </Button>
            <Button
              data-autofocus
              onClick={() => {
                destroy();
                close();
              }}
            >
              Delete
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
