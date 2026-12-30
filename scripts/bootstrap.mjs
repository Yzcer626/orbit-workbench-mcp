// Keep this entry dependency-free: a fresh checkout has no node_modules yet.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { load, lockWorkspace } from '../src/common.mjs';

const base = fileURLToPath(new URL('../', import.meta.url));
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18)) {
  console.error(`Orbit: Node.js 22.18+ required (found ${process.version}).`);
  process.exit(1);
}

function ready() {
  const { packages } = load(path.join(base, 'package-lock.json'));
  return Object.entries(packages).every(([dir, pkg]) => {
    if (!dir || pkg.dev || pkg.optional) return true;
    try {
      return load(path.join(base, dir, 'package.json'))?.version === pkg.version;
    } catch {
      return false;
    }
  });
}

async function prepareDependencies() {
  if (ready()) return;
  // Two simultaneous double-clicks must never run npm ci over one another.
  const lock = await lockWorkspace(`${base}#bootstrap`, 300000);
  try {
    if (ready()) return;
    console.log('Orbit · 正在安装工作台依赖 / Installing Orbit dependencies…');
    const winNpm =
      process.platform === 'win32'
        ? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
        : '';
    const npm = process.env.npm_execpath || (winNpm && fs.existsSync(winNpm) ? winNpm : '');
    const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'];
    const result = spawnSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, {
      cwd: base,
      stdio: 'inherit',
      windowsHide: true,
    });
    if (result.status !== 0 || !ready()) throw new Error('Installation failed');
  } finally {
    lock.close();
  }
}

try {
  await prepareDependencies();
} catch (err) {
  console.error('Orbit:', err.message);
  console.error(
    '请检查 npm 和网络后重试 / Check npm and your network, then retry: npm ci --ignore-scripts',
  );
  process.exit(1);
}
await import('../src/cli.mjs');
