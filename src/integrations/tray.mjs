import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { base } from '../startup/config.mjs';
import { endpointFile } from '../transport/endpoint.mjs';

const exe = path.join(base, 'mcp-tray.exe');
const source = path.join(base, 'platform', 'windows', 'tray', 'mcp-tray.cs');
const icon = path.join(base, 'platform', 'windows', 'tray', 'orbit.ico');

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
      `/win32icon:${icon}`,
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
    const builtAt = fs.statSync(exe, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if ([source, icon].some((file) => fs.statSync(file).mtimeMs > builtAt)) buildTray();
    const child = spawn(exe, [endpointFile(cfg), String(process.pid)], { stdio: 'ignore' });
    child.on('error', warn);
    child.unref();
  } catch (err) {
    warn(err);
  }
}
