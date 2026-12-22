import path from 'node:path';
import fs from 'node:fs';
import { home, base } from '../src/config.mjs';
import { load, save } from '../src/common.mjs';
import { preferredLocale } from '../src/preferences.mjs';
import { translator } from '../ui/i18n.js';
const t = translator(preferredLocale(home));
const source = path.join(base, 'plugins', 'antigravity');
const dir = path.join(home, 'plugins', 'orbit-workbench');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const config = load(path.join(source, 'mcp_config.json'));
config.mcpServers.panel = {
  command: process.execPath,
  args: [path.join(source, 'server.mjs')],
  env: { ORBIT_HOME: home },
};
save(path.join(dir, 'mcp_config.json'), config);
fs.copyFileSync(path.join(base, 'ui', 'orbit.svg'), path.join(dir, 'orbit.svg'));
save(path.join(dir, 'plugin.json'), {
  ...load(path.join(source, 'plugin.json')),
  description: t('panelDescription'),
  logo: 'orbit.svg',
});
console.log(t('cli.plugin'), dir);
