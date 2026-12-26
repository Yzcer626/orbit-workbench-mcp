import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { base, home } from '../startup/config.mjs';
import { hash, removeIfExists, trimmedEnv, uid } from '../common.mjs';
import { endpointFile } from '../transport/endpoint.mjs';

const source = path.join(base, 'platform', 'windows', 'tray', 'mcp-tray.cs');
const icon = path.join(base, 'platform', 'windows', 'tray', 'orbit.ico');

function trayExePath(storage = home) {
  const digest = hash(Buffer.concat([fs.readFileSync(source), fs.readFileSync(icon)])).slice(0, 12);
  return path.join(storage, 'cache', `mcp-tray-${digest}.exe`);
}

export function buildTray(storage = home) {
  const out = trayExePath(storage);
  if (fs.existsSync(out)) return out;
  const root = path.join(process.env.SystemRoot, 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework']
    .map((name) => path.join(root, name, 'v4.0.30319', 'csc.exe'))
    .find((file) => fs.existsSync(file));
  if (!compiler) throw new Error('Windows .NET Framework compiler not found');
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  const tmp = `${out}.${uid()}.tmp`;
  try {
    execFileSync(
      compiler,
      [
        '/nologo',
        '/target:winexe',
        '/codepage:65001',
        '/warnaserror+',
        '/reference:System.Web.Extensions.dll',
        `/win32icon:${icon}`,
        `/out:${tmp}`,
        source,
      ],
      { windowsHide: true, stdio: 'inherit', timeout: 30000, env: trimmedEnv() },
    );
    try {
      fs.renameSync(tmp, out);
    } catch (err) {
      if (!fs.existsSync(out)) throw err;
    }
  } finally {
    try {
      removeIfExists(tmp);
    } catch {
      /* Best-effort cleanup of temp compiler output. */
    }
  }
  return out;
}

export function startTray(cfg) {
  if (process.platform !== 'win32') return;
  const warn = (err) => console.warn('Orbit MCP tray:', err.message);
  try {
    const exe = buildTray(cfg.storage);
    const child = spawn(exe, [endpointFile(cfg), String(process.pid)], { stdio: 'ignore' });
    child.on('error', warn);
    child.unref();
  } catch (err) {
    warn(err);
  }
}
