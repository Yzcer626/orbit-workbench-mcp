import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { base, profileId } from './config.mjs';
import { ensure, load, loadSafe, removeIfExists, save, token, trimmedEnv } from '../common.mjs';

const schema = z.strictObject({
  openGemini: z.boolean(),
  reuseTab: z.boolean(),
  projectName: z
    .string()
    .max(100)
    .regex(/^(?!-)[^\x00-\x1f"\\/]*$/),
  reconnect: z.boolean(),
});
const changes = schema.partial();
const defaults = { openGemini: true, reuseTab: true, projectName: '', reconnect: false };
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
export async function openBrowser(url) {
  const env = trimmedEnv();
  let executable,
    args = [url];
  if (process.platform === 'win32') {
    executable = path.join(process.env.SystemRoot, 'System32', 'rundll32.exe');
    args = ['url.dll,FileProtocolHandler', url];
  } else if (process.platform === 'darwin') {
    executable = '/usr/bin/open';
  } else {
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw new Error('No display');
    executable = 'xdg-open';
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
  await promisify(execFile)(executable, args, {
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
    path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args,
    { cwd: base, windowsHide: true, signal, timeout: 70000, env: trimmedEnv(), maxBuffer: 4096 },
  );
  const [status, panel] = stdout.trim().split('|');
  if (!outcomes.has(status)) return 'unsupported';
  if (!options.orbitPanel) return status;
  return { status, panel: ['opened', 'reused'].includes(panel) ? panel : 'missing' };
}
export class Startup {
  constructor(cfg, oneClick = false, run = openApp, browser = openBrowser) {
    this.cfg = cfg;
    this.run = run;
    this.browser = browser;
    this.tickets = new Map();
    this.controller = new AbortController();
    const file = optionsFile(cfg);
    const saved = loadSafe(file, null, (v) => {
      ensure(v && typeof v === 'object' && !Array.isArray(v), 'Invalid startup settings');
      return v;
    });
    // Older profiles could force Antigravity on regular starts. The launcher now decides.
    if (saved && typeof saved === 'object') delete saved.autoOpen;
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
    const ticket = this.ticket();
    let consoleOpened = true;
    try {
      await this.browser(`${this.cfg.admin}/#open=${ticket}`);
    } catch {
      this.tickets.delete(ticket);
      consoleOpened = false;
    }
    let status = 'consoleOnly';
    if (this.options.openGemini) {
      try {
        await this.browser('https://gemini.google.com/app');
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
