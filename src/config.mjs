import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ensure, hash, inside, load } from './common.mjs';

export const base = fileURLToPath(new URL('../', import.meta.url));
export const home = path.resolve(
  process.env.ORBIT_HOME ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'OrbitWorkbench'),
);
export const defaultConfig = path.join(home, 'config.json');
export const demoConfig = path.join(home, 'demo.json');
// Bind saved authorizations and warm starts to this exact, validated profile.
export const profileId = (cfg) => hash(JSON.stringify(cfg));
const port = z.number().int().min(1024).max(65535);
const schema = z.strictObject({
  root: z.string().min(1).refine(path.isAbsolute),
  adminPort: port.default(4317),
  mcpPort: port.default(4318),
  sandbox: z.enum(['none', 'bubblewrap']).default('none'),
  publicOrigin: z.string().default(''),
  funnel: z.boolean().optional(),
  allowPush: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  ignore: z.array(z.string().min(1)).default([]),
  browserOrigins: z.array(z.string()).max(20).default([]),
  browser: z.enum(['auto', 'chrome', 'msedge', 'chromium']).default('auto'),
});
export function configure(raw, storage = home, filename = '') {
  // Old profiles may still contain fixed recipes. They are never executable or part of the new policy.
  const { commands, workflows, ...profile } = raw;
  const cfg = schema.parse(profile);
  const root = fs.realpathSync.native(cfg.root);
  ensure(
    fs.statSync(root).isDirectory() &&
      root !== path.parse(root).root &&
      root !== fs.realpathSync.native(os.homedir()),
    'Select a project subfolder, not a drive or your home directory.',
  );
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  storage = fs.realpathSync.native(storage);
  ensure(
    !inside(root, storage) && !inside(root, base) && !inside(base, root),
    'Select a separate project, not Orbit, its parent, or the state folder.',
  );
  ensure(
    !inside(path.join(os.homedir(), '.gemini'), root),
    'Keep native conversation data outside projects',
  );
  ensure(!filename || !inside(root, fs.realpathSync.native(filename)), 'Keep config outside the project.');
  const state = path.join(storage, 'data', hash(root).slice(0, 24));
  ensure(
    !['data', 'profiles'].some((name) => inside(path.join(storage, name), root)),
    'Project cannot be in a state or profiles folder',
  );
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  ensure(cfg.adminPort !== cfg.mcpPort, 'Ports must differ');
  if (cfg.publicOrigin) {
    const u = new URL(cfg.publicOrigin);
    ensure(
      u.protocol === 'https:' && u.origin === cfg.publicOrigin,
      'publicOrigin must be an exact HTTPS origin, without a trailing slash',
    );
  }
  for (const origin of cfg.browserOrigins) {
    const url = new URL(origin);
    ensure(
      url.origin === origin &&
        url.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
        +url.port >= 1024 &&
        ![cfg.adminPort, cfg.mcpPort].includes(+url.port),
      'Allow only a dedicated loopback preview origin, never the admin or MCP port.',
    );
  }
  return {
    ...cfg,
    root,
    state,
    storage,
    projectId: path.basename(state),
    filename,
    issuer: cfg.publicOrigin || `http://127.0.0.1:${cfg.mcpPort}`,
    admin: `http://127.0.0.1:${cfg.adminPort}`,
  };
}
export function init(
  root,
  filename = defaultConfig,
  { demo = false, readOnly = false, adminPort = 4317, mcpPort = 4318 } = {},
) {
  root = fs.realpathSync.native(root);
  ensure(!fs.existsSync(filename), 'Config already exists. Edit it locally or choose another --config.');
  const raw = {
    root,
    adminPort,
    mcpPort,
    readOnly,
    allowPush: false,
    publicOrigin: '',
    ignore: [],
    browser: 'auto',
    browserOrigins: demo ? ['http://127.0.0.1:4320'] : [],
  };
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  ensure(!inside(root, path.dirname(filename)), 'Config must be outside the project');
  configure(raw);
  fs.writeFileSync(filename, JSON.stringify(raw, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  return filename;
}
export function getConfig(filename = defaultConfig) {
  if (filename === demoConfig && !fs.existsSync(filename)) {
    fs.mkdirSync(home, { recursive: true, mode: 0o700 });
    const target = fs.mkdtempSync(path.join(home, 'playground-'));
    fs.cpSync(path.join(base, 'demo'), target, { recursive: true });
    init(target, filename, { demo: true });
  }
  ensure(fs.existsSync(filename), 'Config not found. Check --config or launch with a project folder.');
  return configure(load(filename), home, filename);
}
