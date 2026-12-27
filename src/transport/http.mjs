import fs from 'node:fs';
import { Workspaces, workspaceFolder } from '../workspace/workspaces.mjs';
import { PanelAccess } from '../integrations/panel-access.mjs';
import { atomic, lockWorkspace, token, ensure, errorText } from '../common.mjs';
import { Startup, pinProfile } from '../startup/startup.mjs';
import { diagnostics } from '../startup/system.mjs';
import express from 'express';
import path from 'node:path';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcp } from './mcp.mjs';
import { Provider, mountAuth, sameSecret } from './oauth.mjs';
import { initializeEndpoint, oauthEnabled, saveEndpoint } from './endpoint.mjs';
import { base } from '../startup/config.mjs';
import { preferredLocale, savePreferences } from '../startup/preferences.mjs';
import { supportedLocale, translator } from '../../shared/i18n/index.js';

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
function rpcApp(app, auth) {
  const { issuer, mcpPort, publicOrigin } = auth.cfg;
  const hosts = new Set([new URL(issuer).host, `127.0.0.1:${mcpPort}`, `localhost:${mcpPort}`]);
  app.use((req, res, next) => {
    req.workbench = auth.w;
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
    const w = req.workbench;
    if (w !== auth.w) return res.sendStatus(409);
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
function adminApp(app, key, auth, stdio, spaces, stop, startup, funnel) {
  const expected = new URL(auth.cfg.admin);
  const endpointState = () => ({
    endpoint: auth.resource?.href,
    funnel: funnel && { active: !funnel.error, error: funnel.error },
  });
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
    if (!spaces.panel.summaryKey || !sameSecret(req.get('x-orbit-panel'), spaces.panel.summaryKey))
      return res.sendStatus(401);
    if (!spaces.panel.session || !spaces.panel.selected()) return res.sendStatus(403);
    const { projectId, root, remote, reviews, permissions, sessions, workspaceNotes } = auth.w.state();
    const chosen = sessions.find((s) => s.id === spaces.panel.session);
    if (!chosen) return res.sendStatus(403);
    res.json({
      projectId,
      locale: preferredLocale(auth.cfg.storage),
      project: path.basename(root),
      remote,
      permissions,
      reviews: reviews
        .slice(0, 18)
        .map(({ id, kind, at, status, verification }) => ({ id, kind, at, status, verification })),
      jobs: auth.w.jobs.list(),
      notes: workspaceNotes.map(({ id, at }) => ({ id, at })),
      checkpoints: auth.w.ws.list().map(({ id, status, at }) => ({ id, status, at })),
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
      if (!sameSecret(req.get('x-orbit-admin'), key)) {
        if (!spaces.panel.authorized(req)) return res.sendStatus(401);
        req.panelView = true;
      }
      const locale = req.get('x-orbit-locale');
      req.orbitLocale = supportedLocale(locale) ? locale : preferredLocale(auth.cfg.storage) || 'zh-CN';
      next();
    },
    express.json({ limit: '512kb', inflate: false }),
    (req, res, next) => {
      // Recheck the workspace and local bridge after reading the body, before dispatch.
      if (req.panelView && !spaces.panel.authorized(req)) return res.sendStatus(401);
      const project = req.get('x-orbit-project');
      if (project && project !== auth.w.cfg.projectId)
        return res.status(409).json({ error: 'Workspace root changed' });
      next();
    },
  );
  app.get('/api/workspace', (req, res) => {
    if (stdio) return res.sendStatus(403);
    res.json({ projectId: auth.w.cfg.projectId, root: auth.w.cfg.root });
  });
  let folderPicker;
  app.post('/api/folders/pick', async (req, res) => {
    if (req.panelView) return res.sendStatus(403);
    folderPicker?.abort();
    const controller = new AbortController();
    folderPicker = controller;
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);
    const signal = startup
      ? AbortSignal.any([controller.signal, startup.controller.signal])
      : controller.signal;
    try {
      const initial = typeof req.body?.initial === 'string' ? req.body.initial : '';
      const chosen = await spaces.panel.pickFolder(req.orbitLocale, signal, { direct: true, initial });
      if (signal.aborted || res.writableEnded) return;
      res.json(chosen ? { root: chosen } : { cancelled: true });
    } finally {
      res.off('close', onClose);
      if (folderPicker === controller) folderPicker = undefined;
    }
  });
  app.post('/api/workspaces/pick', async (req, res) => {
    if (!startup) return res.sendStatus(403);
    res.json(
      req.panelView ? await spaces.panel.chooseFolder(req) : workspaceFolder(auth.w.cfg, req.body?.root),
    );
  });
  app.post('/api/workspaces/follow', async (req, res) => {
    if (!req.panelView || !startup) return res.sendStatus(403);
    res.json(await spaces.panel.follow(req, spaces));
  });
  app.post('/api/workspaces/open', async (req, res) => {
    if (!req.panelView || !startup) return res.sendStatus(403);
    res.json(await spaces.panel.openFolder(req, spaces));
  });
  app.get('/api/workspaces', (req, res) => {
    if (!startup) return res.sendStatus(403);
    res.json(spaces.list());
  });
  app.post('/api/workspaces', async (req, res) => {
    if (req.panelView || !startup) return res.sendStatus(403);
    const { root, projectId, source, expectedMode } = req.body;
    res.json(
      await spaces.open({ root, projectId }, expectedMode, () => {
        ensure(source === auth.w.cfg.projectId, 'Workspace root changed');
      }),
    );
  });
  app.get('/api/state', (req, res) => {
    auth.prune();
    spaces.panel.prune();
    const locale = preferredLocale(auth.cfg.storage);
    res.json({
      ...auth.w.state(locale || req.orbitLocale),
      stdio,
      ...endpointState(),
      oauthEnabled: !stdio && oauthEnabled(auth.cfg),
      panel: spaces.panel.session,
      panelRemembered: spaces.panel.remembered(),
      ...(req.panelView && { panelLaunch: spaces.panel.launchId }),
      locale,
      startup: startup?.state(auth.w.cfg),
      connection: startup && auth.status(),
    });
  });
  app.get('/api/startup', (_req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    auth.prune();
    res.json({
      identity: startup.identity,
      projectId: auth.w.cfg.projectId,
      root: auth.w.cfg.root,
      ...endpointState(),
      connection: auth.status(),
      evidence: auth.evidence,
      appPanel: true,
      panelConsole: 2,
    });
  });
  app.post('/api/startup', (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    const saved = startup.update(req.body, auth);
    spaces.panel.prune();
    res.json(saved);
  });
  app.post('/api/startup/default', (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    pinProfile(auth.cfg, req.body?.enabled, auth.w.cfg);
    res.json(startup.state(auth.w.cfg));
  });
  app.post('/api/launch', async (req, res) => {
    ensure(startup, 'No HTTP transport in stdio mode');
    const fields = Object.keys(req.body || {});
    if (req.panelView && fields.length) return res.sendStatus(403);
    ensure(
      !Array.isArray(req.body) && fields.every((field) => field === 'mode'),
      'Invalid startup settings',
    );
    if (req.body?.mode === 'antigravity') spaces.panel.activate();
    const result = fields.length ? await startup.launch(req.body.mode) : await startup.open();
    if (req.body?.mode === 'antigravity') spaces.panel.requestFollow();
    res.json(result);
  });
  app.post('/api/preferences', (req, res) => {
    res.json(savePreferences(auth.cfg.storage, req.body));
  });
  app.get('/api/diagnostics', async (_req, res) => res.json(await diagnostics(auth.cfg)));
  app.post('/api/stop', (_req, res) => {
    res.json({ ok: true });
    setImmediate(stop);
  });
  app.post('/api/panel', (req, res) => {
    // Sharing a summary with model tools is separate from opening the local UI.
    if (req.panelView) return res.sendStatus(403);
    const { session, remember, activate } = req.body;
    ensure(
      Object.keys(req.body).every((key) => ['session', 'remember', 'activate'].includes(key)),
      'Invalid panel settings',
    );
    if (activate === true) return res.json(spaces.panel.activate());
    if (session) ensure(auth.w.sessions.has(session), 'Select a session');
    ensure(!remember || session === 'console', 'Select the local console');
    spaces.panel.setSummary(session);
    if (remember || !session) spaces.panel.remember(!!remember);
    res.json({ enabled: !!spaces.panel.summaryKey });
  });
  app.get('/api/permissions', (_req, res) => res.json(auth.w.permissions.resolve()));
  app.post('/api/permissions', (req, res) => {
    auth.w.updatePolicy(req.body);
    res.json({ ok: true });
  });
  app.get('/api/directory-grants', (req, res) => {
    if (req.panelView) return res.sendStatus(403);
    res.json({ grants: auth.w.directoryGrants.list() });
  });
  app.post('/api/directory-grants', (req, res) => {
    if (req.panelView) return res.sendStatus(403);
    const { root, label, scopes, ttlMinutes } = req.body || {};
    res.status(201).json({ grant: auth.w.directoryGrants.create({ root, label, scopes, ttlMinutes }) });
  });
  app.post('/api/directory-grants/:id/revoke', (req, res) => {
    if (req.panelView) return res.sendStatus(403);
    res.json(auth.w.directoryGrants.revoke(req.params.id, 'revoked'));
  });
  app.delete('/api/directory-grants/:id', (req, res) => {
    if (req.panelView) return res.sendStatus(403);
    res.json(auth.w.directoryGrants.revoke(req.params.id, 'revoked'));
  });
  app.post('/api/conversations/:action', async (req, res) =>
    res.json(await auth.w.conversation(req.params.action, { ...req.body, locale: req.orbitLocale })),
  );
  app.post('/api/auth/:mode', (req, res) => {
    ensure(!stdio, 'No HTTP transport in stdio mode');
    if (req.params.mode === 'oauth') {
      saveEndpoint(auth.cfg, auth.resource, req.body?.oauthEnabled, funnel);
      return res.json({ oauthEnabled: req.body.oauthEnabled });
    }
    if (req.params.mode === 'reset') {
      auth.reset();
      spaces.panel.remember(false);
      spaces.panel.setSummary(null);
      return res.json({ ok: true });
    }
    if (req.params.mode === 'pair') return res.json(auth.makePairing());
    if (req.params.mode === 'local') return res.json(auth.localToken());
    res.sendStatus(404);
  });
  app.post('/api/reviews/:id/:action', async (req, res) => {
    const { id, action } = req.params;
    ensure(['approve', 'deny'].includes(action), 'Invalid decision');
    res.json(await auth.w.decide(id, action === 'approve'));
  });
  app.get('/api/images/:id', async (req, res) => {
    const image = (await auth.w.review(req.params.id)).result?.image;
    ensure(image, 'No screenshot');
    res.json(image);
  });
  app.get('/api/jobs/:id', async (req, res) =>
    res.json(await auth.w.jobs.logs(req.params.id, 0, req.orbitLocale)),
  );
  app.post('/api/jobs/:id/stop', async (req, res) => res.json(await auth.w.jobs.stop(req.params.id)));
  app.get('/api/memory', (_req, res) => res.json(auth.w.readMemory(true)));
  app.post('/api/memory', (req, res) =>
    res.json(auth.w.updateMemory({ body: req.body?.body, version: req.body?.version }, 'console')),
  );
  app.post('/api/memory/rollback', (req, res) =>
    res.json(auth.w.rollbackMemory(req.body?.version, 'console')),
  );
  app.get('/api/notes/:scope/:id', (req, res) =>
    res.json(auth.w.readNote(req.params.scope, req.params.id)),
  );
  app.post('/api/notes/:scope', (req, res) =>
    res.json(
      auth.w.saveNote(req.params.scope, { title: req.body?.title, body: req.body?.body }, 'console'),
    ),
  );
  app.post('/api/notes/:scope/:id/update', (req, res) =>
    res.json(
      auth.w.saveNote(
        req.params.scope,
        {
          id: req.params.id,
          version: req.body?.version,
          title: req.body?.title,
          body: req.body?.body,
        },
        'console',
      ),
    ),
  );
  app.post('/api/notes/:scope/:id/archive', (req, res) =>
    res.json(auth.w.archiveNote(req.params.scope, req.params.id, req.body?.archived !== false, 'console')),
  );
  app.post('/api/notes/:scope/:id/delete', (req, res) =>
    res.json(auth.w.deleteNote(req.params.scope, req.params.id, 'console')),
  );
  app.get('/api/checkpoints', (_req, res) => res.json(auth.w.ws.list()));
  app.post('/api/checkpoints/:id', (req, res) =>
    res.json(
      auth.w.propose(
        { title: `Restore ${req.params.id}`, checkpoint: req.params.id },
        'console',
        req.body?.expectedMode,
      ),
    ),
  );
  const staticFiles = { etag: false, lastModified: false };
  app.use('/shared/i18n', express.static(path.join(base, 'shared', 'i18n'), staticFiles));
  app.get('/orbit.ico', (_req, res) =>
    res.sendFile(path.join(base, 'platform', 'windows', 'tray', 'orbit.ico')),
  );
  app.use(express.static(path.join(base, 'ui', 'assets'), staticFiles));
  app.use(express.static(path.join(base, 'ui'), staticFiles));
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
  {
    oneClick = false,
    openApp,
    openBrowser,
    publish,
    pickFolder,
    launchApp = false,
    workspace,
    detectWorkspace,
    initialFollow = false,
  } = {},
) {
  const key = token();
  const link = path.join(w.cfg.storage, `console-${w.cfg.adminPort}.txt`);
  const url = `${w.cfg.admin}/#${key}`;
  let startup, auth, funnel, appLaunch, spaces;
  const servers = [];
  const lock = await lockWorkspace(w.cfg.root);
  const timer = setInterval(() => {
    if (!auth) return;
    try {
      auth.prune();
      spaces.panel.prune();
      auth.w.directoryGrants.prune();
    } catch {
      console.error('Orbit:', translator(preferredLocale(w.cfg.storage))('error.policyState'));
    }
  }, 10000).unref();
  let closing;
  const close = () =>
    (closing ??= (async () => {
      clearInterval(timer);
      try {
        if (fs.readFileSync(link, 'utf8') === url) fs.unlinkSync(link);
      } catch {
        /* The link may have already been removed. */
      }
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
          spaces?.panel.close();
        } finally {
          await (auth?.w ?? w).close();
        }
      } finally {
        spaces?.lock?.close();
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
      startup = new Startup(w.cfg, oneClick, openApp, openBrowser);
      // The signed desktop helper needs neither OAuth nor an admin ticket.
      // Start it after reserving the project and ports, alongside network setup.
      if (launchApp) appLaunch = startup.launch('antigravity');
      funnel = await publish?.(w.cfg);
      if (funnel?.profile) startup.cfg = w.cfg = funnel.profile;
    }
    const resource = stdio ? undefined : initializeEndpoint(w.cfg, funnel);
    if (funnel && !funnel.error) {
      // The tray reads the status file, not the console's live Funnel state.
      funnel.onStopped = () => {
        try {
          saveEndpoint(w.cfg, resource, oauthEnabled(w.cfg), funnel);
        } catch (err) {
          console.warn('Orbit MCP tray:', errorText(err));
        }
      };
    }
    let initial = workspace;
    if (!initial && detectWorkspace && startup) {
      try {
        const detected = await detectWorkspace;
        if (detected?.root && detected.root !== w.cfg.root) initial = workspaceFolder(w.cfg, detected.root);
      } catch {
        // Ignore unavailable or invalid detected workspace and stay on the default folder.
      }
    }
    auth = new Provider(w.cfg, w, startup?.options.reconnect, resource);
    spaces = new Workspaces(auth, new PanelAccess(w, pickFolder), startup, {
      initialFollow: initialFollow && !initial,
    });
    if (initial && startup) await spaces.open(initial, w.permissions.resolve().mode);
    adminApp(admin, key, auth, stdio, spaces, onStop || close, startup, funnel);
    if (!stdio) {
      rpcApp(rpc, auth);
      auth.restore();
    }
    if (startup) {
      spaces.panel.publish();
      if (launchApp) {
        spaces.panel.activate();
        appLaunch?.finally(() => spaces.panel.requestFollow());
      }
    }
    atomic(link, url);
    return { key, auth, close, startup, funnel, appLaunch };
  } catch (err) {
    await close();
    if (err.code === 'EADDRINUSE')
      throw new Error(
        'Port ' + err.port + ' is already in use. Choose another port or stop the existing service.',
      );
    throw err;
  }
}
