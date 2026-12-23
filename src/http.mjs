import fs from 'node:fs';
import { lockWorkspace, save, load, token, ensure, errorText } from './common.mjs';
import { Startup, pinProfile } from './startup.mjs';
import { diagnostics } from './system.mjs';
import express from 'express';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcp } from './mcp.mjs';
import { Provider, mountAuth, sameSecret } from './oauth.mjs';
import { initializeEndpoint, oauthEnabled, saveEndpoint } from './endpoint.mjs';
import { base } from './config.mjs';
import { preferredLocale, saveLocale } from './preferences.mjs';
import { supportedLocale, translator } from '../ui/i18n.js';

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
function rpcApp(app, w, auth) {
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
  const mcp = new RegExp(`^${auth.resource.pathname}$`);
  app.all('/mcp', (_req, res) => res.sendStatus(404));
  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.post(mcp, check, express.json({ limit: '2500kb', inflate: false }), async (req, res) => {
    const session = req.auth.extra.sessionId;
    ensure(w.sessions.has(session), 'Session expired');
    // HTTP 200 alone includes discovery, JSON-RPC errors and failed tool calls.
    let tool;
    res.once('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300)
        auth.received(req.auth.extra, res.statusCode === 200 ? tool : undefined);
    });
    const api = buildMcp(w, session, (name) => {
      tool = name;
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once('close', () => {
      if (!res.writableEnded && req.body?.params?.name === 'handoff_read') w.history.cancel(session);
      api.close().catch(() => {});
    });
    await api.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all(mcp, check, (_req, res) => res.set('Allow', 'POST').sendStatus(405));
  app.use((err, _req, res, _next) => {
    if (!res.headersSent) res.status(err.status || 500).json({ error: 'Request could not be processed' });
  });
}
function adminApp(app, w, key, auth, stdio, panel, stop, startup, funnel) {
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
  app.get('/panel/status', (req, res) => {
    if (!panel.key || !sameSecret(req.get('x-orbit-panel'), panel.key)) return res.sendStatus(401);
    const { projectId, root, remote, readOnly, reviews, jobs, sessions, artifacts } = w.state();
    const chosen = sessions.find((s) => s.id === panel.session);
    if (!chosen) return res.sendStatus(403);
    res.json({
      projectId,
      locale: preferredLocale(w.cfg.storage),
      project: path.basename(root),
      remote,
      readOnly,
      permissions: chosen.permissions,
      reviews: reviews
        .slice(0, 18)
        .map(({ id, kind, at, status, verification }) => ({ id, kind, at, status, verification })),
      jobs,
      artifacts: artifacts.map(({ kind, at }) => ({ kind, at })),
      checkpoints: w.ws.list().map(({ id, status, at }) => ({ id, status, at })),
      selected: chosen.branch ? { id: chosen.branch.slice(0, 8), type: 'Bound conversation' } : null,
    });
  });
  app.post('/console/session', (req, res) => {
    if (req.headers.origin !== expected.origin || !startup?.consumeTicket(req.get('x-orbit-ticket')))
      return res.sendStatus(401);
    res.json({ key });
  });
  app.use(
    '/api',
    (req, res, next) => {
      if (!sameSecret(req.get('x-orbit-admin'), key)) return res.sendStatus(401);
      const locale = req.get('x-orbit-locale');
      req.orbitLocale = supportedLocale(locale) ? locale : preferredLocale(w.cfg.storage) || 'zh-CN';
      next();
    },
    express.json({ limit: '512kb', inflate: false }),
  );
  app.get('/api/state', (req, res) => {
    auth.prune();
    const locale = preferredLocale(w.cfg.storage);
    res.json({
      ...w.state(locale || req.orbitLocale),
      stdio,
      endpoint: auth.resource?.href,
      funnel: funnel && { active: !funnel.error, error: funnel.error },
      oauthEnabled: !stdio && oauthEnabled(w.cfg),
      panel: panel.session,
      locale,
      startup: startup?.state(),
      connection: startup && auth.status(),
    });
  });
  app.get('/api/startup', (_req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    auth.prune();
    res.json({ identity: startup.identity, connection: auth.status(), evidence: auth.evidence });
  });
  app.post('/api/startup', (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    const saved = startup.update(req.body, auth);
    if (panel.session && !w.sessions.has(panel.session)) panel.set(null);
    res.json(saved);
  });
  app.post('/api/startup/default', (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    pinProfile(w.cfg, req.body?.enabled);
    res.json(startup.state());
  });
  app.post('/api/launch', async (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    const fields = Object.keys(req.body || {});
    ensure(
      !Array.isArray(req.body) && fields.every((field) => field === 'mode'),
      'Invalid startup settings',
    );
    res.json(fields.length ? await startup.launch(req.body.mode) : await startup.open());
  });
  app.post('/api/preferences', (req, res) => {
    saveLocale(w.cfg.storage, req.body?.locale);
    res.json({ locale: req.body.locale });
  });
  app.get('/api/diagnostics', async (_req, res) => res.json(await diagnostics(w.cfg)));
  app.post('/api/stop', (_req, res) => {
    res.json({ ok: true });
    setImmediate(stop);
  });
  app.post('/api/panel', (req, res) => {
    const { session } = req.body;
    if (session) ensure(w.sessions.has(session), 'Select a session');
    panel.set(session);
    res.json({ enabled: !!panel.key });
  });
  app.get('/api/permissions', (_req, res) => {
    w.permissions.check();
    res.json({
      ...w.permissions.scope(),
      rules: w.permissions.project.rules.map(({ effect, name, argumentDigest }) => ({
        effect,
        name,
        argumentDigest,
      })),
    });
  });
  app.post('/api/permissions', (req, res) => {
    w.updatePolicy(req.body);
    res.json({ ok: true });
  });
  app.post('/api/conversations/:action', async (req, res) =>
    res.json(await w.conversation(req.params.action, { ...req.body, locale: req.orbitLocale })),
  );
  app.post('/api/auth/:mode', (req, res) => {
    ensure(!stdio, 'No HTTP transport in stdio mode');
    if (req.params.mode === 'oauth') {
      saveEndpoint(w.cfg, auth.resource, req.body?.oauthEnabled);
      return res.json({ oauthEnabled: req.body.oauthEnabled });
    }
    if (req.params.mode === 'reset') {
      auth.reset();
      panel.set(null);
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
  app.get('/api/jobs/:id', async (req, res) =>
    res.json(await w.jobs.logs(req.params.id, 0, req.orbitLocale)),
  );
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
}
function listen(app, port) {
  return new Promise((resolve, reject) => {
    const server = app.listen(port, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}
export async function serve(
  w,
  stdio = false,
  onStop,
  { oneClick = false, openApp, openBrowser, publish } = {},
) {
  const key = token();
  let startup, auth, funnel;
  const servers = [];
  const file = path.join(w.cfg.storage, 'panel.json');
  const panel = {
    set(session) {
      if (this.key && load(file, {})?.key === this.key) fs.unlinkSync(file);
      this.key = session ? token() : null;
      this.session = session;
      if (this.key) save(file, { key: this.key, port: w.cfg.adminPort, projectId: w.cfg.projectId });
    },
  };
  const lock = await lockWorkspace(w.cfg.root);
  const timer = setInterval(() => {
    if (!auth) return;
    try {
      auth.prune();
      if (panel.session && !w.sessions.has(panel.session)) panel.set(null);
      if (w.cfg.sandbox !== 'none') w.permissions.check();
    } catch {
      console.error('Orbit:', translator(preferredLocale(w.cfg.storage))('error.policyState'));
    }
  }, 10000).unref();
  let closing;
  const close = () =>
    (closing ??= (async () => {
      clearInterval(timer);
      startup?.controller.abort();
      // Keep ownership of the port until this instance's proxy has exited.
      await funnel?.close?.();
      for (const server of servers) {
        server.close();
        server.closeAllConnections();
      }
      try {
        auth?.dispose();
        try {
          panel.set(null);
        } finally {
          await w.close();
        }
      } finally {
        lock.close();
      }
    })());
  try {
    // Reserve both sockets before publishing. Do not serve routes, replace
    // the tray URL or touch cached authorizations until the issuer is final.
    const admin = appBase();
    servers.push(await listen(admin, w.cfg.adminPort));
    const rpc = stdio ? null : appBase();
    if (stdio) w.openSession('stdio', 'Local stdio');
    else {
      servers.push(await listen(rpc, w.cfg.mcpPort));
      funnel = await publish?.(w.cfg);
      if (funnel?.profile) w.cfg = funnel.profile;
      startup = new Startup(w.cfg, oneClick, openApp, openBrowser);
    }
    const resource = stdio ? undefined : initializeEndpoint(w.cfg);
    auth = new Provider(w.cfg, w, startup?.options.reconnect, resource);
    adminApp(admin, w, key, auth, stdio, panel, onStop || close, startup, funnel);
    if (!stdio) {
      rpcApp(rpc, w, auth);
      auth.restore();
    }
    return { key, auth, close, startup, funnel };
  } catch (err) {
    await close();
    if (err.code === 'EADDRINUSE')
      throw new Error(
        'Port ' + err.port + ' is already in use. Choose another port or stop the existing service.',
      );
    throw err;
  }
}
