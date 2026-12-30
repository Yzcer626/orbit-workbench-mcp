import fs from 'node:fs';
import path from 'node:path';
import { execFile, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { base, configure, profileId } from '../startup/config.mjs';
import { ensure, load, pause, save, systemExe, trimmedEnv } from '../common.mjs';
import { en } from '../../shared/i18n/en.js';

const options = () => ({ windowsHide: true, env: trimmedEnv() });
const powershell = () => systemExe('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

async function executable() {
  if (process.platform !== 'win32') return 'tailscale';
  const file = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
  if (fs.existsSync(file)) return file;
  // The MSI records the selected directory here. The running launcher's PATH
  // still predates installation, and the directory can contain non-ASCII text.
  try {
    const { stdout } = await promisify(execFile)(
      powershell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; [Microsoft.Win32.Registry]::GetValue('HKEY_LOCAL_MACHINE\\SOFTWARE\\Tailscale IPN','','')",
      ],
      { ...options(), timeout: 4000 },
    );
    const dir = stdout.trim();
    if (path.isAbsolute(dir)) {
      const custom = path.join(dir, 'tailscale.exe');
      if (fs.existsSync(custom)) return custom;
    }
  } catch {
    // Installations without the MSI registry entry can still be on PATH.
  }
  return 'tailscale.exe';
}

function foreground(cli, args) {
  return fork(new URL('./funnel-process.mjs', import.meta.url), [cli, ...args], {
    ...options(),
    execArgv: [],
    silent: true,
  });
}

// Both `up` and `funnel` can ask for approval before completing. Only open
// Tailscale's own sign-in/approval links, never the advertised server URL.
async function command(args, { cli, launch, browser, timeout, warn }, origin) {
  const child = launch(cli, args);
  const failure = origin ? en['error.funnelStopped'] : en['error.tailscaleDns'];
  // With an explicitly disconnected fork, Node on Windows can emit exit
  // without close. The worker exits only after its CLI child has closed.
  const closed = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', () => resolve(null));
  });
  let stopping = false,
    ready = false;
  const session = {
    async close() {
      stopping = true;
      if (child.connected) child.disconnect();
      const exited = await Promise.race([closed.then(() => true), pause(2000).then(() => false)]);
      if (!exited) {
        try {
          child.kill();
        } catch {
          /* Child already exited. */
        }
        await Promise.race([closed, pause(500)]);
      }
    },
  };
  let timer;
  try {
    await new Promise((resolve, reject) => {
      const fail = () => reject(new Error(failure));
      timer = setTimeout(fail, timeout);
      const readers = [];
      closed.then((code) => {
        for (const rl of readers) rl.close();
        if (!origin && code === 0) return resolve();
        if (ready && !stopping) {
          session.error = failure;
          warn(failure);
          session.onStopped?.();
        }
        fail();
      });
      for (const input of [child.stdout, child.stderr]) {
        const rl = createInterface({ input });
        readers.push(rl);
        rl.on('line', (text) => {
          const line = text.trim();
          if (/^https:\/\/(login|console)\.tailscale\.com\/\S+$/.test(line)) {
            if (browser) Promise.resolve(browser(line)).catch(() => console.warn(line));
            else console.warn(line);
          } else if (origin && input === child.stdout && (line === origin || line === origin + '/')) {
            ready = true;
            resolve();
          } else if (input === child.stderr && line) console.warn(line);
        });
      }
    });
    return session;
  } catch (error) {
    await session.close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function status({ run, cli }, args) {
  const { stdout } = await run(cli, args, { ...options(), timeout: 10000 });
  return JSON.parse(stdout);
}

async function startWindows({ cli, browser, run }) {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-File',
    path.join(base, 'platform', 'windows', 'tailscale.ps1'),
    '-Cli',
    cli,
  ];
  if (browser) args.push('-Desktop');
  try {
    const { stdout } = await run(powershell(), args, { ...options(), timeout: 10000 });
    return stdout.trim() === 'starting';
  } catch {
    // The CLI may still work if PowerShell or the tray is unavailable.
    return false;
  }
}

async function probe(settings, installed = false) {
  settings.cli = await settings.resolveCli();
  const starting = await settings.startClient?.(settings);
  // The service can be running before the local CLI socket is ready.
  const deadline = Date.now() + Math.min(settings.timeout, 10000);
  for (;;) {
    try {
      return await status(settings, ['status', '--json', '--peers=false']);
    } catch (error) {
      if (!installed && error.code === 'ENOENT') throw error;
      ensure((starting || installed) && Date.now() < deadline, en['error.tailscaleMissing']);
      await pause(500);
    }
  }
}

async function initialStatus(settings) {
  const { browser, notify, spawnInstaller } = settings;
  try {
    return await probe(settings);
  } catch (error) {
    ensure(error.code === 'ENOENT' && browser && spawnInstaller, en['error.tailscaleMissing']);
  }
  notify('cli.tailscaleInstall');
  // WinGet needs the terminal for live download progress and interactive prompts.
  // Give the download and the Windows setup wizard time to finish together.
  const installer = spawnInstaller(
    'winget.exe',
    ['install', '--id', 'Tailscale.Tailscale', '--exact', '--source', 'winget', '--interactive'],
    { env: trimmedEnv(), stdio: 'inherit', timeout: 15 * 60_000 },
  );
  const [code] = await once(installer, 'close').catch(() => []);
  ensure(!installer.killed, en['error.tailscaleInstallTimeout']);
  ensure(code === 0, en['error.tailscaleInstall']);
  return probe(settings, true);
}

async function hostname(settings) {
  let state = await initialStatus(settings);
  // Windows can report NoState/Starting both during service startup and
  // after `up` exits. Wait for the actual node name, never use a cached DNS name.
  const starting = () => ['NoState', 'Starting'].includes(state?.BackendState);
  const read = () => status(settings, ['status', '--json', '--peers=false']);
  let deadline = Date.now() + Math.min(settings.timeout, 15000);
  let attemptedLogin = false;
  const grace = Date.now() + 1500;
  for (;;) {
    const needsLogin = ['NeedsLogin', 'Stopped'].includes(state?.BackendState);
    if (!attemptedLogin && settings.browser && (needsLogin || (starting() && Date.now() >= grace))) {
      settings.notify('cli.tailscaleLogin');
      try {
        await command(['up'], settings);
      } catch (err) {
        if (starting()) throw new Error(en['error.tailscaleStarting']);
        throw err;
      }
      attemptedLogin = true;
      deadline = Date.now() + Math.min(settings.timeout, 15000);
    } else if (starting() || (state?.BackendState === 'Running' && !state.Self?.DNSName)) {
      const remaining = deadline - Date.now();
      ensure(remaining > 0, en[starting() ? 'error.tailscaleStarting' : 'error.tailscaleDns']);
      await pause(Math.min(500, remaining));
    } else break;
    state = await read();
  }
  const name = state?.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
  ensure(
    state?.BackendState === 'Running' && /^[a-z0-9.-]+\.ts\.net$/.test(name),
    en['error.tailscaleDns'],
  );
  return `https://${name}`;
}

// Called with the project lock and both loopback sockets held. Resolve the
// issuer before creating the OAuth provider or reading its saved grants.
export async function connectFunnel(
  cfg,
  {
    requested = false,
    browser,
    run = promisify(execFile),
    resolveCli = executable,
    startClient = process.platform === 'win32' ? startWindows : undefined,
    spawnInstaller = process.platform === 'win32' ? spawn : undefined,
    launch = foreground,
    timeout = browser ? 180000 : 15000,
    notify = () => {},
    warn = () => {},
  } = {},
) {
  if (!requested && (cfg.funnel === false || (cfg.publicOrigin && !cfg.funnel))) return;
  const settings = { browser, run, resolveCli, startClient, spawnInstaller, launch, timeout, notify, warn };
  let session;
  try {
    const publicOrigin = await hostname(settings);
    ensure(
      requested || !cfg.publicOrigin || publicOrigin === cfg.publicOrigin,
      en['error.tailscaleChanged'],
    );
    // Automatic startup must not replace a user's private Serve handler or a
    // different project's Funnel. Leave all other ports and sessions alone.
    const active = await status(settings, ['funnel', 'status', '--json']);
    ensure(
      ![active, ...Object.values(active?.Foreground ?? {})].some((s) => s?.TCP?.[443]),
      en['error.funnelBusy'],
    );
    notify('cli.funnelStarting');
    session = await command(
      ['funnel', '--https=443', `http://127.0.0.1:${cfg.mcpPort}`],
      settings,
      publicOrigin,
    );
    if (!cfg.funnel || cfg.publicOrigin !== publicOrigin) {
      // Approval may have taken a while. Do not overwrite an edited profile or
      // adopt a different project's permissions/ports without restarting.
      const raw = load(cfg.filename);
      ensure(
        profileId(configure(raw, cfg.storage, cfg.filename)) === profileId(cfg),
        'Running profile mismatch',
      );
      const updated = { ...raw, publicOrigin, funnel: true };
      session.profile = configure(updated, cfg.storage, cfg.filename);
      save(cfg.filename, updated);
    }
    return session;
  } catch (error) {
    await session?.close();
    if (requested || session) throw error;
    warn(error.message);
    return { error: error.message };
  }
}
