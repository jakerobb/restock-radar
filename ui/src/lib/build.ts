/*
 * Which build of the UI a page is running, and which one is deployed now. A page left open keeps reading fresh data
 * but runs the code it loaded with, so it can go on for days without what has shipped since.
 *
 * Vite names everything it builds by its content, and index.html loads the build's entry script and stylesheet by
 * those names, so they identify the build: any change to the code changes the entry's name. A rebuild of the same
 * code keeps them, so a release that changes only the server asks no one to reload.
 */

/** The fingerprinted files `doc` loads, sorted and joined: empty where it loads none, as under `npm run dev`. */
export function buildOf(doc: Document): string {
  const refs = [...doc.querySelectorAll<HTMLScriptElement>('script[src]')].map((s) => s.getAttribute('src') ?? '');
  refs.push(
    ...[...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]')].map(
      (l) => l.getAttribute('href') ?? '',
    ),
  );
  return refs
    .filter((r) => r.includes('/assets/'))
    .sort()
    .join(' ');
}

/** The build this page runs. */
export const runningBuild = (): string => buildOf(document);

/**
 * The build deployed now, read from index.html. Both the LAN server and the public site serve it to be revalidated
 * on every read, so this asks for it past the browser's cache. Empty when what came back isn't the UI's page.
 */
export async function deployedBuild(): Promise<string> {
  const res = await fetch('/index.html', { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Couldn't read index.html (${res.status})`);
  }
  return buildOf(new DOMParser().parseFromString(await res.text(), 'text/html'));
}
