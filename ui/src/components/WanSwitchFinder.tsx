import { useMemo } from 'react';
import type { Derived, Product } from '../api/types';
import { buildCatalog } from '../lib/catalog';
import { productRef } from '../lib/compare';
import { fitText, type IspPort } from '../lib/ispPort';
import { lineFor, type PlanLine } from '../lib/plan';
import type { DerivedLine } from '../lib/planChecks';
import { lineName, planWithout, rowsWithout } from '../lib/replace';
import { formatSpeed } from '../lib/requirements';
import { connectionName, formatRate } from '../lib/roles';
import { findWanSwitches } from '../lib/wanSwitchFinder';
import { FinderCard, FinderFact, FinderOption, OptionList } from './Finder';

const mediaName = (m: string) => (m === 'rj45' ? 'RJ45' : m.toUpperCase());

/** WAN switches to split the internet connection between a shadow mode pair. With `replacing`, a line of the plan, as if that line weren't in it. */
export function WanSwitchFinder({
  plan,
  replacing,
  products,
  derived,
  ispMbps,
  ispPort,
  onAdd,
  onClose,
}: {
  plan: DerivedLine[];
  replacing?: DerivedLine;
  products: Product[];
  derived: Derived[];
  /** The speed of the plan's internet connection, if given. */
  ispMbps?: number;
  /** The kind of port it comes in on, if given. */
  ispPort?: IspPort;
  onAdd: (lines: PlanLine[], replacing: PlanLine[]) => void;
  onClose: () => void;
}) {
  const options = useMemo(
    () =>
      findWanSwitches(
        planWithout(plan, replacing),
        rowsWithout(buildCatalog(products, derived), replacing),
        new Map(products.map((p) => [productRef(p), p])),
        ispMbps,
        ispPort,
      ),
    [plan, replacing, products, derived, ispMbps, ispPort],
  );
  const oldName = replacing && lineName(replacing);
  return (
    <FinderCard title={replacing ? `WAN switches to replace ${oldName}` : 'WAN switches'} plan={plan} onClose={onClose}>
      <p className="hint mt-1">
        A WAN switch takes one internet connection and passes it to both gateways. With more than one connection, you
        need one for each.
      </p>
      {options.length === 0 ? (
        <p className="mt-3 text-sm">We track no {replacing ? 'other ' : ''}WAN switch in your region.</p>
      ) : (
        <OptionList>
          {options.map((o) => (
            <FinderOption
              key={productRef(o.row.product)}
              parts={[{ product: o.row.product }]}
              cents={o.cents}
              currency={o.currency}
              inStock={o.inStock}
              replacing={oldName}
              onAdd={() => {
                const line = lineFor(o.row.product, 1);
                if (line) {
                  onAdd([line], []);
                }
              }}
            >
              {o.link && (
                <FinderFact>
                  Connects to the gateways at up to {formatSpeed(o.link.mbps)}, over {mediaName(o.link.media)}.
                </FinderFact>
              )}
              {o.slow && ispMbps !== undefined && (
                <FinderFact>Slower than your {formatRate(ispMbps)} connection.</FinderFact>
              )}
              {o.port && ispPort && o.port.fit !== 'ok' && !o.slow && (
                <FinderFact>
                  {fitText(o.row.product.title, o.port, ispPort, connectionName(ispPort, ispMbps))}
                </FinderFact>
              )}
              {o.noPort && <FinderFact>The plan has no switch port left for its management port.</FinderFact>}
            </FinderOption>
          ))}
        </OptionList>
      )}
    </FinderCard>
  );
}
