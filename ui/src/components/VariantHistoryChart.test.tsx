import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { indexHistory } from '../lib/history';
import { historyResponse, product, variant } from '../test/fixtures';
import { ProductCard } from './ProductCard';

const DAY = 86_400_000;

describe('price and stock charts on a ProductCard', () => {
  const response = historyResponse();
  const until = Date.parse(response.until);
  const iso = (daysAgo: number) => new Date(until - daysAgo * DAY).toISOString();

  const p = product({
    title: 'Camera G6',
    variants: [variant({ id: 'b', title: 'Black' }), variant({ id: 'w', title: 'White' })],
  });
  const history = indexHistory(
    historyResponse({
      ...response,
      variants: [
        {
          region: 'us',
          variant_id: 'b',
          from: iso(20),
          until: response.until,
          points: [
            { time: iso(20), status: 'SoldOut', price_cents: 10000, price_with_surcharges_cents: 10000 },
            { time: iso(10), status: 'Available', price_cents: 9000, price_with_surcharges_cents: 9000 },
          ],
        },
        {
          region: 'us',
          variant_id: 'w',
          from: iso(5),
          until: response.until,
          points: [{ time: iso(5), status: 'ComingSoon', price_cents: null, price_with_surcharges_cents: null }],
        },
      ],
    }),
    until,
  );

  it('puts each variant chart directly beneath its own row', () => {
    render(<ProductCard product={p} showRegion={false} history={history} />);
    const rows = screen.getAllByRole('row').slice(1); // minus the header row
    expect(rows).toHaveLength(4);
    expect(within(rows[0]!).getByText('Black')).toBeInTheDocument();
    expect(within(rows[1]!).getByRole('group', { name: /Camera G6, Black/ })).toBeInTheDocument();
    expect(within(rows[2]!).getByText('White')).toBeInTheDocument();
    expect(within(rows[3]!).getByRole('group', { name: /Camera G6, White/ })).toBeInTheDocument();
  });

  it('colours the background by stock status and draws the price line', () => {
    render(<ProductCard product={p} showRegion={false} history={history} />);
    const black = screen.getByRole('group', { name: /Black/ });
    expect(black.querySelectorAll('rect.fill-stock-out')).toHaveLength(1);
    expect(black.querySelectorAll('rect.fill-stock-in')).toHaveLength(1);
    expect(black.querySelectorAll('path')).toHaveLength(1);
    const white = screen.getByRole('group', { name: /White/ });
    expect(white.querySelectorAll('rect.fill-stock-soon')).toHaveLength(1);
    expect(white.querySelectorAll('path')).toHaveLength(0);
  });

  it('marks each change with a point that describes it on hover', async () => {
    render(<ProductCard product={p} showRegion={false} history={history} />);
    const black = screen.getByRole('group', { name: /Black/ });
    const marker = within(black).getByRole('img', { name: /Sold out → In stock/ });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await userEvent.hover(marker);
    expect(screen.getByRole('tooltip')).toHaveTextContent('Price: $100.00 → $90.00');
    expect(screen.getByRole('tooltip')).toHaveTextContent(new Date(until - 10 * DAY).toLocaleString());
    await userEvent.unhover(marker);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it("shows the key, and draws a variant that didn't change in the window in its current state", () => {
    const none = indexHistory(historyResponse(), Date.now());
    const tracked = product({
      title: 'Camera G6',
      variants: [variant({ id: 'b', title: 'Black', first_seen: iso(40), last_changed: iso(30) })],
    });
    render(<ProductCard product={tracked} showRegion={false} history={none} />);
    expect(screen.getByText('Last 30 days:')).toBeInTheDocument();
    const black = screen.getByRole('group', { name: /Camera G6, Black/ });
    expect(black.querySelectorAll('rect.fill-stock-in')).toHaveLength(1);
    expect(within(black).queryByRole('img')).not.toBeInTheDocument();
  });

  it('shares one point among changes too close together to hover apart, and puts a change with no price on the last one', () => {
    const gap = product({ title: 'Gateway', variants: [variant({ id: 'g', title: 'Default' })] });
    const at = (daysAgo: number, plusMs = 0) => new Date(until - daysAgo * DAY + plusMs).toISOString();
    const h = indexHistory(
      historyResponse({
        ...response,
        variants: [
          {
            region: 'us',
            variant_id: 'g',
            from: at(20),
            until: response.until,
            points: [
              { time: at(20), status: 'Available', price_cents: 10000, price_with_surcharges_cents: 10000 },
              { time: at(10), status: 'SoldOut', price_cents: 10000, price_with_surcharges_cents: 10000 },
              { time: at(10, 60_000), status: 'SoldOut', price_cents: 9000, price_with_surcharges_cents: 9000 },
              { time: at(5), status: '', price_cents: null, price_with_surcharges_cents: null }, // no longer listed
            ],
          },
        ],
      }),
      until,
    );
    render(<ProductCard product={gap} showRegion={false} history={h} />);
    const markers = within(screen.getByRole('group', { name: /Gateway/ })).getAllByRole('img');
    expect(markers).toHaveLength(2);
    expect(markers[0]).toHaveAccessibleName(/In stock → Sold out.*\. .*\$100\.00 → \$90\.00/);
    const cy = (m: HTMLElement) => m.querySelector('circle')!.getAttribute('cy');
    expect(cy(markers[1]!)).toBe(cy(markers[0]!)); // drawn at $90, the last price known
  });

  it('puts a change mid-chart when no price is known either side of it', () => {
    const soon = product({ title: 'Doorbell', variants: [variant({ id: 'd', title: 'Default' })] });
    const h = indexHistory(
      historyResponse({
        ...response,
        variants: [
          {
            region: 'us',
            variant_id: 'd',
            from: iso(20),
            until: response.until,
            points: [
              { time: iso(20), status: 'ComingSoon', price_cents: null, price_with_surcharges_cents: null },
              { time: iso(5), status: 'SoldOut', price_cents: null, price_with_surcharges_cents: null },
            ],
          },
        ],
      }),
      until,
    );
    render(<ProductCard product={soon} showRegion={false} history={h} />);
    const [marker] = within(screen.getByRole('group', { name: /Doorbell/ })).getAllByRole('img');
    expect(marker!.querySelector('circle')!.getAttribute('cy')).toBe('54'); // halfway down the plot: 8 + (120 - 8 - 20) / 2
  });

  it('has no charts or key until history loads', () => {
    render(<ProductCard product={p} showRegion={false} />);
    expect(screen.queryByText('Last 30 days:')).not.toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  describe('with an IntersectionObserver', () => {
    let observed: { callback: IntersectionObserverCallback; target?: Element }[];
    beforeEach(() => {
      observed = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          private readonly entry: { callback: IntersectionObserverCallback; target?: Element };
          constructor(callback: IntersectionObserverCallback) {
            this.entry = { callback };
            observed.push(this.entry);
          }
          observe(target: Element) {
            this.entry.target = target;
          }
          disconnect() {}
        },
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    const comeNear = (i: number) =>
      act(() => {
        const { callback, target } = observed[i]!;
        callback([{ isIntersecting: true, target } as IntersectionObserverEntry], {} as IntersectionObserver);
      });

    it('draws a chart only once it comes near the window', () => {
      render(<ProductCard product={p} showRegion={false} history={history} />);
      expect(screen.queryAllByRole('group', { name: /Camera G6/ })).toHaveLength(0);
      // Its row is still there, keeping a place for it.
      expect(screen.getAllByRole('row')).toHaveLength(5);

      comeNear(0);
      expect(screen.getByRole('group', { name: /Camera G6, Black/ })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /Camera G6, White/ })).not.toBeInTheDocument();
    });

    it('draws every chart before printing', () => {
      render(<ProductCard product={p} showRegion={false} history={history} />);
      act(() => {
        window.dispatchEvent(new Event('beforeprint'));
      });
      expect(screen.getAllByRole('group', { name: /Camera G6/ })).toHaveLength(2);
    });
  });
});
