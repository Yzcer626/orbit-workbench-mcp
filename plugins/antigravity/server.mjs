import { inlineStyles, orbitBrandHtml } from '../../src/integrations/styles.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { channel } from './channel.js';
import { base, home } from '../../src/startup/config.mjs';
import { panelContext } from '../../src/integrations/panel-context.mjs';
import { preferredLocale } from '../../src/startup/preferences.mjs';
import { translator } from '../../shared/i18n/index.js';
import { load, ensure, token } from '../../src/common.mjs';

const api = new McpServer({ name: 'orbit-panel', version: '2.5.0' });
// The trusted App host gets this process-local marker with the UI resource.
// A bare tools/call exchange cannot open the bridge. Never embed a service key.
const appInstance = token();
const resourceUri = 'ui://orbit/workbench.html',
  mimeType = 'text/html;profile=mcp-app';
const read = (file) => fs.readFileSync(path.join(base, file), 'utf8');
const namedRelativeImport =
  /^import\s*\{\s*[A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*\s*,?\s*\}\s*from\s*(['"])\.{1,2}\/[^'"]+\1;?\r?$/gm;
export function stripInlineImports(source, file = 'script') {
  const stripped = source.replace(namedRelativeImport, '');
  ensure(!/^\s*import(?:\s|['"{*])/m.test(stripped), `Unsupported inline import in ${file}`);
  return stripped;
}
// These local UI modules share named bindings (including the live translator).
// Use the App transport instead of the browser entry; no external URLs or eval.
export function documentHtml() {
  const script = [
    'shared/i18n/en.js',
    'shared/i18n/zh-CN.js',
    'shared/i18n/index.js',
    'ui/shared.js',
    'ui/pages/startup.js',
    'ui/pages/directory-grants.js',
    'ui/pages/settings.js',
    'ui/pages/conversations-dialogs.js',
    'ui/pages/conversations.js',
    'ui/pages/dashboard.js',
    'ui/pages/connections.js',
    'ui/pages/reviews.js',
    'ui/pages/jobs.js',
    'ui/pages/workspaces.js',
    'ui/pages/history.js',
    'plugins/antigravity/channel.js',
    'plugins/antigravity/panel.js',
    'ui/app.js',
  ]
    .map((file) => stripInlineImports(read(file), file))
    .join('\n')
    .replace(/<\/script/gi, '<\\/script');
  const locale = preferredLocale(home) || 'zh-CN';
  const logo = Buffer.from(read('ui/assets/orbit.svg')).toString('base64');
  const initialGate = `<div id="gate"><section class="gate-hero">${orbitBrandHtml('gate-brand')}<p class="gate-message hint">${translator(locale)('connecting')}</p></section></div>`;
  return read('ui/index.html')
    .replace('lang="zh-CN"', `lang="${locale}"`)
    .replace(/<link [^>]+>/g, '')
    .replace('src="/orbit.svg"', `src="data:image/svg+xml;base64,${logo}"`)
    .replace('<body class="console">', `<body>${initialGate}<div class="console" hidden>`)
    .replace('</body>', '</div></body>')
    .replace(
      '<script type="module" src="/app.js"></script>',
      () =>
        `<style>${inlineStyles()}</style><script type="module">const orbitAppInstance = ${JSON.stringify(appInstance)};
${script}</script>`,
    );
}
api.registerResource('orbit-workbench', resourceUri, { mimeType }, async (uri) => ({
  contents: [{ uri: uri.href, mimeType, text: documentHtml() }],
}));
const result = (text, structuredContent) => ({ content: [{ type: 'text', text }], structuredContent });
const selector = path.join(home, 'panel.json');
function selected({ projectId, native } = load(selector, {})) {
  ensure(typeof projectId === 'string' && /^[a-f0-9]{24}$/.test(projectId), 'No workspace');
  const { projectId: paired, key, port } = load(path.join(home, 'data', projectId, 'panel.json'), {});
  ensure(
    paired === projectId && key && Number.isInteger(port) && port >= 1024 && port <= 65535,
    'Not paired',
  );
  return {
    projectId,
    key,
    port,
    native: typeof native === 'string' && /^[a-f0-9]{8}$/i.test(native) ? native : undefined,
  };
}
function services() {
  const live = [];
  if (!fs.existsSync(home)) return live;
  for (const file of fs.readdirSync(home)) {
    const port = /^panel-(\d{4,5})\.json$/.exec(file)?.[1];
    if (!port) continue;
    try {
      const item = load(path.join(home, file));
      if (
        item.port !== Number(port) ||
        item.port < 1024 ||
        item.port > 65535 ||
        !/^[a-f0-9]{24}$/.test(item.projectId) ||
        !/^[\w-]{43}$/.test(item.key) ||
        !item.service ||
        !Number.isInteger(item.pid) ||
        item.pid <= 0
      )
        continue;
      process.kill(item.pid, 0);
      live.push(item);
    } catch {
      // The service may have stopped or left a stale descriptor after a crash.
    }
  }
  return live;
}
function currentBridge(target) {
  const current = load(path.join(home, 'panel-' + target.port + '.json'), {});
  ensure(current.service === target.service, 'Service changed');
  return current;
}
async function request(target, route, headers = {}, body) {
  const response = await fetch(`http://127.0.0.1:${target.port}/${route}`, {
    headers: { 'x-orbit-panel': target.key, 'content-type': 'application/json', ...headers },
    method: body === undefined ? 'GET' : 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(route.startsWith('panel/') ? 3000 : 55000),
    redirect: 'error',
  });
  if ([401, 403].includes(response.status)) throw Error('Disconnected');
  const raw = await response.text();
  let value;
  try {
    value = raw ? JSON.parse(raw) : {};
  } catch {
    if (!response.ok) return { error: raw.trim() || response.statusText || `HTTP ${response.status}` };
    throw new Error('Invalid response from Orbit service');
  }
  if (target.service) {
    const current = currentBridge(target);
    if (
      response.ok &&
      (route === 'api/workspaces/open' || route === 'api/workspaces/follow') &&
      !value.choice
    ) {
      ensure(
        current.projectId === value.projectId && value.projectId === body.projectId,
        'Project changed',
      );
    } else ensure(current.key === target.key, 'Project changed');
  } else {
    const current = selected();
    ensure(current.projectId === target.projectId && current.key === target.key, 'Project changed');
  }
  return response.ok ? { data: value } : { error: value.error || response.statusText };
}
async function summary(target) {
  const { data } = await request(target, 'panel/status');
  ensure(data.projectId === target.projectId && selected().native === target.native, 'Project changed');
  return { ...data, native: target.native };
}
async function status() {
  try {
    const state = await summary(selected());
    const t = translator(state.locale);
    return result(
      `Orbit · ${state.project} · ${t.value('mode', state.permissions.mode)} · ${t('panelReview')}`,
      state,
    );
  } catch {
    const locale = preferredLocale(home);
    return result('Orbit · ' + translator(locale)('panelTool'), { offline: true, locale });
  }
}

// Only the App document can initialize a view. The host and processes with
// access to its UI resources are trusted local components, not remote clients.
const views = new Map();
function consoleRoute(route, write) {
  if (typeof route !== 'string') return false;
  if (route === 'workspaces') return true;
  if (!write)
    return /^(state|checkpoints|diagnostics|memory|(images|jobs)\/[\w-]+|notes\/(workspace|global)\/[\w-]+)$/.test(
      route,
    );
  return (
    /^(permissions|preferences|launch|startup|startup\/default|stop|memory|memory\/rollback|notes\/(workspace|global))$/.test(
      route,
    ) ||
    /^(auth\/(pair|local|oauth|reset)|conversations\/[a-z]+|checkpoints\/[\w-]+)$/.test(route) ||
    /^(jobs\/[\w-]+\/stop|reviews\/[\w-]+\/(approve|deny)|notes\/(workspace|global)\/[\w-]+\/(update|archive|delete))$/.test(
      route,
    )
  );
}
const viewHeaders = (session, target) => ({
  'x-orbit-view': session.handle,
  'x-orbit-project': target.projectId,
});
async function openView(session, follow) {
  // Re-evaluate the host only when the panel is opened, never on state polls,
  // model tool calls, hook events or a manual folder switch.
  const available = services();
  if (!available.length) return { issue: 'panelOffline', locale: preferredLocale(home) };
  const context = follow ? await panelContext(api.server) : {};
  const preferred = load(path.join(home, 'antigravity.json'), {}).service;
  const preferredService = follow ? preferred : (session.target?.service ?? preferred);
  let target =
    available.find((item) => item.projectId === context.projectId) ??
    available.find((item) => item.service === preferredService) ??
    (available.length === 1 ? available[0] : undefined);
  if (!target)
    return {
      issue: 'panelManyServices',
      locale: preferredLocale(home),
    };
  let choice, error, switched;
  if (context.root && target.projectId !== context.projectId) {
    const reply = await request(target, 'api/workspaces/follow', viewHeaders(session, target), {
      root: context.root,
      projectId: context.projectId,
    });
    choice = reply.data?.choice;
    error = reply.error;
    if (!error && !choice) {
      target = currentBridge(target);
      ensure(target.projectId === context.projectId, 'Project changed');
      switched = true;
    }
  }
  if (session.target?.key !== target.key) {
    session.binding = token();
    session.native = undefined;
  }
  session.target = target;
  if (follow) session.native = context.projectId === target.projectId ? context.native : undefined;
  return {
    link: { projectId: target.projectId, binding: session.binding },
    locale: preferredLocale(home),
    choice,
    error,
    switched,
    issue: context.issue,
  };
}
async function panelWorkspaces(target, headers, data) {
  if (data === undefined) return request(target, 'api/workspaces', headers);
  if (data?.pick === true)
    return request(target, 'api/workspaces/pick', headers, { pending: data.pending });
  const { selection, projectId, expectedMode, source } = data;
  ensure(source === target.projectId, 'Project changed');
  ensure(/^[a-f0-9]{24}$/.test(projectId) && !('root' in data), 'Invalid workspace');
  return request(target, 'api/workspaces/open', headers, { selection, projectId, expectedMode, source });
}
async function dispatch(session, { app, follow, projectId, binding, path: route, data, locale }) {
  if (!route) {
    if (app !== appInstance) return { locked: true, issue: 'panelReload' };
    return openView(session, follow === true);
  }
  const target = session.target;
  ensure(
    target &&
      projectId === target.projectId &&
      binding === session.binding &&
      consoleRoute(route, data !== undefined),
    'Invalid request',
  );
  const headers = { ...viewHeaders(session, target), 'x-orbit-locale': locale };
  if (route === 'workspaces') return panelWorkspaces(target, headers, data);
  const reply = await request(target, 'api/' + route, headers, data);
  if (route === 'state' && reply.data) {
    ensure(reply.data.projectId === projectId, 'Project changed');
    reply.data.native = session.native;
  }
  return reply;
}
async function exchange({ view, seq, box }) {
  try {
    if (!seq && !box) {
      const local = await channel();
      const cipher = await local.connect(view);
      // A fresh server key per handshake also invalidates captured messages.
      ensure(!views.has(view), 'Duplicate handshake');
      if (views.size >= 32) views.delete(views.keys().next().value);
      views.set(view, { cipher, handle: token(), last: 0, seen: new Set() });
      return result('Orbit', { peer: local.publicKey });
    }
    const session = views.get(view);
    ensure(session && box && seq, 'No channel');
    const message = await session.cipher.open(`request:${seq}`, box);
    // Up to four App calls may arrive out of order. Accept each once.
    ensure(seq > session.last - 16 && !session.seen.has(seq), 'Stale request');
    session.last = Math.max(seq, session.last);
    session.seen.add(seq);
    for (const old of session.seen) if (old <= session.last - 16) session.seen.delete(old);
    let reply;
    try {
      reply = await dispatch(session, message);
    } catch {
      reply = { locked: true, locale: preferredLocale(home) };
    }
    return result('Orbit', { box: await session.cipher.seal(`response:${seq}`, reply) });
  } catch {
    return result('Orbit', { unavailable: true });
  }
}
const panelText = translator(preferredLocale(home));
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
api.registerTool(
  'orbit_workbench',
  {
    description: panelText('panelTool'),
    inputSchema: {},
    annotations,
    _meta: {
      ui: { resourceUri },
      'com.google.antigravity/ui': {
        entrypoints: ['aux_pane', 'global'].map((type) => ({ type, title: 'Orbit Workbench' })),
      },
    },
  },
  status,
);
api.registerTool(
  'orbit_panel_status',
  {
    description: panelText('panelRefresh'),
    inputSchema: {},
    annotations,
    _meta: { ui: { visibility: ['app'] } },
  },
  status,
);
api.registerTool(
  'orbit_panel_channel',
  {
    description: panelText('panelChannel'),
    inputSchema: {
      view: z.string().length(88),
      seq: z.number().int().positive().optional(),
      box: z.string().max(750000).optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  exchange,
);
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await api.connect(new StdioServerTransport());
}
