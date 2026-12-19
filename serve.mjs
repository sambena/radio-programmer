// Tiny static server for local use. Web Bluetooth needs https or localhost.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const port = Number(process.env.PORT || 5180);

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  if (path.includes('..') || !(['', 'index.html', 'app.css', 'sw.js', 'icon.svg', 'manifest.webmanifest'].includes(path) || path.startsWith('src'))) { res.writeHead(404).end(); return; }
  try {
    const file = join(root, path || 'index.html');
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(await readFile(file));
  } catch { res.writeHead(404).end(); }
}).listen(port, '127.0.0.1', () => console.log(`Radio Programmer on http://127.0.0.1:${port}`));
