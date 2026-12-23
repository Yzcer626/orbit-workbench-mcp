import { inlineStyles } from '../../src/integrations/styles.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { channel } from './channel.js';
import { base, home } from '../../src/startup/config.mjs';
import { scopeView } from '../../src/integrations/panel.mjs';
import { preferredLocale } from '../../src/startup/preferences.mjs';
import { translator } from '../../shared/i18n/index.js';
import { load, ensure, token } from '../../src/common.mjs';

const api = new McpServer({ name: 'orbit-panel', version: '2.4.0' });
const resourceUri = 'ui://orbit/workbench.html',
  mimeType = 'text/html;profile=mcp-app';
const read = (file) => fs.readFileSync(path.join(base, file), 'utf8');
// These local UI modules share named bindings (including the live translator).
// Use the App transport instead of the browser entry; no external URLs or eval.
function documentHtml() {
  const script = [
    'shared/i18n/en.js',
    'shared/i18n/zh-CN.js',
    'shared/i18n/index.js',
    'ui/shared.js',
    'ui/pages/startup.js',
    'ui/pages/settings.js',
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
    .map((file) => read(file).replace(/^import \{[\w,\s]+\} from '\.{1,2}\/[^']+';$/gm, ''))
    .join('\n')
    .replace(/<\/script/gi, '<\\/script');
  const logo = Buffer.from(read('ui/assets/orbit.svg')).toString('base64');
  return read('ui/index.html')
    .replace('lang="zh-CN"', `lang="${preferredLocale(home) || 'zh-CN'}"`)
    .replace(/<link [^>]+>/g, '')
    .replace('src="/orbit.svg"', `src="data:image/svg+xml;base64,${logo}"`)
    .replace('<body class="console">', '<body><div id="gate">Orbit …</div><div class="console" hidden>')
    .replace('</body>', '</div></body>')
    .replace(
      '<script type="module" src="/app.js"></script>',
      () =>
        `<style>${inlineStyles()}#gate{padding:14px}#gate .pair-code{font-size:2rem;letter-spacing:.1em;font-variant-numeric:tabular-nums}</style><script type="module">${script}</script>`,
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
async function request(target, route, headers = {}, body) {
  const response = await fetch(`http://127.0.0.1:${target.port}/${route}`, {
    headers: { 'x-orbit-panel': target.key, 'content-type': 'application/json', ...headers },
    method: body === undefined ? 'GET' : 'POST',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(route.startsWith('panel/') ? 3000 : 55000),
    redirect: 'error',
  });
  if ([401, 403].includes(response.status)) throw Error('Disconnected');
  if (response.status === 404 && route.startsWith('api/workspaces/'))
    return { error: 'Restart the Orbit service to select a folder.' };
  const value = await response.json();
  if (response.ok && route === 'api/workspaces/open') {
    ensure(
      value.projectId === body.projectId && selected().projectId === value.projectId,
      'Project changed',
    );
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
    return result('Orbit · ' + translator(locale)('panelOffline'), { offline: true, locale });
  }
}

// Neither tool visibility nor an MCP caller's claimed identity authorizes a
// console. Derive a distinct view handle per service key. Neither credential
// travels through tools/call. Limit dispatch to calls used by the local UI.
const views = new Map();
function consoleRoute(route, write) {
  if (typeof route !== 'string') return false;
  if (route === 'workspaces') return true;
  if (!write) return /^(state|checkpoints|diagnostics|(images|jobs|notes)\/[\w-]+)$/.test(route);
  return (
    /^(permissions|preferences|launch|startup|startup\/default|stop|panel)$/.test(route) ||
    /^(auth\/(pair|local|oauth|reset)|conversations\/[a-z]+|checkpoints\/[\w-]+)$/.test(route) ||
    /^(jobs\/[\w-]+\/stop|reviews\/[\w-]+\/(approve|deny))$/.test(route)
  );
}
const viewHeaders = (view, target) => ({
  'x-orbit-view': scopeView(scopeView(view, target.projectId), target.key),
});
// The service owns the folder list. Never accept a path or a destination URL
// from the iframe, and scope the new panel grant to this same authenticated tab.
async function panelWorkspaces(view, target, headers, data) {
  if (data === undefined) return request(target, 'api/workspaces', headers);
  if (data?.pick === true)
    return request(target, 'api/workspaces/pick', headers, { pending: data.pending });
  const { selection, projectId, expectedMode, source } = data;
  ensure(source === target.projectId, 'Project changed');
  ensure(/^[a-f0-9]{24}$/.test(projectId) && !('root' in data), 'Invalid workspace');
  return request(target, 'api/workspaces/open', headers, {
    selection,
    projectId,
    expectedMode,
    source,
    seed: scopeView(view, projectId),
  });
}
async function dispatch(view, { projectId, binding, path: route, data, locale }) {
  const target = selected();
  const headers = viewHeaders(view, target);
  if (!route) {
    const { data: link } = await request(target, 'panel/link', headers);
    ensure(link.projectId === target.projectId, 'Project changed');
    return {
      link,
      summary: link.summary && !link.binding ? await summary(target) : undefined,
      locale: preferredLocale(home),
    };
  }
  ensure(
    projectId === target.projectId && binding && consoleRoute(route, data !== undefined),
    'Invalid request',
  );
  headers['x-orbit-binding'] = binding;
  headers['x-orbit-locale'] = locale;
  if (route === 'workspaces') return panelWorkspaces(view, target, headers, data);
  const reply = await request(target, 'api/' + route, headers, data);
  if (route === 'state' && reply.data) {
    ensure(reply.data.projectId === projectId, 'Project changed');
    reply.data.native = target.native;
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
      reply = await dispatch(session.handle, message);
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
await api.connect(new StdioServerTransport());
