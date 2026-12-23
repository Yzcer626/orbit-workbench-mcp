import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensure, inside, trimmedEnv } from './common.mjs';

const windows = process.platform === 'win32';
const launcher = fs.readFileSync(new URL('./sandbox.py', import.meta.url), 'utf8');
const unavailable = 'Terminal sandbox is unavailable';

// Bind mounts isolate paths, not other names of the same inode. Reject hard
// links, devices, sockets and Windows junctions before granting a writable bind.
function checkTree(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isSymbolicLink() && !windows) continue; // resolved inside the namespace
    if (entry.isDirectory()) checkTree(file);
    else
      ensure(entry.isFile() && fs.lstatSync(file).nlink === 1, 'Links and special files are not supported');
  }
}

export class TerminalSandbox {
  constructor(cfg) {
    this.cfg = cfg;
  }
  invocation(command) {
    const { root } = this.cfg;
    const python = '/usr/bin/python3';
    const args = ['-I', '-S', '-c', launcher, root, process.platform, ...command];
    return windows
      ? {
          executable: path.join(process.env.SystemRoot, 'System32', 'wsl.exe'),
          args: ['--cd', root, '--exec', python, ...args],
        }
      : { executable: python, args };
  }
  wrap({ executable, args }) {
    checkTree(this.cfg.root);
    return this.invocation([executable, ...args]);
  }
  probe() {
    if (!windows && process.platform !== 'linux') return false;
    const { root, storage } = this.cfg;
    try {
      if (
        fs.realpathSync.native(root) !== root ||
        (windows && !/^[A-Za-z]:\\/.test(root)) ||
        ['/usr', '/bin', '/lib', '/lib64'].some((d) => !windows && (inside(d, storage) || inside(d, root)))
      )
        return false;
      const { executable, args } = this.invocation([]);
      return (
        spawnSync(executable, args, {
          cwd: root,
          env: trimmedEnv(),
          stdio: 'ignore',
          windowsHide: true,
          timeout: 15000,
        }).status === 0
      );
    } catch {
      return false;
    }
  }
}
