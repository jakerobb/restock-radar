import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { historyResponse, product, productsResponse, variant } from './test/fixtures';
import { renderRoute, stubFetch } from './test/render';

/** jsdom has no matchMedia; stub one that reports every min-width query as matching (a desktop) or not (a phone). */
function stubViewport(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: desktop,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

beforeEach(() => stubViewport(true));

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('App', () => {
  it('shows products with grouped variants, the last sync time, and pending items', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({
              id: 'p1',
              title: 'Camera G6',
              variants: [variant({ id: 'a', title: 'Black' }), variant({ id: 'b', title: 'White' })],
            }),
            product({
              id: 'p2',
              title: 'Gateway',
              variants: [variant({ id: 'c', title: 'Default', sku: 'UCG-Fiber', status: 'SoldOut' })],
            }),
          ],
          pending: [{ region: 'us', slug: 'waiting-slug' }],
        }),
      },
    });
    renderRoute('/catalog');

    expect(await screen.findByRole('heading', { name: /Camera G6/ })).toBeInTheDocument();
    expect(screen.getByText(/Last synced/)).toBeInTheDocument();
    expect(screen.getByText(/2 products/)).toBeInTheDocument();
    expect(screen.queryByText('UCG-Fiber')).not.toBeInTheDocument(); // a name that is only the SKU gets no column
    expect(screen.getAllByText('Variant')).toHaveLength(1); // the other product's
    expect(screen.getByText('us/waiting-slug')).toBeInTheDocument();
  });

  it('says so before the first sync', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': { body: productsResponse({ last_sync: null, products: [] }) },
    });
    renderRoute('/catalog');
    expect(await screen.findByText(/Not synced yet/)).toBeInTheDocument();
    expect(screen.getByText(/No products tracked yet/)).toBeInTheDocument();
  });

  it('offers a retry when the API is down', async () => {
    stubFetch({ 'GET /v1/products': { status: 500, body: { error: 'boom' } } });
    renderRoute('/catalog');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load products.");
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  describe('history range', () => {
    const routes = () => ({
      'GET /v1/products': { body: productsResponse({ products: [product({ id: 'p1', title: 'Camera G6' })] }) },
      'GET /v1/history?days=7': { body: historyResponse() },
      'GET /v1/history?days=30': { body: historyResponse() },
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/history?days=365': { body: historyResponse() },
    });
    const historyCalls = (calls: { key: string }[]) => calls.map((c) => c.key).filter((k) => k.includes('/v1/history'));

    it('defaults to 90 days', async () => {
      const calls = stubFetch(routes());
      renderRoute('/catalog');
      await screen.findByRole('heading', { name: /Camera G6/ });
      expect(screen.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'true');
      expect(historyCalls(calls)).toEqual(['GET /v1/history?days=90']);
    });

    it('switches range in place and remembers it', async () => {
      const calls = stubFetch(routes());
      renderRoute('/catalog');
      await screen.findByRole('heading', { name: /Camera G6/ });

      await userEvent.click(screen.getByRole('button', { name: '7 days' }));

      expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'false');
      await waitFor(() => expect(historyCalls(calls)).toContain('GET /v1/history?days=7'));
      expect(screen.getByRole('heading', { name: /Camera G6/ })).toBeInTheDocument();
      expect(window.localStorage.getItem('restock-radar.history-days')).toBe('7');
    });

    it('starts on the remembered range', async () => {
      window.localStorage.setItem('restock-radar.history-days', '365');
      const calls = stubFetch(routes());
      renderRoute('/catalog');
      await screen.findByRole('heading', { name: /Camera G6/ });
      expect(screen.getByRole('button', { name: '1 year' })).toHaveAttribute('aria-pressed', 'true');
      expect(historyCalls(calls)).toEqual(['GET /v1/history?days=365']);
    });
  });

  it('filters by tag, combining tags and clearing them', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'AI Port', tags: ['black-friday', 'feature:color-black', 'feature:poe'] }),
            product({ id: 'p2', title: 'Dome Camera', tags: ['feature:color-black', 'feature:poe'] }),
            product({ id: 'p3', title: 'Plain Switch', tags: [] }),
            product({ id: 'p4', title: 'Sale Hub', tags: ['black-friday'] }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /AI Port/ });

    const tags = screen.getByRole('group', { name: 'Filter by tag' });
    expect(tags).toHaveTextContent('black-friday');
    expect(tags).toHaveTextContent('feature');

    // Prefixed tags sit behind one chip per prefix, which pops up checkboxes.
    expect(screen.queryByRole('checkbox', { name: /color-black/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^feature/ }));
    await user.click(screen.getByRole('checkbox', { name: /^color-black/ }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox', { name: /color-black/ })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Dome Camera/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Plain Switch/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^black-friday/ }));
    expect(screen.getByRole('heading', { name: /AI Port/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Dome Camera/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Sale Hub/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Clear 2 tags/ }));
    expect(screen.getByRole('heading', { name: /Plain Switch/ })).toBeInTheDocument();
  });

  it('collapses a long tag list but keeps chosen tags visible, and searches it', async () => {
    const many = Array.from({ length: 30 }, (_, i) => `tag-${String(i).padStart(2, '0')}`);
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'Gadget', tags: [...many, 'black-friday'] }),
            product({ id: 'p2', title: 'Gizmo', tags: [...many, 'black-friday'] }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /Gadget/ });

    const toggle = screen.getByRole('button', { name: /Tags/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /^black-friday/ })).toBeInTheDocument();

    await user.click(toggle); // collapse: nothing chosen, so no chips
    expect(screen.queryByRole('button', { name: /^black-friday/ })).not.toBeInTheDocument();
    await user.click(toggle);
    await user.type(screen.getByRole('searchbox', { name: 'Search tags' }), 'black');
    await user.click(screen.getByRole('button', { name: /^black-friday/ }));
    expect(screen.queryByRole('button', { name: /^tag-01/ })).not.toBeInTheDocument();

    await user.click(toggle); // collapse again: the chosen tag stays
    expect(screen.getByRole('button', { name: /^black-friday/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('tag filter on a phone', () => {
  it('starts collapsed and expands on demand', async () => {
    stubViewport(false);
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'AI Port', tags: ['shared'] }),
            product({ id: 'p2', title: 'Dome Camera', tags: ['shared'] }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /AI Port/ });
    const toggle = screen.getByRole('button', { name: /Tags/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /^shared/ })).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByRole('button', { name: /^shared/ })).toBeInTheDocument();
  });
});

describe('tag order', () => {
  it('lists groups first, then plain tags, with empty chips last', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'Gadget', tags: ['zeta', 'alpha', 'type:a', 'type:b'] }),
            product({ id: 'p2', title: 'Gizmo', tags: ['zeta', 'alpha', 'type:a', 'type:b'] }),
            product({ id: 'p3', title: 'Widget', tags: ['gone', 'color:x', 'color:y'] }),
            product({ id: 'p4', title: 'Widgy', tags: ['gone', 'color:x', 'color:y'] }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /Gadget/ });
    const names = () =>
      within(screen.getByRole('group', { name: 'Filter by tag' }))
        .getAllByRole('button')
        .map((b) => b.textContent ?? '')
        .filter((t) => /^(color|type|alpha|zeta|gone)/.test(t))
        .map((t) => /^[a-z]+/.exec(t)?.[0]);
    expect(names()).toEqual(['color', 'type', 'alpha', 'gone', 'zeta']);
    await user.type(screen.getByRole('searchbox', { name: 'Search products and variants' }), 'Gizmo');
    expect(names()).toEqual(['type', 'alpha', 'zeta', 'color', 'gone']);
  });
});

describe('single-product tags', () => {
  it('are hidden from the tag filter', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'AI Port', tags: ['shared', 'lonely'] }),
            product({ id: 'p2', title: 'Dome Camera', tags: ['shared'] }),
          ],
        }),
      },
    });
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /AI Port/ });
    const tags = screen.getByRole('group', { name: 'Filter by tag' });
    expect(tags).toHaveTextContent('shared');
    expect(tags).not.toHaveTextContent('lonely');
  });
});

describe('filter column toggle', () => {
  it('shows and hides the filter column', async () => {
    localStorage.clear();
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': { body: productsResponse({ products: [product({ id: 'p1', title: 'AI Port' })] }) },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /AI Port/ });
    const toggle = screen.getByRole('button', { name: 'Hide Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Show Filters' })).toHaveAttribute('aria-expanded', 'false');
    localStorage.clear();
  });
});

describe('search in the address', () => {
  const products = () =>
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [product({ id: 'p1', title: 'Alpha' }), product({ id: 'p2', title: 'Beta' })],
        }),
      },
    });

  it('starts with the words a link brings, and keeps what is typed in the address', async () => {
    products();
    const user = userEvent.setup();
    const { router } = renderRoute('/catalog?q=beta');
    await screen.findByRole('heading', { name: /Beta/ });
    expect(screen.queryByRole('heading', { name: /Alpha/ })).toBeNull();
    const box = screen.getByRole('searchbox', { name: 'Search products and variants' });
    expect(box).toHaveValue('beta');
    await user.clear(box);
    expect(await screen.findByRole('heading', { name: /Alpha/ })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({});
    await user.type(box, 'alp');
    expect(router.state.location.search).toEqual({ q: 'alp' });
  });

  it('shows the filter column, where the words are, even when it was hidden, without forgetting that', async () => {
    localStorage.setItem('restock-radar.sidebar-open', 'false');
    products();
    renderRoute('/catalog?q=beta');
    await screen.findByRole('heading', { name: /Beta/ });
    expect(screen.getByRole('button', { name: 'Hide Filters' })).toHaveAttribute('aria-expanded', 'true');
    expect(localStorage.getItem('restock-radar.sidebar-open')).toBe('false');
  });
});

describe('tag counts', () => {
  it('follow the search, type and in-stock filters', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'Alpha', tags: ['sale', 'feature:4k', 'feature:poe'] }),
            product({ id: 'p2', title: 'Alpha Two', tags: ['sale', 'feature:4k'] }),
            product({ id: 'p3', title: 'Beta', tags: ['sale', 'feature:poe'] }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /Alpha Two/ });
    expect(screen.getByRole('button', { name: /^sale 3/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^feature 3/ })).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search products and variants' }), 'beta');
    expect(screen.getByRole('button', { name: /^sale 1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^feature 1/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^feature/ }));
    expect(screen.getByRole('checkbox', { name: /^poe\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /^4k\s*0/ })).toBeInTheDocument();
  });
});

describe('type counts', () => {
  it('follow the search and other filters', async () => {
    stubFetch({
      'GET /v1/history?days=90': { body: historyResponse() },
      'GET /v1/products': {
        body: productsResponse({
          products: [
            product({ id: 'p1', title: 'Alpha Cam', type: 'Cameras' }),
            product({ id: 'p2', title: 'Alpha Hub', type: 'Gateways' }),
            product({ id: 'p3', title: 'Beta Hub', type: 'Gateways' }),
          ],
        }),
      },
    });
    const user = userEvent.setup();
    renderRoute('/catalog');
    await screen.findByRole('heading', { name: /Alpha Cam/ });
    expect(screen.getByRole('button', { name: /^All\s*3/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Gateways\s*2/ })).toBeInTheDocument();

    await user.type(screen.getByRole('searchbox', { name: 'Search products and variants' }), 'alpha');
    expect(screen.getByRole('button', { name: /^All\s*2/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Gateways\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Cameras\s*1/ })).toBeInTheDocument();

    // Choosing a type doesn't change the counts of the others.
    await user.click(screen.getByRole('button', { name: /^Gateways/ }));
    expect(screen.getByRole('button', { name: /^Cameras\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^All\s*2/ })).toBeInTheDocument();
  });
});
