import { randomUUID, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { once } from 'node:events';

export const uid = () => randomUUID();
export const token = () => randomBytes(32).toString('base64url');
export const hash = (data) => createHash('sha256').update(data).digest('hex');
export const now = () => new Date().toISOString();
export const clip = (text, limit = 12000) =>
  text.length > limit ? text.slice(0, limit) + '\n… [truncated]' : text;
export function ensure(condition, message) {
  if (!condition) throw new Error(message);
}
export function inside(parent, file) {
  const rel = path.relative(parent, file);
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
}
export function errorText(error) {
  if (error.code && error.syscall) return `${error.syscall}: ${error.code}`;
  return clip(error.message || String(error), 1200);
}
export function removeIfExists(file) {
  try {
    fs.unlinkSync(file);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}
export function atomic(file, content, mode = 0o600) {
  const tmp = path.join(path.dirname(file), `.orbit-${uid()}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } finally {
    try {
      removeIfExists(tmp);
    } catch {
      /* Best-effort cleanup of temp file; do not mask primary error. */
    }
  }
}
export function load(file, fallback) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : fallback;
}
export function loadSafe(file, fallback, parse = (v) => v) {
  if (!fs.existsSync(file)) return fallback;
  try {
    const value = parse(load(file));
    return value === undefined ? fallback : value;
  } catch {
    try {
      fs.renameSync(file, `${file}.corrupt-${Date.now()}.json`);
    } catch {
      /* Best-effort backup of corrupt file; never mask fallback recovery. */
    }
    console.warn('Orbit: recovered corrupt state file:', path.basename(file));
    return fallback;
  }
}
export const save = (file, value) => atomic(file, JSON.stringify(value, null, 2) + '\n');
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function trimmedEnv({ network = false } = {}) {
  const allow = new Set([
    'path',
    'pathext',
    'systemroot',
    'windir',
    'comspec',
    'temp',
    'tmp',
    'tmpdir',
    'appdata',
    'localappdata',
    'home',
    'userprofile',
    'lang',
    'lc_all',
    'term',
    'programfiles',
    'programfiles(x86)',
    'programdata',
    'homedrive',
    'homepath',
    ...(network ? ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'] : []),
  ]);
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allow.has(key.toLowerCase()))),
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

// Kernel-owned IPC lock. Services fail fast; short-lived first-run tasks can wait.
export async function lockWorkspace(root, waitMs = 0) {
  const name = 'orbit-workbench-' + hash(process.platform === 'win32' ? root.toLowerCase() : root);
  const endpoint =
    process.platform === 'win32'
      ? '\\\\.\\pipe\\' + name
      : process.platform === 'linux'
        ? '\0' + name
        : path.join('/tmp', name);
  const deadline = Date.now() + waitMs;
  for (;;) {
    const server = net.createServer((socket) => socket.destroy());
    try {
      await once(server.listen(endpoint), 'listening');
      return server;
    } catch (cause) {
      if (cause.code !== 'EADDRINUSE' || Date.now() >= deadline)
        throw Object.assign(
          new Error('This workspace already has an Orbit service or the lock is unavailable.', { cause }),
          { code: 'ORBIT_WORKSPACE_BUSY' },
        );
      await pause(200);
    }
  }
}
