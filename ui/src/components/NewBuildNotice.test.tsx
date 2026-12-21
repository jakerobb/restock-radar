import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { buildOf } from '../lib/build';
import { renderWithClient } from '../test/render';
import { NewBuildNotice } from './NewBuildNotice';

const page = (script: string, css: string) =>
  `<!doctype html><html><head><link rel="icon" href="/favicon.svg" /><script type="module" crossorigin src="${script}"></script><link rel="stylesheet" crossorigin href="${css}"><link rel="manifest" href="/manifest.webmanifest"></head><body><div id="root"></div></body></html>`;

/** Makes this document load a build's files, as a page served a build does. */
function runBuild(script: string, css: string) {
  document.head.innerHTML = `<script type="module" src="${script}"></script><link rel="stylesheet" href="${css}">`;
}

function serve(html: string) {
  const fn = vi.fn(async () => new Response(html, { headers: { 'Content-Type': 'text/html' } }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => {
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('buildOf', () => {
  it('names a build by the fingerprinted files it loads, whatever their order', () => {
    const a = new DOMParser().parseFromString(page('/assets/index-A.js', '/assets/index-B.css'), 'text/html');
    const b = new DOMParser().parseFromString(
      '<link rel="stylesheet" href="/assets/index-B.css"><script type="module" src="/assets/index-A.js"></script>',
      'text/html',
    );
    expect(buildOf(a)).toBe('/assets/index-A.js /assets/index-B.css');
    expect(buildOf(b)).toBe(buildOf(a));
  });

  it('is empty for a page that loads no build, as under npm run dev', () => {
    const dev = new DOMParser().parseFromString('<script type="module" src="/src/main.tsx"></script>', 'text/html');
    expect(buildOf(dev)).toBe('');
  });
});

describe('NewBuildNotice', () => {
  it('offers a reload once a newer build is deployed', async () => {
    runBuild('/assets/index-old.js', '/assets/index-old.css');
    const fetch = serve(page('/assets/index-new.js', '/assets/index-old.css'));
    renderWithClient(<NewBuildNotice />);
    expect(await screen.findByText('A newer version of Restock Radar is available.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith('/index.html', { cache: 'no-cache' });
  });

  it('says nothing while the deployed build is the one running', async () => {
    runBuild('/assets/index-same.js', '/assets/index-same.css');
    const fetch = serve(page('/assets/index-same.js', '/assets/index-same.css'));
    renderWithClient(<NewBuildNotice />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it("doesn't check under npm run dev, which runs no build", () => {
    const fetch = serve(page('/assets/index-new.js', '/assets/index-new.css'));
    renderWithClient(<NewBuildNotice />);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('says nothing when what comes back is not the UI page', async () => {
    runBuild('/assets/index-old.js', '/assets/index-old.css');
    const fetch = serve('<html><body>Not found</body></html>');
    renderWithClient(<NewBuildNotice />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('goes away when put off', async () => {
    runBuild('/assets/index-old.js', '/assets/index-old.css');
    serve(page('/assets/index-new.js', '/assets/index-new.css'));
    renderWithClient(<NewBuildNotice />);
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
