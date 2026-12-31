import { useMemo, useState } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { isFiltering, mountLines, NO_FILTERS } from '../lib/finderFilters';
import { fastestPort, fitText, labelOf, type IspPort } from '../lib/ispPort';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { findRoles, type ListedRole } from '../lib/roleFinder';
import { lineName, planWithout, rowsWithout, rolesLost } from '../lib/replace';
import type { Hosting } from '../lib/roles';
import {
  APP_NAME,
  appsRun,
  connectionName,
  formatRate,
  gatewayLabel,
  hostedNote,
  isGatewayProduct,
  isWanSwitchLine,
  managedOf,
  ROLE_LABEL,
  shadowPair,
  type HostedRole,
} from '../lib/roles';
import { FinderFilterBar } from './FinderFilterBar';
import { Button } from './ui/Button';
import { FinderCard, FinderFact, FinderOption, MoreOptions, MountsFact, OptionList, ReplacesFact } from './Finder';

const APP_LABEL: Record<string, string> = { network: 'Network', protect: 'Protect', access: 'Access', talk: 'Talk' };

/** What a product does, one thing after another: "5 Gbps gateway, Network controller (50+ devices), Protect controller". */
function roles(r: ListedRole['rows'][number], withName: boolean): string {
  const count = (name: string, noun: string) => {
    const m = managedOf(r.product, r.derived, name);
    return m ? ` (${m.value.toLocaleString('en-US')}${m.plus ? '+' : ''} ${noun})` : '';
  };
  const parts = [
    isGatewayProduct(r.product, r.derived) ? gatewayLabel(r.derived) : null,
    ...appsRun(r.product, r.derived).map(
      (a) =>
        `${APP_LABEL[a]} controller${a === 'network' ? count('managed_devices', 'devices') : a === 'access' ? count('managed_access_hubs', 'hubs') : ''}`,
    ),
  ];
  const what = parts.filter(Boolean).join(', ') || 'no applications listed';
  // The name is already in the line above; it is only repeated to say which of two products does what.
  return withName ? `${r.product.title}: ${what}` : what;
}

/** Why an option stands in for lines of the plan: that they can't be bought now, are too small, are too slow, or have no port for the internet connection. */
function whyReplaced(o: ListedRole): string {
  const small = o.replaces.some((l) => o.undersized.includes(l));
  const slow = o.replaces.some((l) => o.slow.includes(l));
  const portless = o.replaces.some((l) => o.portless.includes(l));
  const reasons = [
    o.replaces.some((l) => ![o.undersized, o.slow, o.portless].some((why) => why.includes(l))) && "can't be bought now",
    small && 'manages too few devices for the plan',
    slow && 'is slower than your internet connection',
    portless && 'has no suitable port for your internet connection',
  ].filter((r) => r !== false);
  // Every reason holds for a single line; for several, each has one of them.
  return reasons.join(o.replaces.length === 1 ? ' and ' : ' or ');
}

function RoleRow({
  o,
  ispMbps,
  ispPort,
  label,
  replacing,
  onAdd,
}: {
  o: ListedRole;
  ispMbps?: number;
  ispPort?: IspPort;
  label?: string;
  /** The name of the line this would take the place of. */ replacing?: string;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
}) {
  const gateway = o.rows.find((r) => isGatewayProduct(r.product, r.derived)) ?? o.rows[0]!;
  const fastest = fastestPort(gateway.derived);
  return (
    <FinderOption
      label={label}
      parts={o.rows.map((r, i) => ({ product: r.product, qty: o.qtys[i] }))}
      cents={o.cents}
      currency={o.currency}
      inStock={o.inStock}
      replacing={replacing}
      onAdd={() => {
        const lines = o.rows.flatMap((r, i) => lineFor(r.product, o.qtys[i] ?? 1) ?? []);
        if (lines.length === o.rows.length) {
          onAdd(
            [...lines, ...mountLines(o.mounts)],
            o.replaces.map((l) => l.view.line),
          );
        }
      }}
    >
      <FinderFact>{o.rows.map((r) => roles(r, o.rows.length > 1)).join(' · ')}</FinderFact>
      {o.qtys.includes(2) && <FinderFact>A shadow mode pair: one takes over if the other fails.</FinderFact>}
      <MountsFact mounts={o.mounts} />
      {o.rows
        .map((r) => hostedNote(r.product))
        .filter(Boolean)
        .map((n) => (
          <FinderFact key={n}>{n}</FinderFact>
        ))}
      {o.unverified && (
        <FinderFact>
          The store doesn't say how many devices it manages, so it can't be shown to manage the plan's.
        </FinderFact>
      )}
      {/* A port of the right kind that is too slow is said below. */}
      {o.speed === 'port' && fastest && ispMbps !== undefined && o.port?.fit !== 'slow' && (
        <FinderFact>
          Its fastest port is {labelOf(fastest)}, slower than your {formatRate(ispMbps)} connection.
        </FinderFact>
      )}
      {o.speed && o.speed !== 'port' && ispMbps !== undefined && (
        <FinderFact>
          {o.speed === 'slower'
            ? `Its IDS/IPS is slower than your ${formatRate(ispMbps)} connection.`
            : `The store doesn't give its IDS/IPS throughput, so it can't be shown to keep up with your ${formatRate(ispMbps)} connection.`}
        </FinderFact>
      )}
      {o.port && ispPort && o.port.fit !== 'ok' && (
        <FinderFact>{fitText(gateway.product.title, o.port, ispPort, connectionName(ispPort, ispMbps))}</FinderFact>
      )}
      <ReplacesFact replaces={o.replaces} why={whyReplaced(o)} />
    </FinderOption>
  );
}

/**
 * Products that, added to the plan, fill the roles (gateway, Network, Access or Talk controller) it lacks. With `replacing`, a line
 * of the plan, it is what the plan would lack without that line; `onHost` is then told whether that role is all it would lack.
 */
export function RoleFinder({
  plan,
  replacing,
  products,
  derived,
  hosting,
  ispMbps,
  ispPort,
  onAdd,
  onHost,
  onClose,
}: {
  plan: DerivedLine[];
  replacing?: DerivedLine;
  products: Product[];
  derived: Derived[];
  hosting: Hosting;
  /** The speed of the plan's internet connection, if given: gateways that keep up with it are preferred. */
  ispMbps?: number;
  /** The kind of port it comes in on, if given: gateways that have one are preferred. */
  ispPort?: IspPort;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
  onHost: (role: HostedRole, only: boolean) => void;
  onClose: () => void;
}) {
  const [others, setFilters] = useState(NO_FILTERS);
  // A pair is replaced by a pair, and a WAN switch is there for one, so then only pairs are offered, until the box is changed.
  const [pairs, setPairs] = useState<boolean | null>(null);
  const wantsPair = useMemo(() => shadowPair(plan) !== null || plan.some(isWanSwitchLine), [plan]);
  const chosen = useMemo(() => ({ ...others, pairs: pairs ?? wantsPair }), [others, pairs, wantsPair]);
  const rows = useMemo(() => rowsWithout(buildCatalog(products, derived), replacing), [products, derived, replacing]);
  const found = useMemo(() => {
    const byRef = new Map(products.map((p) => [productRef(p), p]));
    return findRoles(planWithout(plan, replacing), rows, byRef, hosting, chosen, ispMbps, ispPort);
  }, [plan, replacing, products, rows, hosting, chosen, ispMbps, ispPort]);
  // The box is only there when a gateway is looked for.
  const filters = found.missing.includes('gateway') ? chosen : others;
  const oldName = replacing && lineName(replacing);
  const unneeded = !!replacing && rolesLost(replacing, found.missing).length === 0;
  const extra = found.all.length - found.options.length;
  const what = found.missing.map((r) => ROLE_LABEL[r]).join(', ');

  // What the gateways are chosen for, of the internet connection.
  const wanted = [
    ispMbps !== undefined && `can carry and inspect traffic (IDS/IPS) at your ${formatRate(ispMbps)} or faster`,
    ispPort && `have a port for your ${connectionName(ispPort, ispMbps)}`,
  ]
    .filter(Boolean)
    .join(' and ');

  const heading = replacing ? `What could replace ${oldName}` : `What would fill ${what || 'the gaps'}`;

  return (
    <FinderCard title={heading} plan={plan} onClose={onClose}>
      <p className="hint mt-1">
        {replacing
          ? `Each is checked against the rest of the plan, as if ${oldName} weren't in it.`
          : "Each is added to what's already in the plan."}
        {wanted &&
          found.missing.includes('gateway') &&
          (found.onlySuited ? ` Only gateways that ${wanted} are listed.` : ` Gateways that ${wanted} come first.`)}
      </p>
      {unneeded ? (
        <p className="mt-3 text-sm">
          The rest of the plan needs nothing from {oldName}, so there is nothing to match a replacement against.
        </p>
      ) : (
        <>
          <FinderFilterBar
            filters={filters}
            onChange={(next) => {
              setFilters({ ...next, pairs: false });
              if (next.pairs !== filters.pairs) {
                setPairs(next.pairs);
              }
            }}
            gatewayRows={found.missing.includes('gateway') ? rows : undefined}
          />
          {found.hostable.length > 0 && (
            <div className="mt-3 text-sm">
              <div className="eyebrow">Or self-host it</div>
              <p className="mt-0.5 text-muted">
                You run the controller on a machine of your own. It isn't something you buy, but it goes in the plan as
                an entry, so the checks count it and a shared link keeps it. How many devices it manages isn't checked.
              </p>
              <ul className="mt-1 divide-y divide-line">
                {found.hostable.map((role) => (
                  <li key={role} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
                    <span>{ROLE_LABEL[role]}</span>
                    <Button
                      variant="secondary"
                      className="py-1 text-sm"
                      aria-label={`Self-host ${APP_NAME[role]}`}
                      onClick={() => onHost(role, found.missing.length === 1)}
                    >
                      Self-host
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {found.options.length === 0 ? (
            <p className="mt-3 text-sm">
              Nothing we track{isFiltering(filters) ? ' that fits the filters' : ''} fills {what || 'these roles'}
              {found.missing.length > 1 ? ', alone or as a pair' : ''}, without leaving the plan short of switch ports
              {found.onlySuited && ispMbps !== undefined
                ? ` and with a port and IDS/IPS as fast as your ${formatRate(ispMbps)} connection`
                : ''}
              {found.onlySuited && ispPort ? ` and with a port for your ${connectionName(ispPort, ispMbps)}` : ''}.
            </p>
          ) : (
            <OptionList>
              {found.options.map((o) => (
                <RoleRow
                  key={o.label}
                  o={o}
                  ispMbps={ispMbps}
                  ispPort={ispPort}
                  label={o.label}
                  replacing={oldName}
                  onAdd={onAdd}
                />
              ))}
            </OptionList>
          )}
          {extra > 0 && (
            <MoreOptions summary={<>{found.all.length} would work in all</>}>
              {found.all.map((o) => (
                <RoleRow
                  key={o.rows.map((r) => productRef(r.product)).join('+')}
                  o={o}
                  ispMbps={ispMbps}
                  ispPort={ispPort}
                  replacing={oldName}
                  onAdd={onAdd}
                />
              ))}
            </MoreOptions>
          )}
        </>
      )}
    </FinderCard>
  );
}
