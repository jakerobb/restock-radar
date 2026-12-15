/**
 * Whether this is the public build (`npm run build:public`, Vite's mode "public"), which reads the snapshot the
 * server publishes instead of the API, and is served from object storage rather than by the server. On its own so
 * tests can pretend to be either.
 */
export const PUBLIC = import.meta.env.MODE === 'public'
