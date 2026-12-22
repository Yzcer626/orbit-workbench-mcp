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
import { profile, setup, geminiDemo, diagnostics } from './system.mjs';
import { pinnedProfile, runningProfile } from './startup.mjs';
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
  ensure(
    ports.length === 1,
    'Multiple console links. Specify the project directory or --config to stop only that instance.',
  );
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
async function reuse(cfg, link, headless) {
  const running = await runningProfile(cfg, link);
  if (!running) return false;
  const { url, headers, state } = running;
  console.log(t('cli.reused'), cfg.root);
  console.log('  ' + t('console') + '    ' + url.href);
  reportConnection(state.connection, !!cfg.publicOrigin);
  if (!headless) {
    const opened = await fetch(cfg.admin + '/api/launch', {
      headers,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(75000),
    });
    ensure(opened.ok, 'Cannot verify this workbench');
    console.log('  Antigravity · ' + t.value('launch', (await opened.json()).status));
  }
  return true;
}
async function main() {
  const {
    values,
    positionals: [command = 'help', target],
  } = parseArgs({
    options: { config: { type: 'string' }, headless: { type: 'boolean' } },
    allowPositionals: true,
  });
  let filename = values.config ? path.resolve(values.config) : defaultConfig;
  if (command === 'hook') return hookInput(getConfig(filename), target);
  if (command === 'setup') return setup(target);
  if (command === 'gemini') filename = geminiDemo();
  const oneClick = command === 'launch';
  let pinned;
  if (oneClick && !values.config && !target) {
    pinned = pinnedProfile(home);
    filename = pinned?.filename || geminiDemo();
  }
  if (command === 'work' || (target && ['doctor', 'stop', 'console', 'launch'].includes(command))) {
    ensure(target && !values.config, 'Pass a project directory to work (without --config)');
    const root = fs.realpathSync.native(path.resolve(target));
    filename = profile(root);
    if ((command === 'work' || oneClick) && !fs.existsSync(filename)) init(root, filename, false, oneClick);
  }
  if (command === 'init') {
    ensure(target, 'Pass a project directory to init');
    console.log(t('cli.created'), init(path.resolve(target), filename));
    return;
  }
  if (
    !['work', 'launch', 'gemini', 'stop', 'demo', 'serve', 'stdio', 'console', 'doctor'].includes(command)
  ) {
    console.log(
      'node src/cli.mjs init <project> | work <project> | launch [project] [--headless] | demo | gemini | setup | serve | stdio | stop | doctor | console [--config <file>]',
    );
    return;
  }
  const isDemo =
    command === 'demo' || (filename === defaultConfig && !values.config && !fs.existsSync(defaultConfig));
  const cfg =
    command === 'stop' && !target && !values.config
      ? currentConsole()
      : getConfig(isDemo ? demoConfig : filename);
  if (pinned) ensure(cfg.projectId === pinned.projectId, 'Invalid launch profile');
  if (command === 'work' || (oneClick && target))
    ensure(cfg.root === fs.realpathSync.native(path.resolve(target)), 'Profile directory mismatch');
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
  const stdio = command === 'stdio';
  if (oneClick && (await reuse(cfg, link, values.headless))) return;
  const w = new Workbench(cfg);
  let service;
  try {
    service = await serve(w, stdio, () => stop().finally(() => process.exit(0)), { oneClick });
  } catch (error) {
    if (oneClick && error.code === 'ORBIT_WORKSPACE_BUSY') {
      await w.close();
      for (let i = 0; i < 12; i++) {
        await pause(150);
        if (await reuse(cfg, link, values.headless)) return;
      }
    }
    throw error;
  }
  const url = `${cfg.admin}/#${service.key}`;
  try {
    atomic(link, url);
  } catch (e) {
    await service.close();
    throw e;
  }
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    if (fs.existsSync(link) && fs.readFileSync(link, 'utf8') === url) fs.unlinkSync(link);
    await service.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      stop().finally(() => process.exit(0));
    });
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
        '  ORBIT 2.1  /  ' + t(isDemo ? 'cli.playground' : 'workspace'),
        '  ' + t('field.project') + '    ' + cfg.root,
        '  ' +
          t('field.mode') +
          '    ' +
          [
            cfg.publicOrigin ? 'OAuth HTTPS' : t('loopback'),
            cfg.readOnly ? t('readOnly') : t.value('mode', w.permissions.resolve('console').mode),
            t('sandbox') + ': ' + t(w.permissions.available ? 'verified' : 'unavailable'),
          ].join(' · '),
        '  ' + t('field.config') + '    ' + cfg.filename,
        '  MCP    ' + cfg.issuer + '/mcp',
        '  ' + t('console') + '    ' + url,
        '',
        '  ' + t('cli.private'),
        '',
      ].join('\n'),
    );
    reportConnection(service.auth.status(), !!cfg.publicOrigin);
    if (!values.headless && (oneClick || service.startup.options.autoOpen)) {
      const { status } = await service.startup.open();
      console.log('  Antigravity · ' + t.value('launch', status));
    }
  }
}
main().catch((err) => {
  console.error('Orbit:', t.message(errorText(err)));
  process.exitCode = 1;
});
