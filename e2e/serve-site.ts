import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

// Serves a directory as the public site's host does: files by their path, and
// index.html for any other path without a file extension, so the UI's own
// addresses open directly. Run by serve-site.sh:
//
//   node serve-site.ts <directory> <port>

const types: Record<string, string> = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

const [dir, port] = process.argv.slice(2);
if (!dir || !port) {
  throw new Error('usage: node serve-site.ts <directory> <port>');
}
const root = resolve(dir);

const isFile = (name: string) => statSync(name, { throwIfNoEntry: false })?.isFile() ?? false;

createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  let file = join(root, path);
  if (!isFile(file) && extname(path) === '') {
    file = join(root, 'index.html');
  }
  // join() has resolved any "..", so this holds only for what is under the root.
  if (!file.startsWith(root + sep) || !isFile(file)) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}).listen(Number(port), '127.0.0.1');
