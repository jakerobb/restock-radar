import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openMe, renderRoute, stubFetch } from '../test/render';

afterEach(() => vi.unstubAllGlobals());

// jsdom applies no CSS, so the bar's links are always there; the ☰ menu is a second set once opened.
const setup = async (path: string) => {
  stubFetch({ 'GET /v1/me': { body: openMe() } });
  renderRoute(path);
  const bar = await screen.findByRole('navigation', { name: 'Pages' });
  return { user: userEvent.setup(), bar, button: screen.getByRole('button', { name: 'Menu' }) };
};

const names = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .map((a) => a.textContent);
const marked = (nav: HTMLElement) =>
  within(nav)
    .getAllByRole('link')
    .filter((a) => a.hasAttribute('aria-current'))
    .map((a) => a.textContent);

const ALL = ['Home', 'Catalog', 'Compare', 'Finder', 'Plan', 'Events', 'Recommendations', 'Status', 'About'];

describe('NavBar', () => {
  it.each([
    ['/', 'Home'],
    ['/catalog', 'Catalog'],
    ['/compare', 'Compare'],
    ['/find', 'Finder'],
    ['/plan', 'Plan'],
    ['/events', 'Events'],
    ['/recommendations', 'Recommendations'],
    ['/status', 'Status'],
    ['/about', 'About'],
    ['/p/us/widget', 'Catalog'],
  ])('lists every page at %s and marks %s', async (path, label) => {
    const { bar } = await setup(path);
    expect(names(bar)).toEqual(ALL);
    expect(marked(bar)).toEqual([label]);
  });

  it('moves the mark when another page is chosen', async () => {
    const { user, bar } = await setup('/about');
    await user.click(within(bar).getByRole('link', { name: 'Status' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Status' })).toBeInTheDocument();
    expect(marked(bar)).toEqual(['Status']);
  });

  it('offers the same pages in the ☰ menu, which closes on Escape, on a click elsewhere and on choosing one', async () => {
    const { user, button } = await setup('/about');
    const menu = () => screen.queryByRole('navigation', { name: 'Menu' });

    await user.click(button);
    expect(names(menu()!)).toEqual(ALL);
    expect(marked(menu()!)).toEqual(['About']);
    await user.keyboard('{Escape}');
    expect(menu()).not.toBeInTheDocument();
    expect(button).toHaveFocus();

    await user.click(button);
    await user.click(document.body);
    expect(menu()).not.toBeInTheDocument();

    await user.click(button);
    await user.click(within(menu()!).getByRole('link', { name: 'About' }));
    expect(menu()).not.toBeInTheDocument();
  });
});

describe('NavBar in a PR preview', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('names the PR in place of the logo and name', async () => {
    vi.stubEnv('VITE_PREVIEW_PR', '460');
    await setup('/about');
    const home = screen.getByRole('link', { name: 'PR #460' });
    expect(home).toHaveAttribute('href', '/');
    expect(within(home).queryByRole('img', { hidden: true })).toBeNull();
    expect(screen.queryByText('Restock Radar')).toBeNull();
  });

  it('opens a menu from the badge on the home page, to the other site and the PR', async () => {
    vi.stubEnv('VITE_PREVIEW_PR', '460');
    const { user } = await setup('/');
    const badge = screen.getByRole('button', { name: 'PR #460' });
    const menu = () => screen.queryByRole('navigation', { name: 'Preview' });
    expect(screen.queryByRole('link', { name: 'PR #460' })).toBeNull();
    expect(menu()).toBeNull();

    await user.click(badge);
    expect(badge).toHaveAttribute('aria-expanded', 'true');
    expect(within(menu()!).getByRole('link', { name: 'Switch to the public site' })).toHaveAttribute(
      'href',
      'https://pr460-restock-radar-dev.jakerobb.org/',
    );
    expect(within(menu()!).getByRole('link', { name: 'Back to PR #460 on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/jakerobb/restock-radar/pull/460',
    );

    await user.keyboard('{Escape}');
    expect(menu()).toBeNull();
    expect(badge).toHaveFocus();
  });

  it('shows the name outside a preview', async () => {
    await setup('/about');
    expect(screen.getByRole('link', { name: 'Restock Radar' })).toBeInTheDocument();
  });
});
