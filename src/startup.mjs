import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { base, profileId } from './config.mjs';
import { ensure, load, save, trimmedEnv } from './common.mjs';

const schema = z.strictObject({
  autoOpen: z.boolean(),
  openGemini: z.boolean(),
  reuseTab: z.boolean(),
  projectName: z
    .string()
    .max(100)
    .regex(/^(?!-)[^\x00-\x1f"\\/]*$/),
  reconnect: z.boolean(),
});
const defaults = { autoOpen: false, openGemini: true, reuseTab: true, projectName: '', reconnect: false };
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
export function pinProfile(cfg, enabled) {
  ensure(
    typeof enabled === 'boolean' && cfg.filename && fs.existsSync(cfg.filename),
    'Invalid launch profile',
  );
  const file = pinFile(cfg.storage);
  if (enabled) save(file, { filename: cfg.filename, projectId: cfg.projectId });
  else if (pinnedProfile(cfg.storage)?.filename === cfg.filename) fs.unlinkSync(file);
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
    path.join(base, 'scripts', 'antigravity.ps1'),
  ];
  if (!options.openGemini) args.push('-AppOnly');
  if (options.reuseTab) args.push('-ReuseTab');
  if (options.projectName) args.push('-ProjectName', options.projectName);
  const { stdout } = await promisify(execFile)(
    path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args,
    { cwd: base, windowsHide: true, signal, timeout: 70000, env: trimmedEnv(), maxBuffer: 4096 },
  );
  const result = stdout.trim();
  return outcomes.has(result) ? result : 'unsupported';
}
export class Startup {
  constructor(cfg, oneClick = false, run = openApp) {
    this.cfg = cfg;
    this.run = run;
    this.controller = new AbortController();
    this.identity = profileId(cfg);
    const file = optionsFile(cfg);
    const saved = load(file, null);
    // Only the explicit one-click entry opts a new project into restartable grants.
    // Never override a previous choice, even on subsequent one-click launches.
    this.options = schema.parse(saved ?? { ...defaults, reconnect: oneClick });
    if (!saved && oneClick) save(file, this.options);
    this.status = 'idle';
  }
  state() {
    let pinned = false;
    // A broken default shortcut must not prevent access to a running console.
    try {
      pinned = pinnedProfile(this.cfg.storage)?.filename === this.cfg.filename;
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
    const next = schema.safeParse(raw);
    ensure(next.success, 'Invalid startup settings');
    const options = next.data;
    if (options.reconnect !== this.options.reconnect) auth.reset();
    save(optionsFile(this.cfg), options);
    this.options = options;
    auth.reconnect = options.reconnect;
    return this.state();
  }
  open() {
    if (this.pending) return this.pending;
    this.status = 'opening';
    this.pending = Promise.resolve()
      .then(() => this.run(this.options, this.controller.signal))
      .catch((e) => (e.killed ? 'timeout' : 'unsupported'))
      .then((status) => {
        this.status = status;
        this.pending = null;
        return { status };
      });
    return this.pending;
  }
}
