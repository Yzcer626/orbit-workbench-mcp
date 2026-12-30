import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { createInterface } from 'node:readline/promises';
import { load, save, ensure, hash, lockWorkspace } from '../common.mjs';
import { base, home, init, configure } from './config.mjs';
import { readEndpoint } from '../transport/endpoint.mjs';
import { TerminalSandbox } from '../execution/sandbox.mjs';
import { globalMode, isolatedMode } from '../permissions.mjs';
import { installed, pinProfile } from './startup.mjs';
import { sourceRoots } from '../conversations/transcripts.mjs';
import { launch } from '../execution/browser.mjs';
import { preferredLocale } from './preferences.mjs';
import { translator } from '../../shared/i18n/index.js';

export const profile = (root) => path.join(home, 'profiles', hash(root).slice(0, 24) + '.json');
export const geminiConfig = path.join(home, 'gemini-demo.json');
async function nextAdminPort() {
  let adminPort = 4317;
  while (!(await portAvailable(adminPort)) || !(await portAvailable(adminPort + 1))) {
    adminPort += 4; // Leave the demo preview (4320) alone.
    ensure(adminPort < 4500, 'No available loopback ports');
  }
  return adminPort;
}
function createPlaygroundRoot() {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(home, 'gemini-playground-'));
  fs.cpSync(path.join(base, 'demo'), root, { recursive: true });
  return root;
}
export async function prepareProfile(root) {
  const file = root ? profile(root) : geminiConfig;
  const lock = await lockWorkspace(file, 5000);
  try {
    if (fs.existsSync(file)) return file;
    // Select ports once, never move an existing profile or its OAuth endpoint.
    const adminPort = await nextAdminPort();
    const demo = !root;
    if (demo) root = createPlaygroundRoot();
    return init(root, file, { demo, adminPort, mcpPort: adminPort + 1 });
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
const pendingDiagnostics = new Map();
export function diagnostics(cfg) {
  const existing = pendingDiagnostics.get(cfg.projectId);
  if (existing) return existing;
  const run = runDiagnostics(cfg).finally(() => pendingDiagnostics.delete(cfg.projectId));
  pendingDiagnostics.set(cfg.projectId, run);
  return run;
}
async function runDiagnostics(cfg) {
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
    commandMode: globalMode(cfg.storage),
    sandbox: !isolatedMode(globalMode(cfg.storage))
      ? 'None'
      : (await new TerminalSandbox(cfg).probeAsync({
            fresh: true,
            network: globalMode(cfg.storage) === 'workspace',
          }))
        ? 'Verified'
        : 'Unavailable',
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
    const file = root ? profile(root) : geminiConfig;
    const existing = fs.existsSync(file);
    const adminPort = existing ? 4317 : await nextAdminPort();
    const raw = existing
      ? load(file)
      : {
          root: root || '',
          adminPort,
          mcpPort: adminPort + 1,
          publicOrigin: '',
          ignore: [],
          browser: 'auto',
          browserOrigins: root ? [] : ['http://127.0.0.1:4320'],
        };
    ensure(!existing || !root || root === raw.root, 'Project mismatch');
    console.log(`Orbit · ${raw.root || t('cli.playground')}\n${file}`);
    delete raw.sandbox;
    delete raw.commands;
    delete raw.workflows;
    console.log(t('preset.global') + ': ' + t.value('mode', globalMode(home)));
    delete raw.readOnly;
    delete raw.allowPush;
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
    if (/^yes$/i.test(await ask(t('cli.save'), 'no'))) {
      if (!raw.root) raw.root = createPlaygroundRoot();
      const cfg = configure(raw, home, file);
      save(file, raw);
      if (/^yes$/i.test(await ask(t('cli.pin'), 'no'))) pinProfile(cfg, true);
      console.log(t('cli.saved'));
      for (const mode of ['browser', 'antigravity']) console.log(`  npm run ${mode} -- --config "${file}"`);
    }
  } finally {
    rl.close();
  }
}
