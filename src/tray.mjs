import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { base } from './config.mjs';
import { endpointFile } from './endpoint.mjs';

const exe = path.join(base, 'mcp-tray.exe');
const source = path.join(base, 'mcp-tray.cs');

export function buildTray() {
  const root = path.join(process.env.SystemRoot, 'Microsoft.NET');
  const compiler = ['Framework64', 'Framework']
    .map((name) => path.join(root, name, 'v4.0.30319', 'csc.exe'))
    .find((file) => fs.existsSync(file));
  if (!compiler) throw new Error('Windows .NET Framework compiler not found');
  execFileSync(
    compiler,
    [
      '/nologo',
      '/target:winexe',
      '/codepage:65001',
      '/warnaserror+',
      '/reference:System.Web.Extensions.dll',
      `/out:${exe}`,
      source,
    ],
    { windowsHide: true, stdio: 'inherit' },
  );
}

export function startTray(cfg) {
  if (process.platform !== 'win32') return;
  const warn = (err) => console.warn('Orbit MCP tray:', err.message);
  try {
    if (!fs.existsSync(exe) || fs.statSync(exe).mtimeMs < fs.statSync(source).mtimeMs) buildTray();
    const child = spawn(exe, [endpointFile(cfg), String(process.pid)], { stdio: 'ignore' });
    child.on('error', warn);
    child.unref();
  } catch (err) {
    warn(err);
  }
}
