#!/usr/bin/env node
import { hookInput } from './conversations/hooks.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultConfig, demoConfig, getConfig, home, init, profileId } from './startup/config.mjs';
import { Workbench } from './workbench.mjs';
import { serve } from './transport/http.mjs';
import { buildMcp } from './transport/mcp.mjs';
import { profile, setup, prepareProfile, geminiConfig, diagnostics } from './startup/system.mjs';
import { openBrowser, pinnedProfile, runningProfile } from './startup/startup.mjs';
import { preparePanel } from './integrations/panel.mjs';
import { detectAntigravityWorkspace } from './integrations/panel-context.mjs';
import { startTray } from './integrations/tray.mjs';
import { connectFunnel } from './transport/funnel.mjs';
import { ensure, errorText, pause } from './common.mjs';
import { preferredLocale } from './startup/preferences.mjs';
import { translator } from '../shared/i18n/index.js';

const t = translator(preferredLocale(home));

async function currentConsole() {
  const ports = fs.existsSync(home)
    ? fs
        .readdirSync(home)
        .map((name) => name.match(/^console-(\d{4,5})\.txt$/)?.[1])
        .filter(Boolean)
    : [];
  const live = [];
  for (const port of ports) {
    const admin = 'http://127.0.0.1:' + port;
    try {
      const url = new URL(fs.readFileSync(path.join(home, `console-${port}.txt`), 'utf8'));
      if (url.origin !== admin || !url.hash) continue;
      const res = await fetch(admin + '/api/startup', {
        headers: { 'x-orbit-admin': url.hash.slice(1) },
        redirect: 'error',
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) live.push({ adminPort: Number(port), admin });
    } catch {
      /* Ignore stale or unreachable console link files. */
    }
  }
  ensure(live.length, 'No running Orbit console.');
  ensure(live.length === 1, 'Multiple console links. Specify a project directory or --config.');
  return live[0];
}
function reportConnection(connection, remote, endpoint, funnel) {
  if (endpoint && !(remote && funnel?.error))
    console.log('  ' + t(remote ? 'endpoint' : 'localEndpoint') + '    ' + endpoint);
  console.log(
    '  MCP    ' +
      t(connection.reconnect ? 'startup.remembered' : 'startup.temporary') +
      ' / ' +
      t.value('connection', connection.state),
  );
  if (!remote) console.log('  ' + t('startup.loopback'));
}
function reportLaunch({ consoleOpened, status, panel }) {
  if (consoleOpened === false) console.warn('  ' + t('cli.consoleFailed'));
  console.log('  ' + t.value('launch', status));
  if (!panel) return;
  if (panel === 'missing') {
    if (!['app', 'opened', 'reused', 'manual'].includes(status)) return;
    console.warn(t('cli.panelMissing'));
  } else console.log('  Orbit Workbench · ' + t('cli.panelReady'));
}
async function reuse(cfg, link, mode) {
  const running = await runningProfile(cfg, link);
  if (!running) return false;
  const { url, headers, state } = running;
  console.log(t('cli.reused'), state.root || cfg.root);
  console.log('  ' + t('console') + '    ' + url.href);
  if (state.funnel?.error) console.warn('Orbit:', t.message(state.funnel.error));
  reportConnection(state.connection, !!cfg.publicOrigin, state.endpoint, state.funnel);
  if (mode) {
    // Older services may launch an external browser or support only summaries.
    if (mode === 'antigravity' && state.panelConsole !== 2) {
      console.warn(t('cli.restartForPanel'));
      return true;
    }
    const opened = await fetch(cfg.admin + '/api/launch', {
      headers: { ...headers, 'content-type': 'application/json' },
      method: 'POST',
      body: JSON.stringify({ mode }),
      redirect: 'error',
      signal: AbortSignal.timeout(85000),
    });
    ensure(opened.ok, 'Cannot verify this workbench');
    reportLaunch(await opened.json());
  }
  return true;
}
async function main() {
  const {
    values,
    positionals: [command = 'help', target, ...extra],
  } = parseArgs({
    options: {
      config: { type: 'string' },
      headless: { type: 'boolean' },
      funnel: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const oneClick = ['browser', 'antigravity'].includes(command);
  const mode = oneClick && !values.headless ? command : null;
  if (
    values.help ||
    (!oneClick && !['hook', 'init', 'setup', 'stop', 'stdio', 'console', 'doctor'].includes(command))
  ) {
    console.log('npm run browser      [-- [project | --config <file>] [--headless] [--funnel]]');
    console.log('npm run antigravity  [-- [project | --config <file>] [--headless] [--funnel]]');
    console.log('npm run console      [-- [project | --config <file>]]');
    console.log('npm run stop         [-- [project | --config <file>]]');
    console.log('npm run doctor       [-- [project | --config <file>]]');
    console.log('npm run setup        [-- [project]]');
    console.log('node src/cli.mjs init <project> [--config <file>]');
    console.log('node src/cli.mjs stdio [--config <file>]');
    console.log('node src/cli.mjs hook <event> [--config <file>]');
    if (!values.help && command !== 'help') process.exitCode = 1;
    return;
  }
  let filename = values.config ? path.resolve(values.config) : defaultConfig;
  if (command === 'hook') return hookInput(getConfig(filename), target);
  if (command === 'setup') return setup(target);
  if (command === 'init') {
    ensure(target, 'Pass a project directory to init');
    console.log(t('cli.created'), init(path.resolve(target), filename));
    return;
  }
  const stdio = command === 'stdio';
  ensure(
    !extra.length && !(target && (values.config || stdio)),
    'Specify one project directory or --config, not both.',
  );
  let pinned, root;
  if (target) {
    root = fs.realpathSync.native(path.resolve(target));
    filename = oneClick ? await prepareProfile(root) : profile(root);
  } else if (!values.config && (oneClick || command === 'doctor')) {
    pinned = pinnedProfile(home);
    filename = pinned?.filename || (await prepareProfile());
  } else if (stdio && !values.config && !fs.existsSync(defaultConfig)) {
    filename = demoConfig;
  }
  let cfg =
    ['stop', 'console'].includes(command) && !target && !values.config
      ? await currentConsole()
      : getConfig(filename);
  if (pinned) ensure(cfg.projectId === pinned.projectId, 'Invalid launch profile');
  if (root) ensure(cfg.root === root, 'Profile directory mismatch');
  const link = path.join(home, `console-${cfg.adminPort}.txt`);
  if (command === 'console') {
    ensure(fs.existsSync(link), 'No running workbench. Start it first.');
    if (target || values.config) {
      const running = await runningProfile(cfg, link);
      ensure(running, 'No running workbench. Start it first.');
      ensure(
        running.state.startup
          ? running.state.startup.identity === profileId(cfg)
          : running.state.root === cfg.root,
        'Workspace mismatch',
      );
      console.log(running.url.href);
      return;
    }
    console.log(fs.readFileSync(link, 'utf8'));
    return;
  }
  if (command === 'doctor') {
    console.log(t.details(await diagnostics(cfg)));
    return;
  }
  if (command === 'stop') {
    ensure(fs.existsSync(link), 'No running console for this port');
    const url = new URL(fs.readFileSync(link, 'utf8'));
    ensure(url.origin === cfg.admin, 'Unexpected endpoint');
    const headers = { 'x-orbit-admin': url.hash.slice(1) };
    const state = await fetch(cfg.admin + '/api/state', {
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    ensure(state.ok, 'Cannot verify this workbench');
    const { root: project, startup } = await state.json();
    if (target || values.config)
      ensure(startup ? startup.identity === profileId(cfg) : project === cfg.root, 'Workspace mismatch');
    console.log(t('cli.stopping'), project);
    const res = await fetch(cfg.admin + '/api/stop', {
      headers,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    ensure(res.ok, 'Cannot stop service');
    console.log(t('cli.stopRequested'));
    return;
  }
  // Prepare even on warm starts, before Antigravity can load the plugin.
  if (command === 'antigravity') {
    try {
      const { dir, updated } = preparePanel(cfg.storage, t, { automatic: true });
      console.log(t('cli.plugin'), dir);
      if (updated) console.log(t('cli.pluginUpdated'));
    } catch (err) {
      console.warn('Orbit:', t('cli.pluginFailed'), errorText(err));
    }
  }
  if (oneClick && (await reuse(cfg, link, mode))) return;
  const publish = (profile) =>
    connectFunnel(profile, {
      requested: values.funnel,
      browser: mode ? openBrowser : undefined,
      notify: (key) => console.log('Orbit:', t(key)),
      warn: (message) => console.warn('Orbit:', t.message(message)),
    });
  const autoWorkspace =
    mode === 'antigravity' && !pinned?.workspace && !target && !values.config && filename === geminiConfig;
  const detectWorkspace = autoWorkspace ? detectAntigravityWorkspace(cfg.storage) : undefined;
  const w = new Workbench(cfg);
  let service;
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await service?.close();
  };
  const shutdown = () => {
    stop()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  try {
    service = await serve(w, stdio, shutdown, {
      oneClick,
      publish: oneClick ? publish : undefined,
      workspace: pinned?.workspace,
      detectWorkspace,
      initialFollow: autoWorkspace,
      launchApp: mode === 'antigravity',
    });
    cfg = w.cfg;
  } catch (error) {
    if (oneClick && error.code === 'ORBIT_WORKSPACE_BUSY') {
      await w.close();
      for (let i = 0; i < 12; i++) {
        await pause(150);
        if (await reuse(getConfig(filename), link, mode)) return;
      }
    }
    throw error;
  }
  const url = `${cfg.admin}/#${service.key}`;
  for (const signal of [
    'SIGINT',
    'SIGTERM',
    'SIGHUP',
    ...(process.platform === 'win32' ? ['SIGBREAK'] : []),
  ])
    process.once(signal, shutdown);
  if (stdio) {
    const api = buildMcp(w, 'stdio');
    api.server.onclose = shutdown;
    process.stdin.once('end', () => {
      void api.close();
    });
    await api.connect(new StdioServerTransport());
  } else {
    const active = service.auth.w.cfg;
    const playground = filename === geminiConfig && active.projectId === cfg.projectId;
    console.log(
      [
        '',
        '  ORBIT 2.1  /  ' + t(playground ? 'cli.playground' : 'workspace'),
        '  ' + t('field.project') + '    ' + active.root,
        '  ' +
          t('field.mode') +
          '    ' +
          [
            service.funnel
              ? t(service.funnel.error ? 'startup.funnelOffline' : 'startup.funnelOnline')
              : cfg.publicOrigin
                ? 'OAuth HTTPS'
                : t('loopback'),
            t.value('mode', w.permissions.resolve().mode),
          ].join(' · '),
        '  ' + t('field.config') + '    ' + cfg.filename,
        '  ' + t('console') + '    ' + url,
        '',
        '  ' + t('cli.private'),
        '',
      ].join('\n'),
    );
    reportConnection(service.auth.status(), !!cfg.publicOrigin, service.auth.resource.href, service.funnel);
    if (mode) {
      startTray(cfg);
      reportLaunch(await (service.appLaunch ?? service.startup.launch(mode)));
    }
  }
}
main().catch((err) => {
  console.error('Orbit:', t.message(errorText(err)));
  process.exitCode = 1;
});
