// Explicit, interactive Windows smoke test; never called by npm test or by MCP.
import http from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import assert from 'node:assert/strict';
import { base } from '../src/startup/config.mjs';

assert.equal(process.platform, 'win32');
let hits = 0;
const server = http.createServer((req, res) => {
  if (req.url !== '/orbit-browser-check') return res.writeHead(404).end();
  hits++;
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end(
    '<title>Orbit Browser Check</title><h2>Orbit Browser Check</h2>Local navigation OK. You can close this tab.',
  );
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  for (const expected of ['opened', 'reused']) {
    const before = performance.now();
    const { stdout } = await promisify(execFile)(
      path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        path.join(base, 'platform', 'windows', 'antigravity.ps1'),
        '-OrbitPanel',
        '-ReuseTab',
        '-SmokePort',
        String(server.address().port),
      ],
      { windowsHide: true, timeout: 65000 },
    );
    const [status, panel] = stdout.trim().split('|');
    console.log(
      'Antigravity:',
      status,
      'Orbit:',
      panel,
      'loopback requests:',
      hits,
      Math.round(performance.now() - before) + 'ms',
    );
    assert.equal(status, expected);
    assert.ok(['opened', 'reused', 'missing'].includes(panel));
    assert.equal(hits, 1);
  }
} finally {
  server.close();
  server.closeAllConnections();
}
