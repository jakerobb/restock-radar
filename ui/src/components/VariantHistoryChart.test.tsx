import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { indexHistory } from '../lib/history'
import { historyResponse, product, variant } from '../test/fixtures'
import { ProductCard } from './ProductCard'

const DAY = 86_400_000

describe('price and stock charts on a ProductCard', () => {
  const response = historyResponse()
  const until = Date.parse(response.until)
  const iso = (daysAgo: number) => new Date(until - daysAgo * DAY).toISOString()

  const p = product({
    title: 'Camera G6',
    variants: [variant({ id: 'b', title: 'Black' }), variant({ id: 'w', title: 'White' })],
  })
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
        { region: 'us', variant_id: 'w', from: iso(5), until: response.until, points: [{ time: iso(5), status: 'ComingSoon', price_cents: null, price_with_surcharges_cents: null }] },
      ],
    }),
    until,
  )

  it('puts each variant chart directly beneath its own row', () => {
    render(<ProductCard product={p} showRegion={false} history={history} />)
    const rows = screen.getAllByRole('row').slice(1) // minus the header row
    expect(rows).toHaveLength(4)
    expect(within(rows[0]!).getByText('Black')).toBeInTheDocument()
    expect(within(rows[1]!).getByRole('group', { name: /Camera G6, Black/ })).toBeInTheDocument()
    expect(within(rows[2]!).getByText('White')).toBeInTheDocument()
    expect(within(rows[3]!).getByRole('group', { name: /Camera G6, White/ })).toBeInTheDocument()
  })

  it('colours the background by stock status and draws the price line', () => {
    render(<ProductCard product={p} showRegion={false} history={history} />)
    const black = screen.getByRole('group', { name: /Black/ })
    expect(black.querySelectorAll('rect.fill-stock-out')).toHaveLength(1)
    expect(black.querySelectorAll('rect.fill-stock-in')).toHaveLength(1)
    expect(black.querySelectorAll('path')).toHaveLength(1)
    const white = screen.getByRole('group', { name: /White/ })
    expect(white.querySelectorAll('rect.fill-stock-soon')).toHaveLength(1)
    expect(white.querySelectorAll('path')).toHaveLength(0)
  })

  it('marks each change with a point that describes it on hover', async () => {
    render(<ProductCard product={p} showRegion={false} history={history} />)
    const black = screen.getByRole('group', { name: /Black/ })
    const marker = within(black).getByRole('img', { name: /Sold out → In stock/ })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    await userEvent.hover(marker)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Price: $100.00 → $90.00')
    expect(screen.getByRole('tooltip')).toHaveTextContent(new Date(until - 10 * DAY).toLocaleString())
    await userEvent.unhover(marker)
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  })

  it("shows the key, and draws a variant that didn't change in the window in its current state", () => {
    const none = indexHistory(historyResponse(), Date.now())
    const tracked = product({ title: 'Camera G6', variants: [variant({ id: 'b', title: 'Black', first_seen: iso(40) })] })
    render(<ProductCard product={tracked} showRegion={false} history={none} />)
    expect(screen.getByText('Last 30 days:')).toBeInTheDocument()
    const black = screen.getByRole('group', { name: /Camera G6, Black/ })
    expect(black.querySelectorAll('rect.fill-stock-in')).toHaveLength(1)
    expect(within(black).queryByRole('img')).not.toBeInTheDocument()
  })

  it('has no charts or key until history loads', () => {
    render(<ProductCard product={p} showRegion={false} />)
    expect(screen.queryByText('Last 30 days:')).not.toBeInTheDocument()
    expect(screen.getAllByRole('row')).toHaveLength(3)
  })
})
