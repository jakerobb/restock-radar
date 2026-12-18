/**
 * Whether this is the public build (`npm run build:public`, Vite's mode "public"), which reads the snapshot the
 * server publishes instead of the API, and is served from object storage rather than by the server. On its own so
 * tests can pretend to be either.
 */
export const PUBLIC = import.meta.env.MODE === 'public';

/**
 * The pull request this build previews ("460"), or undefined outside a preview. preview.yml passes it to the image
 * build (the Dockerfile's PREVIEW_PR), which sets VITE_PREVIEW_PR for both UI builds; see docs/pr-previews.md. Read
 * when called, not once, so tests can stub it.
 */
export function previewPR(): string | undefined {
  const pr: unknown = import.meta.env.VITE_PREVIEW_PR;
  return typeof pr === 'string' && /^\d+$/.test(pr) ? pr : undefined;
}
