import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { base, profileId } from './config.mjs';
import { ensure, load, loadSafe, removeIfExists, save, systemExe, token, trimmedEnv } from '../common.mjs';

const browserProfile = z
  .string()
  .max(64)
  .regex(/^$|^(?!-)(?!.*\.\.)[A-Za-z0-9 _.-]+$/);
const schema = z.strictObject({
  openGemini: z.boolean(),
  reuseTab: z.boolean(),
  projectName: z
    .string()
    .max(100)
    .regex(/^(?!-)[^\x00-\x1f"\\/]*$/),
  reconnect: z.boolean(),
  browserProfile,
});
const changes = schema.partial();
const defaults = {
  openGemini: true,
  reuseTab: true,
  projectName: '',
  reconnect: false,
  browserProfile: '',
};
const optionsFile = (cfg) => path.join(cfg.state, 'startup.json');
const pinFile = (storage) => path.join(storage, 'launch.json');
export function pinnedProfile(storage) {
  let pinned;
  try {
    pinned = load(pinFile(storage), null);
  } catch {
    throw new Error('Invalid launch profile');
  }
  if (pinned === null) return null;
  ensure(
    typeof pinned.filename === 'string' &&
      path.isAbsolute(pinned.filename) &&
      typeof pinned.projectId === 'string',
    'Invalid launch profile',
  );
  return pinned;
}
export function pinProfile(cfg, enabled, active = cfg) {
  ensure(
    typeof enabled === 'boolean' && cfg.filename && fs.existsSync(cfg.filename),
    'Invalid launch profile',
  );
  const file = pinFile(cfg.storage);
  if (enabled)
    save(file, {
      filename: cfg.filename,
      projectId: cfg.projectId,
      ...(active.projectId !== cfg.projectId && {
        workspace: { root: active.root, projectId: active.projectId },
      }),
    });
  else {
    let matches = false;
    try {
      matches = pinnedProfile(cfg.storage)?.filename === cfg.filename;
    } catch {
      // Allow unpinning to clean up a corrupt launch.json.
      matches = true;
    }
    if (matches) removeIfExists(file);
  }
}
export async function runningProfile(cfg, link) {
  if (!fs.existsSync(link)) return false;
  let url, res;
  try {
    url = new URL(fs.readFileSync(link, 'utf8'));
  } catch {
    return false;
  }
  ensure(
    url.origin === cfg.admin &&
      url.pathname === '/' &&
      !url.search &&
      !url.username &&
      !url.password &&
      /^#[\w-]{43}$/.test(url.hash),
    'Unexpected endpoint',
  );
  const headers = { 'x-orbit-admin': url.hash.slice(1) };
  try {
    res = await fetch(cfg.admin + '/api/startup', {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(2500),
    });
  } catch {
    return false;
  }
  ensure(res.ok, 'Cannot verify this workbench');
  const state = await res.json();
  ensure(state.identity === profileId(cfg), 'Running profile mismatch');
  return { url, headers, state };
}
export function installed() {
  return (
    process.platform === 'win32' &&
    !!process.env.LOCALAPPDATA &&
    fs.existsSync(path.join(process.env.LOCALAPPDATA, 'Programs', 'antigravity', 'Antigravity.exe'))
  );
}
export function chromeLocalStatePath(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    if (!env.LOCALAPPDATA) return null;
    return path.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'Local State');
  }
  if (platform === 'darwin') {
    if (!env.HOME) return null;
    return path.join(env.HOME, 'Library', 'Application Support', 'Google', 'Chrome', 'Local State');
  }
  const configHome = env.XDG_CONFIG_HOME || (env.HOME ? path.join(env.HOME, '.config') : null);
  return configHome ? path.join(configHome, 'google-chrome', 'Local State') : null;
}
function profileOrder(id) {
  if (id === 'Default') return [0, 0, id];
  const match = id.match(/^Profile (\d+)$/);
  if (match) return [1, Number(match[1]), id];
  return [2, 0, id];
}
const chromeProfileCache = new Map();
export function listChromeProfiles(localStatePath = chromeLocalStatePath()) {
  if (!localStatePath) return [];
  let key;
  try {
    const stat = fs.statSync(localStatePath);
    key = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch {
    chromeProfileCache.delete(localStatePath);
    return [];
  }
  const hit = chromeProfileCache.get(localStatePath);
  if (hit && hit.key === key) return hit.profiles;
  let cache;
  try {
    cache = JSON.parse(fs.readFileSync(localStatePath, 'utf8').replace(/^\uFEFF/, ''))?.profile?.info_cache;
  } catch {
    return [];
  }
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return [];
  const profiles = [];
  for (const [id, info] of Object.entries(cache)) {
    if (!id || !browserProfile.safeParse(id).success) continue;
    if (!info || typeof info !== 'object' || Array.isArray(info)) continue;
    const name = typeof info.name === 'string' ? info.name.trim() : '';
    const gaia = typeof info.gaia_name === 'string' ? info.gaia_name.trim() : '';
    const user = typeof info.user_name === 'string' ? info.user_name.trim() : '';
    const account = gaia || user;
    const label = name && account && name !== account ? `${name} (${account})` : name || account || id;
    profiles.push({ id, name: name || id, account, label });
  }
  profiles.sort((a, b) => {
    const [ag, an, ai] = profileOrder(a.id);
    const [bg, bn, bi] = profileOrder(b.id);
    return ag - bg || an - bn || ai.localeCompare(bi);
  });
  if (chromeProfileCache.size > 8) chromeProfileCache.clear();
  chromeProfileCache.set(localStatePath, { key, profiles });
  return profiles;
}
export function findChrome(platform = process.platform, env = process.env, exists = fs.existsSync) {
  const candidates =
    platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
          .filter(Boolean)
          .map((dir) => path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            env.HOME &&
              path.join(
                env.HOME,
                'Applications',
                'Google Chrome.app',
                'Contents',
                'MacOS',
                'Google Chrome',
              ),
          ].filter(Boolean)
        : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/local/bin/google-chrome'];
  return candidates.find((candidate) => exists(candidate)) || null;
}
export function browserLaunchCommand(
  url,
  { profile = '', platform = process.platform, env = process.env, chrome = findChrome(platform, env) } = {},
) {
  if (platform !== 'win32' && platform !== 'darwin' && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    throw new Error('No display');
  }
  if (profile && browserProfile.safeParse(profile).success && chrome) {
    return { executable: chrome, args: [`--profile-directory=${profile}`, url], detached: true };
  }
  if (platform === 'win32') {
    return {
      executable: path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', url],
      detached: false,
    };
  }
  if (platform === 'darwin') {
    return { executable: '/usr/bin/open', args: [url], detached: false };
  }
  return { executable: 'xdg-open', args: [url], detached: false };
}
export async function openBrowser(url, options = {}) {
  const env = trimmedEnv();
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    for (const name of [
      'DISPLAY',
      'WAYLAND_DISPLAY',
      'DBUS_SESSION_BUS_ADDRESS',
      'XDG_CURRENT_DESKTOP',
      'XDG_RUNTIME_DIR',
      'XAUTHORITY',
    ])
      if (process.env[name]) env[name] = process.env[name];
  }
  const cmd = browserLaunchCommand(url, { profile: options?.profile || '', env: process.env });
  if (cmd.detached) {
    await new Promise((resolve, reject) => {
      const child = spawn(cmd.executable, cmd.args, {
        cwd: base,
        env,
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
    return;
  }
  await promisify(execFile)(cmd.executable, cmd.args, {
    cwd: base,
    env,
    windowsHide: true,
    timeout: 8000,
    maxBuffer: 4096,
  });
}
const outcomes = new Set([
  'missing',
  'unverified',
  'ambiguous',
  'timeout',
  'unsupported',
  'focus',
  'manual',
  'project',
  'app',
  'opened',
  'reused',
  'busy',
]);
async function openApp(options, signal) {
  if (process.platform !== 'win32') return 'platform';
  if (!installed()) return 'missing';
  const args = [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-File',
    path.join(base, 'platform', 'windows', 'antigravity.ps1'),
  ];
  if (options.orbitPanel) args.push('-OrbitPanel');
  if (!options.openGemini) args.push('-AppOnly');
  if (options.reuseTab) args.push('-ReuseTab');
  if (options.projectName) args.push('-ProjectName', options.projectName);
  const { stdout } = await promisify(execFile)(
    systemExe('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args,
    { cwd: base, windowsHide: true, signal, timeout: 70000, env: trimmedEnv(), maxBuffer: 4096 },
  );
  const [status, panel] = stdout.trim().split('|');
  if (!outcomes.has(status)) return 'unsupported';
  if (!options.orbitPanel) return status;
  return { status, panel: ['opened', 'reused'].includes(panel) ? panel : 'missing' };
}
export class Startup {
  constructor(
    cfg,
    oneClick = false,
    run = openApp,
    browser = openBrowser,
    listProfiles = listChromeProfiles,
  ) {
    this.cfg = cfg;
    this.run = run;
    this.browser = browser;
    this.listProfiles = listProfiles;
    this.tickets = new Map();
    this.controller = new AbortController();
    const file = optionsFile(cfg);
    const saved = loadSafe(file, null, (v) => {
      ensure(v && typeof v === 'object' && !Array.isArray(v), 'Invalid startup settings');
      return v;
    });
    // Older profiles could force Antigravity on regular starts. The launcher now decides.
    if (saved && typeof saved === 'object') {
      delete saved.autoOpen;
      if (saved.browserProfile === undefined) saved.browserProfile = '';
    }
    const parsed = saved ? schema.safeParse(saved) : null;
    this.options = parsed?.success ? parsed.data : { ...defaults, reconnect: oneClick };
    if ((!saved || !parsed?.success) && oneClick) save(file, this.options);
    this.status = 'idle';
  }
  get identity() {
    return profileId(this.cfg);
  }
  ticket() {
    const ticket = token();
    if (this.tickets.size >= 8) this.tickets.delete(this.tickets.keys().next().value);
    this.tickets.set(ticket, Date.now() + 60000);
    return ticket;
  }
  consumeTicket(ticket) {
    const expires = this.tickets.get(ticket);
    this.tickets.delete(ticket);
    return expires > Date.now();
  }
  async launch(mode) {
    ensure(mode === 'browser' || mode === 'antigravity', 'Invalid startup settings');
    // App launches never mint a web console ticket or invoke the system browser.
    if (mode === 'antigravity') return this.open(true);
    // Never put the console's long-lived admin key on a browser command line.
    // Only the local console can redeem this short-lived, single-use fragment.
    const browserOptions = this.options.browserProfile
      ? { profile: this.options.browserProfile }
      : undefined;
    const ticket = this.ticket();
    let consoleOpened = true;
    try {
      await this.browser(`${this.cfg.admin}/#open=${ticket}`, browserOptions);
    } catch {
      this.tickets.delete(ticket);
      consoleOpened = false;
    }
    let status = 'consoleOnly';
    if (this.options.openGemini) {
      try {
        await this.browser('https://gemini.google.com/app', browserOptions);
        status = 'browser';
      } catch {
        status = 'browserFailed';
      }
    }
    if (!this.pending) this.status = status;
    return { consoleOpened, status };
  }
  state(active = this.cfg) {
    let pinned = false;
    // A broken default shortcut must not prevent access to a running console.
    try {
      const saved = pinnedProfile(this.cfg.storage);
      pinned =
        !!saved &&
        saved.filename === this.cfg.filename &&
        (saved.workspace?.projectId ?? saved.projectId) === active.projectId;
    } catch {}
    return {
      options: this.options,
      status: this.status,
      installed: installed(),
      browserProfiles: this.listProfiles(),
      identity: this.identity,
      pinned,
    };
  }
  update(raw, auth) {
    // A single preference edit must not replay stale grant settings from another console.
    const next = changes.safeParse(raw);
    ensure(next.success && Object.keys(next.data).length, 'Invalid startup settings');
    const options = { ...this.options, ...next.data };
    if (options.reconnect !== this.options.reconnect) auth.reset();
    save(optionsFile(this.cfg), options);
    this.options = options;
    auth.reconnect = options.reconnect;
    return this.state(auth.w?.cfg);
  }
  open(orbitPanel = false) {
    if (this.pending) {
      if (orbitPanel && !this.openingPanel) return this.pending.then(() => this.open(true));
      return this.pending;
    }
    this.openingPanel = orbitPanel;
    this.status = 'opening';
    this.pending = Promise.resolve()
      .then(() => this.run({ ...this.options, orbitPanel }, this.controller.signal))
      .catch((e) => (e.killed ? 'timeout' : 'unsupported'))
      .then((result) => {
        const outcome = typeof result === 'string' ? { status: result } : result;
        this.status = outcome.status;
        this.pending = null;
        return outcome;
      });
    return this.pending;
  }
}
