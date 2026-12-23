#!/usr/bin/env node
import { hookInput } from './hooks.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultConfig, demoConfig, getConfig, home, init } from './config.mjs';
import { Workbench } from './workbench.mjs';
import { serve } from './http.mjs';
import { buildMcp } from './mcp.mjs';
import { profile, setup, prepareProfile, geminiConfig, diagnostics } from './system.mjs';
import { openBrowser, pinnedProfile, runningProfile } from './startup.mjs';
import { startTray } from './tray.mjs';
import { connectFunnel } from './funnel.mjs';
import { atomic, ensure, errorText, pause } from './common.mjs';
import { preferredLocale } from './preferences.mjs';
import { translator } from '../ui/i18n.js';

const t = translator(preferredLocale(home));

function currentConsole() {
  const ports = fs.existsSync(home)
    ? fs
        .readdirSync(home)
        .map((name) => name.match(/^console-(\d{4,5})\.txt$/)?.[1])
        .filter(Boolean)
    : [];
  ensure(ports.length, 'No running Orbit console.');
  ensure(ports.length === 1, 'Multiple console links. Specify a project directory or --config.');
  return { adminPort: Number(ports[0]), admin: 'http://127.0.0.1:' + ports[0] };
}
function reportConnection(connection, remote) {
  console.log(
    '  MCP    ' +
      t(connection.reconnect ? 'startup.remembered' : 'startup.temporary') +
      ' / ' +
      t.value('connection', connection.state),
  );
  if (!remote) console.log('  ' + t('startup.loopback'));
}
function reportLaunch({ consoleOpened, status }) {
  if (!consoleOpened) console.warn('  ' + t('cli.consoleFailed'));
  console.log('  ' + t.value('launch', status));
}
async function reuse(cfg, link, mode) {
  const running = await runningProfile(cfg, link);
  if (!running) return false;
  const { url, headers, state } = running;
  console.log(t('cli.reused'), cfg.root);
  console.log('  ' + t('console') + '    ' + url.href);
  reportConnection(state.connection, !!cfg.publicOrigin);
  if (mode) {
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
      ? currentConsole()
      : getConfig(filename);
  if (pinned) ensure(cfg.projectId === pinned.projectId, 'Invalid launch profile');
  if (root) ensure(cfg.root === root, 'Profile directory mismatch');
  const link = path.join(home, `console-${cfg.adminPort}.txt`);
  if (command === 'console') {
    ensure(fs.existsSync(link), 'No running workbench. Start it first.');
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
    const state = await fetch(cfg.admin + '/api/state', { headers, redirect: 'error' });
    ensure(state.ok, 'Cannot verify this workbench');
    const project = (await state.json()).root;
    if (target || values.config) ensure(project === cfg.root, 'Workspace mismatch');
    console.log(t('cli.stopping'), project);
    const res = await fetch(cfg.admin + '/api/stop', { headers, method: 'POST', redirect: 'error' });
    ensure(res.ok, 'Cannot stop service');
    console.log(t('cli.stopRequested'));
    return;
  }
  if (oneClick && (await reuse(cfg, link, mode))) return;
  const publish = (profile) =>
    connectFunnel(profile, {
      requested: values.funnel,
      browser: mode ? openBrowser : undefined,
      notify: (key) => console.log('Orbit:', t(key)),
      warn: (message) => console.warn('Orbit:', t.message(message)),
    });
  const w = new Workbench(cfg);
  let service;
  try {
    service = await serve(w, stdio, () => stop().finally(() => process.exit(0)), {
      oneClick,
      publish: oneClick ? publish : undefined,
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
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    if (fs.existsSync(link) && fs.readFileSync(link, 'utf8') === url) fs.unlinkSync(link);
    await service.close();
  };
  for (const signal of [
    'SIGINT',
    'SIGTERM',
    'SIGHUP',
    ...(process.platform === 'win32' ? ['SIGBREAK'] : []),
  ])
    process.once(signal, () => {
      stop().finally(() => process.exit(0));
    });
  try {
    atomic(link, url);
  } catch (e) {
    await service.close();
    throw e;
  }
  if (stdio) {
    const api = buildMcp(w, 'stdio');
    api.server.onclose = () => {
      stop().finally(() => process.exit(0));
    };
    process.stdin.once('end', () => {
      void api.close();
    });
    await api.connect(new StdioServerTransport());
  } else {
    console.log(
      [
        '',
        '  ORBIT 2.1  /  ' + t(filename === geminiConfig ? 'cli.playground' : 'workspace'),
        '  ' + t('field.project') + '    ' + cfg.root,
        '  ' +
          t('field.mode') +
          '    ' +
          [
            service.funnel
              ? t(service.funnel.error ? 'startup.funnelOffline' : 'startup.funnelOnline')
              : cfg.publicOrigin
                ? 'OAuth HTTPS'
                : t('loopback'),
            cfg.readOnly ? t('readOnly') : t.value('mode', w.permissions.resolve('console').mode),
            t('sandbox') + ': ' + t(w.permissions.available ? 'verified' : 'unavailable'),
          ].join(' · '),
        '  ' + t('field.config') + '    ' + cfg.filename,
        '  MCP    ' + service.auth.resource.href,
        '  ' + t('console') + '    ' + url,
        '',
        '  ' + t('cli.private'),
        '',
      ].join('\n'),
    );
    reportConnection(service.auth.status(), !!cfg.publicOrigin);
    if (mode) {
      startTray(cfg);
      reportLaunch(await service.startup.launch(mode));
    }
  }
}
main().catch((err) => {
  console.error('Orbit:', t.message(errorText(err)));
  process.exitCode = 1;
});
