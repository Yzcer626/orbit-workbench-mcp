import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
createServer((req, res) => {
  if (!['/', '/counter.mjs'].includes(req.url)) return res.writeHead(404).end();
  const html = req.url === '/';
  res.setHeader('Content-Type', html ? 'text/html; charset=utf-8' : 'text/javascript');
  res.end(readFileSync(html ? 'index.html' : 'counter.mjs'));
}).listen(4320, '127.0.0.1', () => console.log('Preview: http://127.0.0.1:4320/'));
