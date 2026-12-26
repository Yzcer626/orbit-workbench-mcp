import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { inside, trimmedEnv } from '../common.mjs';

const windows = process.platform === 'win32';
const execFileAsync = promisify(execFile);
const launcher = fs.readFileSync(new URL('./sandbox.py', import.meta.url), 'utf8');
const PROBE_TTL_MS = 30_000;
const probeCache = new Map();

export function clearProbeCache() {
  probeCache.clear();
}

function canProbe(cfg) {
  if (!windows && process.platform !== 'linux') return false;
  const { root, storage } = cfg;
  return (
    fs.realpathSync.native(root) === root &&
    (!windows || /^[A-Za-z]:\\/.test(root)) &&
    !['/usr', '/bin', '/lib', '/lib64'].some((d) => !windows && (inside(d, storage) || inside(d, root)))
  );
}

function relPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/') || '.';
}

function assertTreeEntry(root, file, isFile, nlink) {
  if (!isFile)
    throw new Error(`Links and special files are not supported in sandbox: ${relPath(root, file)}`);
  if (nlink !== 1)
    throw new Error(
      `Links and special files are not supported in sandbox: ${relPath(root, file)} (hard link, e.g. pnpm store)`,
    );
}

// Bind mounts isolate paths, not other names of the same inode. Reject hard
// links, devices, sockets and Windows junctions before granting a writable bind.
function checkTree(root, dir = root) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink() && !windows) continue; // resolved inside the namespace
    if (entry.isDirectory()) checkTree(root, file);
    else assertTreeEntry(root, file, entry.isFile(), entry.isFile() ? fs.lstatSync(file).nlink : 0);
  }
}

async function checkTreeAsync(root, dir = root) {
  const queue = [dir];
  while (queue.length) {
    const current = queue.pop();
    const entries = await fs.promises.readdir(current, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const file = path.join(current, entry.name);
      if (entry.isSymbolicLink() && !windows) continue; // resolved inside the namespace
      if (entry.isDirectory()) queue.push(file);
      else if (!entry.isFile()) assertTreeEntry(root, file, false, 0);
      else files.push(file);
    }
    for (let i = 0; i < files.length; i += 32) {
      const batch = files.slice(i, i + 32);
      const stats = await Promise.all(batch.map((file) => fs.promises.lstat(file)));
      for (let j = 0; j < batch.length; j++) assertTreeEntry(root, batch[j], true, stats[j].nlink);
    }
  }
}

export class TerminalSandbox {
  constructor(cfg) {
    this.cfg = cfg;
  }
  invocation(command, { network = false } = {}) {
    const { root } = this.cfg;
    const python = '/usr/bin/python3';
    const args = [
      '-I',
      '-S',
      '-c',
      launcher,
      root,
      process.platform,
      network ? 'net' : 'offline',
      ...command,
    ];
    return windows
      ? {
          executable: path.join(process.env.SystemRoot, 'System32', 'wsl.exe'),
          args: ['--cd', root, '--exec', python, ...args],
        }
      : { executable: python, args };
  }
  wrap({ executable, args }, options = {}) {
    checkTree(this.cfg.root);
    return this.invocation([executable, ...args], options);
  }
  async wrapAsync({ executable, args }, options = {}) {
    await checkTreeAsync(this.cfg.root);
    return this.invocation([executable, ...args], options);
  }
  probe({ fresh = false, network = false } = {}) {
    const key = `${this.cfg.root}\0${this.cfg.storage}\0${network ? 'net' : 'offline'}`;
    try {
      if (!canProbe(this.cfg)) {
        probeCache.delete(key);
        return false;
      }
      if (!fresh && probeCache.get(key) > Date.now()) return true;
      const { executable, args } = this.invocation([], { network });
      const ok =
        spawnSync(executable, args, {
          cwd: this.cfg.root,
          env: trimmedEnv({ network }),
          stdio: 'ignore',
          windowsHide: true,
          timeout: 15000,
        }).status === 0;
      if (ok) probeCache.set(key, Date.now() + PROBE_TTL_MS);
      else probeCache.delete(key);
      return ok;
    } catch {
      probeCache.delete(key);
      return false;
    }
  }
  async probeAsync({ fresh = false, network = false } = {}) {
    const key = `${this.cfg.root}\0${this.cfg.storage}\0${network ? 'net' : 'offline'}`;
    try {
      if (!canProbe(this.cfg)) {
        probeCache.delete(key);
        return false;
      }
      if (!fresh && probeCache.get(key) > Date.now()) return true;
      const { executable, args } = this.invocation([], { network });
      await execFileAsync(executable, args, {
        cwd: this.cfg.root,
        env: trimmedEnv({ network }),
        windowsHide: true,
        timeout: 15000,
        maxBuffer: 4096,
      });
      probeCache.set(key, Date.now() + PROBE_TTL_MS);
      return true;
    } catch {
      probeCache.delete(key);
      return false;
    }
  }
}
