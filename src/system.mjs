import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createInterface } from 'node:readline/promises';
import { load, save, ensure, hash, lockWorkspace } from './common.mjs';
import { base, home, init, configure } from './config.mjs';
import { readEndpoint } from './endpoint.mjs';
import { TerminalSandbox } from './sandbox.mjs';
import { installed, pinProfile } from './startup.mjs';
import { sourceRoots } from './transcripts.mjs';
import { launch } from './browser.mjs';
import { preferredLocale } from './preferences.mjs';
import { translator } from '../ui/i18n.js';

export const profile = (root) => path.join(home, 'profiles', hash(root).slice(0, 24) + '.json');
export const geminiConfig = path.join(home, 'gemini-demo.json');
export async function prepareProfile(root) {
  const file = root ? profile(root) : geminiConfig;
  const lock = await lockWorkspace(file, 5000);
  try {
    if (fs.existsSync(file)) return file;
    // Select ports once, never move an existing profile or its OAuth endpoint.
    let adminPort = 4317;
    while (!(await portAvailable(adminPort)) || !(await portAvailable(adminPort + 1))) {
      adminPort += 4; // Leave the demo preview (4320) alone.
      ensure(adminPort < 4500, 'No available loopback ports');
    }
    const demo = !root;
    if (demo) {
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      root = fs.mkdtempSync(path.join(home, 'gemini-playground-'));
      fs.cpSync(path.join(base, 'demo'), root, { recursive: true });
    }
    return init(root, file, { demo, readOnly: true, adminPort, mcpPort: adminPort + 1 });
  } finally {
    lock.close();
  }
}
export async function portAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
export async function diagnostics(cfg) {
  const ports = {};
  for (const port of [cfg.adminPort, cfg.mcpPort])
    ports[port] = (await portAvailable(port)) ? 'free' : 'in use';
  let browser = 'No browser';
  try {
    const b = await launch(cfg.browser);
    browser = b.version();
    await b.close();
  } catch {}
  let metadata = 'Offline';
  if (ports[cfg.mcpPort] === 'in use') {
    try {
      const get = async (name) => {
        const res = await fetch(`http://127.0.0.1:${cfg.mcpPort}/.well-known/${name}`, {
          redirect: 'error',
          signal: AbortSignal.timeout(2000),
        });
        return res.json();
      };
      const { mcpPath } = readEndpoint(cfg);
      const resource = await get('oauth-protected-resource' + mcpPath),
        auth = await get('oauth-authorization-server');
      metadata =
        resource.resource === cfg.issuer + mcpPath &&
        auth.issuer?.replace(/\/$/, '') === cfg.issuer &&
        auth.registration_endpoint === cfg.issuer + '/register'
          ? 'OK · local metadata only'
          : 'Mismatch';
    } catch {
      metadata = 'Unavailable';
    }
  }
  return {
    node: process.version,
    project: cfg.root,
    projectId: cfg.projectId,
    config: cfg.filename,
    mode: cfg.publicOrigin ? 'HTTPS OAuth' : 'Loopback',
    ports,
    browser,
    antigravity: installed(),
    sandbox: new TerminalSandbox(cfg).probe() ? 'Verified' : 'Unavailable · Auto disabled',
    metadata,
    dependencies: Object.fromEntries(
      Object.keys(load(path.join(base, 'package.json')).dependencies).map((d) => [
        d,
        fs.existsSync(path.join(base, 'node_modules', d, 'package.json')),
      ]),
    ),
    sourceDirectories: Object.fromEntries(
      Object.entries(sourceRoots).map(([host, dir]) => [host, fs.existsSync(dir)]),
    ),
    recipes: Object.keys(cfg.commands).map((name) => ({
      name,
      available: fs.existsSync(cfg.commands[name].executable),
    })),
  };
}
export async function setup(target) {
  const t = translator(preferredLocale(home));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (label, fallback = '') =>
    (await rl.question(`${label} [${fallback}]: `)).trim() || fallback;
  try {
    const rawPath = target || (await ask(t('cli.projectPath')));
    const root = rawPath ? fs.realpathSync.native(path.resolve(rawPath.replace(/^"|"$/g, ''))) : null;
    const file = await prepareProfile(root);
    const raw = load(file);
    ensure(!root || root === raw.root, 'Project mismatch');
    console.log(`Orbit · ${raw.root}\n${file}`);
    if (process.platform === 'linux')
      raw.sandbox = await ask(t('sandbox') + ' · none / bubblewrap', raw.sandbox || 'none');
    const sandbox = new TerminalSandbox(raw).probe();
    console.log(t('sandbox') + ':', sandbox ? t('verified') : t('diagnostic.Unavailable · Auto disabled'));
    const names = Object.keys(raw.commands);
    for (const key of names)
      console.log(`${key} · ${t.description(raw.commands[key].description) || t('cli.preset')}`);
    const enabled = (await ask(t('cli.keepPresets'), names.join(','))).split(',').map((s) => s.trim());
    for (const name of names) if (!enabled.includes(name)) delete raw.commands[name];
    for (const [name, steps] of Object.entries(raw.workflows)) {
      raw.workflows[name] = steps.filter((s) => enabled.includes(s));
      if (!raw.workflows[name].length) delete raw.workflows[name];
    }
    const mode = await ask(
      `${t('cli.projectMode')} · inherit / review${sandbox ? ' / auto' : ''} / turbo`,
      'review',
    );
    ensure(['inherit', 'review', 'turbo', ...(sandbox ? ['auto'] : [])].includes(mode), 'Invalid mode');
    raw.readOnly = (await ask(t('cli.write'), 'no')) !== 'YES';
    raw.allowPush = false;
    const origin = await ask(t('cli.origin'), raw.publicOrigin || (raw.funnel === false ? '-' : 'auto'));
    if (origin === '-') {
      raw.publicOrigin = '';
      raw.funnel = false;
    } else if (origin === 'auto') {
      if (!raw.funnel) {
        raw.publicOrigin = '';
        delete raw.funnel;
      }
    } else if (origin !== raw.publicOrigin) {
      raw.publicOrigin = origin;
      delete raw.funnel;
    }
    raw.adminPort = Number(await ask(t('consolePort'), String(raw.adminPort)));
    raw.mcpPort = Number(await ask(t('mcpPort'), String(raw.mcpPort)));
    const cfg = configure(raw, home, file);
    const project = path.join(cfg.state, 'permissions.json');
    if ((await ask(t('cli.save'), 'no')) === 'YES') {
      save(project, { ...load(project, {}), mode: mode === 'inherit' ? null : mode, trust: {} });
      save(file, raw);
      if ((await ask(t('cli.pin'), 'no')) === 'YES') pinProfile(cfg, true);
      console.log(t('cli.saved'));
      for (const mode of ['browser', 'antigravity']) console.log(`  npm run ${mode} -- --config "${file}"`);
    }
  } finally {
    rl.close();
  }
}
