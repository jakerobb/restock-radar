import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openMe, renderRoute, stubFetch } from '../test/render';

afterEach(() => vi.unstubAllGlobals());

describe('AboutPage', () => {
  it('renders at /about', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } });
    renderRoute('/about');
    expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Restock Radar/ })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'several recommended setups' })).toHaveAttribute(
      'href',
      '/recommendations',
    );
  });

  it('has FAQ, Privacy Policy and Contact tabs, each with its own address', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } });
    const user = userEvent.setup();
    renderRoute('/about');
    const tabs = await screen.findByRole('navigation', { name: 'About' });
    expect(within(tabs).getByRole('link', { name: 'FAQ' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/about/privacy');
    expect(within(tabs).getByRole('link', { name: 'Contact' })).toHaveAttribute('href', '/about/contact');
    // The nav bar's About stays current under every tab.
    expect(
      within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('link', { name: 'About' }),
    ).toHaveAttribute('aria-current');

    // The FAQ links to the other tabs.
    await user.click(screen.getByRole('link', { name: 'reach out' }));
    expect(await screen.findByRole('link', { name: 'u/itsjakerobb on Reddit' })).toBeInTheDocument();
    expect(within(tabs).getByRole('link', { name: 'Contact' })).toHaveAttribute('aria-current', 'page');
    expect(
      within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('link', { name: 'About' }),
    ).toHaveAttribute('aria-current');
  });

  it('shows the privacy policy, pointing to the public site for alerts', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } });
    const user = userEvent.setup();
    renderRoute('/about');
    await user.click(await screen.findByRole('link', { name: 'privacy policy' }));
    expect(await screen.findByRole('heading', { name: 'Deleting it all' })).toBeInTheDocument();
    for (const a of screen.getAllByRole('link', { name: 'Alerts page' })) {
      expect(a).toHaveAttribute('href', 'https://restock-radar.dev/alerts');
    }
    expect(screen.getAllByRole('link', { name: /reach me|Get in touch/ }).map((a) => a.getAttribute('href'))).toEqual([
      '/about/contact',
      '/about/contact',
    ]);
  });

  it('sends /privacy to the Privacy Policy tab', async () => {
    stubFetch({ 'GET /v1/me': { body: openMe() } });
    renderRoute('/privacy');
    expect(await screen.findByRole('heading', { name: 'The short version' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('aria-current', 'page');
  });
});
