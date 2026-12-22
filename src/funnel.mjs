import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { configure } from './config.mjs';
import { ensure, load, save, trimmedEnv } from './common.mjs';

const cli = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale';
const options = () => ({ windowsHide: true, env: trimmedEnv() });

// Resolve the issuer before constructing the OAuth provider. Only --funnel
// opts a profile in; an ordinary publicOrigin can still use any other proxy.
export async function funnelProfile(cfg, requested, run = promisify(execFile)) {
  if (!requested && !cfg.funnel) return cfg;
  let status;
  try {
    const { stdout } = await run(cli, ['status', '--json', '--peers=false'], {
      ...options(),
      timeout: 10000,
    });
    status = JSON.parse(stdout);
  } catch {
    throw new Error('Tailscale CLI unavailable. Install Tailscale and sign in before using --funnel.');
  }
  const name = status?.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
  ensure(
    status?.BackendState === 'Running' && /^[a-z0-9.-]+\.ts\.net$/.test(name),
    'Sign in to Tailscale and enable MagicDNS.',
  );
  const publicOrigin = `https://${name}`;
  if (cfg.funnel && cfg.publicOrigin === publicOrigin) return cfg;
  ensure(
    requested || publicOrigin === cfg.publicOrigin,
    'Tailscale hostname changed. Run with --funnel to update this project.',
  );
  return configure({ ...load(cfg.filename), publicOrigin, funnel: true }, cfg.storage, cfg.filename);
}

// Use a foreground proxy for this process only. Never reset global Serve/Funnel
// settings or forward a port before Orbit has successfully bound it.
export async function startFunnel(cfg, signal, launch = spawn) {
  const child = launch(cli, ['funnel', '--https=443', `http://127.0.0.1:${cfg.mcpPort}`], {
    ...options(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = () => child.kill();
  signal.addEventListener('abort', stop, { once: true });
  process.once('exit', stop);
  // The CLI may first ask for account approval. Do not remember a public
  // profile just because the process spawned: wait for its HTTPS announcement.
  await new Promise((resolve, reject) => {
    let ready = false;
    child.once('error', reject);
    child.once('close', () => {
      process.off('exit', stop);
      signal.removeEventListener('abort', stop);
      if (!ready) reject(new Error('Tailscale Funnel did not start.'));
      else if (!signal.aborted) console.error('Orbit: Tailscale Funnel stopped.');
    });
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input }).on('line', (line) => {
        if (input === child.stdout) console.log(line);
        else console.error(line);
        if (line.includes(cfg.publicOrigin)) {
          ready = true;
          resolve();
        }
      });
    }
  });
  const raw = load(cfg.filename);
  if (!raw.funnel || raw.publicOrigin !== cfg.publicOrigin)
    save(cfg.filename, { ...raw, publicOrigin: cfg.publicOrigin, funnel: true });
}
