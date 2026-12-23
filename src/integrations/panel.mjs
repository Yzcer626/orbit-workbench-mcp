import path from 'node:path';
import { createHmac } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import { base } from '../startup/config.mjs';
import { atomic, ensure, hash, load } from '../common.mjs';

const source = path.join(base, 'plugins', 'antigravity');
const json = (value) => JSON.stringify(value, null, 2) + '\n';

// Scope a private App handle first to a project and then to its live service.
// Only the destination-specific seed is needed to authorize the selected workspace.
export const scopeView = (handle, scope) => createHmac('sha256', handle).update(scope).digest('base64url');

// This only builds Orbit's local plugin directory. Installation, hook activation
// and per-project permissions belong to the host and the local console.
export function preparePanel(storage, t, { automatic = false } = {}) {
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  let dir = fs.realpathSync.native(storage);
  for (const part of ['plugins', 'orbit-workbench']) {
    dir = path.join(dir, part);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    ensure(fs.realpathSync.native(dir) === dir, 'Linked plugin directory');
  }
  const config = load(path.join(source, 'mcp_config.json'));
  config.mcpServers.panel = {
    command: process.execPath,
    args: [path.join(source, 'server.mjs')],
    env: { ORBIT_HOME: storage },
  };
  const hook = pathToFileURL(path.join(source, 'hook.mjs')).href;
  const manifest = load(path.join(source, 'plugin.json'));
  const logo = fs.readFileSync(path.join(base, 'ui', 'assets', 'orbit.svg'), 'utf8');
  // Antigravity caches tab icons by path, even when the SVG contents change.
  const logoFile = `orbit-${hash(logo).slice(0, 12)}.svg`;
  const files = {
    'mcp_config.json': json(config),
    'hook.mjs': `process.env.ORBIT_HOME = ${JSON.stringify(storage)};\nawait import(${JSON.stringify(hook)});\n`,
    'hooks.json': fs.readFileSync(path.join(source, 'hooks.json'), 'utf8'),
    [logoFile]: logo,
    'plugin.json': json({ ...manifest, description: t('panelDescription'), logo: logoFile }),
  };
  if (automatic) {
    // Never silently re-enable customized or disabled hooks during launch.
    const existing = load(path.join(dir, 'hooks.json'), null);
    ensure(!existing || isDeepStrictEqual(existing, JSON.parse(files['hooks.json'])), 'Custom hooks.json');
    // An older generated config may point to another Node or Orbit install.
    // Refresh those paths, but don't discard extra servers or user settings.
    const previous = load(path.join(dir, 'mcp_config.json'), null);
    if (previous) {
      const panel = previous.mcpServers?.panel;
      ensure(panel?.env && Array.isArray(panel.args) && panel.args.length === 1, 'Custom mcp_config.json');
      panel.command = process.execPath;
      panel.args = config.mcpServers.panel.args;
      panel.env.ORBIT_HOME = storage;
      ensure(isDeepStrictEqual(previous, config), 'Custom mcp_config.json');
    }
    const plugin = load(path.join(dir, 'plugin.json'), null);
    ensure(!plugin || plugin.name === manifest.name, 'Different plugin');
  }
  let updated = false;
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) continue;
    atomic(file, content);
    updated = true;
  }
  return { dir, updated };
}
