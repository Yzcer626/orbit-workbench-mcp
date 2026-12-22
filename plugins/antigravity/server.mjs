import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { base, home } from '../../src/config.mjs';
import { preferredLocale } from '../../src/preferences.mjs';
import { translator } from '../../ui/i18n.js';
import { load, ensure } from '../../src/common.mjs';

const api = new McpServer({ name: 'orbit-panel', version: '2.1.0' });
const resourceUri = 'ui://orbit/workbench.html',
  mimeType = 'text/html;profile=mcp-app';
const read = (file) => fs.readFileSync(path.join(base, file), 'utf8');
// The MCP App has no module URL. Bundle only these local modules in dependency order.
const script = [
  'ui/locales/en.js',
  'ui/locales/zh-CN.js',
  'ui/i18n.js',
  'ui/shared.js',
  'plugins/antigravity/panel.js',
]
  .map((file) => read(file).replace(/^import .*? from '\.\/.*?';$/gm, ''))
  .join('\n')
  .replace(/<\/script/gi, '<\\/script');
api.registerResource('orbit-workbench', resourceUri, { mimeType }, async (uri) => ({
  contents: [
    {
      uri: uri.href,
      mimeType,
      text: `<!doctype html><html lang="${preferredLocale(home) || 'zh-CN'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${read('ui/style.css')}body{padding:12px 12px 62px;font-family:var(--font-sans,inherit);background:var(--color-background-primary,var(--bg))}footer{position:fixed;bottom:0;left:0;right:0}</style><main>Orbit …</main><footer><div id="permissions"></div></footer><script type="module">${script}</script></html>`,
    },
  ],
}));
const result = (text, structuredContent) => ({ content: [{ type: 'text', text }], structuredContent });
async function status() {
  try {
    const { key, port, projectId } = load(path.join(home, 'panel.json'), {});
    ensure(key && Number.isInteger(port) && port >= 1024 && port <= 65535, 'Not paired');
    const response = await fetch(`http://127.0.0.1:${port}/panel/status`, {
      headers: { 'x-orbit-panel': key },
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    });
    ensure(response.ok, 'Disconnected');
    const state = await response.json();
    ensure(state.projectId === projectId, 'Project changed');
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
await api.connect(new StdioServerTransport());
