import express from 'express';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcp } from './mcp.mjs';
import { Provider, mountAuth, sameSecret } from './oauth.mjs';
import { base } from './config.mjs';
import { token, ensure, errorText } from './common.mjs';

function appBase() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    });
    next();
  });
  return app;
}
function rpcApp(w, auth) {
  const app = appBase();
  const { issuer, mcpPort, publicOrigin } = w.cfg;
  const hosts = new Set([new URL(issuer).host, `127.0.0.1:${mcpPort}`, `localhost:${mcpPort}`]);
  app.use((req, res, next) => {
    if (!hosts.has(req.headers.host)) return res.sendStatus(403);
    if (
      !publicOrigin &&
      ('x-forwarded-for' in req.headers || 'forwarded' in req.headers || 'x-forwarded-host' in req.headers)
    )
      return res.sendStatus(403);
    // Never use forwarded headers for URL construction or client identity.
    for (const key of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded'])
      delete req.headers[key];
    if (req.headers.origin && ![issuer, 'https://gemini.google.com'].includes(req.headers.origin))
      return res.sendStatus(403);
    next();
  });
  const check = mountAuth(app, auth);
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.post('/mcp', check, express.json({ limit: '2500kb', inflate: false }), async (req, res) => {
    const api = buildMcp(w);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once('close', () => {
      api.close().catch(() => {});
    });
    await api.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', check, (_req, res) => res.set('Allow', 'POST').sendStatus(405));
  app.use((err, _req, res, _next) => {
    if (!res.headersSent) res.status(err.status || 500).json({ error: 'Request could not be processed' });
  });
  return app;
}
function adminApp(w, key, auth, stdio) {
  const app = appBase();
  const expected = new URL(w.cfg.admin);
  app.use((req, res, next) => {
    if (
      req.headers.host !== expected.host ||
      Object.keys(req.headers).some((k) => k === 'forwarded' || k.startsWith('x-forwarded-')) ||
      (req.headers.origin && req.headers.origin !== expected.origin)
    )
      return res.sendStatus(403);
    next();
  });
  app.use(
    '/api',
    (req, res, next) => {
      if (!sameSecret(req.get('x-orbit-admin'), key)) return res.sendStatus(401);
      next();
    },
    express.json({ limit: '2kb', inflate: false }),
  );
  app.get('/api/state', (_req, res) => res.json({ ...w.state(), stdio }));
  app.post('/api/auth/:mode', (req, res) => {
    ensure(!stdio, 'No HTTP transport in stdio mode');
    if (req.params.mode === 'reset') {
      auth.reset();
      return res.json({ ok: true });
    }
    if (req.params.mode === 'pair') return res.json(auth.makePairing());
    if (req.params.mode === 'local') return res.json(auth.localToken());
    res.sendStatus(404);
  });
  app.post('/api/reviews/:id/:action', async (req, res) => {
    const { id, action } = req.params;
    ensure(['approve', 'deny'].includes(action), 'Invalid decision');
    res.json(await w.decide(id, action === 'approve'));
  });
  app.get('/api/images/:id', async (req, res) => {
    const image = (await w.review(req.params.id)).result?.image;
    ensure(image, 'No screenshot');
    res.json(image);
  });
  app.post('/api/recipes/:name', (req, res) => res.json(w.run(req.params.name)));
  app.get('/api/jobs/:id', async (req, res) => res.json(await w.jobs.logs(req.params.id)));
  app.post('/api/jobs/:id/stop', async (req, res) => res.json(await w.jobs.stop(req.params.id)));
  app.get('/api/notes/:id', (req, res) => res.json(w.note(req.params.id)));
  app.get('/api/checkpoints', (_req, res) => res.json(w.ws.list()));
  app.post('/api/checkpoints/:id', (req, res) =>
    res.json(w.propose({ title: `Restore ${req.params.id}`, checkpoint: req.params.id })),
  );
  app.use(express.static(path.join(base, 'ui'), { etag: false, lastModified: false }));
  app.use((err, _req, res, _next) => {
    if (!res.headersSent) res.status(400).json({ error: errorText(err) });
  });
  return app;
}
function listen(app, port) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}
export async function serve(w, stdio = false) {
  const key = token(),
    auth = new Provider(w.cfg);
  const servers = [];
  const close = async () => {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
    auth.reset();
    await w.close();
  };
  try {
    servers.push(await listen(adminApp(w, key, auth, stdio), w.cfg.adminPort));
    if (!stdio) servers.push(await listen(rpcApp(w, auth), w.cfg.mcpPort));
    return { key, auth, close };
  } catch (err) {
    await close();
    throw err;
  }
}
