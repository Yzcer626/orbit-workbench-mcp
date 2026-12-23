import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fixture } from './fixture.mjs';
import { base } from '../src/startup/config.mjs';
import { load, save, pause } from '../src/common.mjs';

const run = promisify(execFile);
test('setup, the two shortcuts and npm commands bootstrap the same installation, never the target project', async (t) => {
  const { root, folder } = await fixture(t);
  const repo = path.join(folder, 'Orbit checkout');
  const scripts = load(path.join(base, 'package.json')).scripts;
  assert.equal(scripts.setup, 'node scripts/bootstrap.mjs setup');
  const shortcuts = fs
    .readdirSync(base)
    .filter((name) => name.endsWith('.cmd'))
    .sort();
  assert.deepEqual(shortcuts, ['Orbit-Antigravity.cmd', 'Orbit-Browser.cmd']);
  for (const name of shortcuts) {
    const mode = name.slice(6, -4).toLowerCase();
    assert.ok(fs.readFileSync(path.join(base, name), 'utf8').includes(`bootstrap.mjs" ${mode} %*`));
    assert.equal(scripts[mode], `node scripts/bootstrap.mjs ${mode}`);
  }
  for (const dir of ['scripts', 'src']) fs.mkdirSync(path.join(repo, dir), { recursive: true });
  for (const file of ['scripts/bootstrap.mjs', 'src/common.mjs'])
    fs.copyFileSync(path.join(base, file), path.join(repo, file));
  fs.writeFileSync(path.join(repo, 'src/cli.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)))');
  save(path.join(repo, 'package-lock.json'), {
    packages: {
      '': {},
      'node_modules/example': { version: '1' },
      'node_modules/dev': { dev: true, version: '1' },
    },
  });
  // Stand in for npm without a registry, cached packages or lifecycle scripts.
  const npm = path.join(repo, 'npm-cli.js');
  fs.writeFileSync(
    npm,
    `
    const fs = require('node:fs');
    fs.appendFileSync('installs.txt', JSON.stringify(process.argv.slice(2)) + '\\n');
    fs.mkdirSync('node_modules/example', { recursive: true });
    fs.writeFileSync('node_modules/example/package.json', JSON.stringify({version:'1'}));
  `,
  );
  const start = (mode) =>
    run(process.execPath, [path.join(repo, 'scripts/bootstrap.mjs'), mode, root], {
      cwd: root,
      env: { ...process.env, npm_execpath: npm },
      windowsHide: true,
      timeout: 15000,
    });
  const modes = ['setup', 'browser', 'antigravity'];
  const results = await Promise.all(modes.map(start));
  for (const [i, mode] of modes.entries())
    assert.ok(results[i].stdout.trim().endsWith(JSON.stringify([mode, root])));
  await start('browser');
  const args = JSON.parse(fs.readFileSync(path.join(repo, 'installs.txt'), 'utf8'));
  assert.equal(args[0], 'ci');
  assert.ok(args.includes('--ignore-scripts'));
  assert.deepEqual(fs.readdirSync(root), []);
});

test('both launchers reuse one automatic public URL and stop their own proxy on exit', async (t) => {
  const { storage, folder } = await fixture(t);
  const root = path.join(folder, '项目 with spaces');
  fs.mkdirSync(root);
  const pkg = { scripts: { test: 'node --version', preview: 'node example.js' } };
  save(path.join(root, 'package.json'), pkg);
  const blocker = net.createServer();
  blocker.listen(4317, '127.0.0.1');
  try {
    await once(blocker, 'listening');
    t.after(() => blocker.close());
  } catch (err) {
    if (!['EADDRINUSE', 'EACCES'].includes(err.code)) throw err;
  }
  const options = {
    cwd: base,
    windowsHide: true,
    env: { ...process.env, ORBIT_HOME: storage },
    timeout: 30000,
  };
  const args = (mode) => [
    '--import',
    './test/fake-tailscale.mjs',
    'scripts/bootstrap.mjs',
    mode,
    '--headless',
    root,
  ];
  const find = () => fs.readdirSync(storage).find((name) => name.startsWith('console-'));
  const calls = () =>
    fs
      .readFileSync(path.join(storage, 'funnel.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  let child, exited;
  const start = async (mode) => {
    child = spawn(process.execPath, args(mode), { ...options, stdio: 'ignore' });
    exited = once(child, 'exit');
    for (let i = 0; i < 200 && !find() && child.exitCode === null; i++) await pause(50);
    assert.ok(find());
    const url = new URL(fs.readFileSync(path.join(storage, find()), 'utf8'));
    const state = await fetch(url.origin + '/api/state', {
      headers: { 'x-orbit-admin': url.hash.slice(1) },
    });
    return state.json();
  };
  try {
    const first = await start('antigravity');
    const plugin = path.join(storage, 'plugins', 'orbit-workbench');
    assert.equal(load(path.join(plugin, 'plugin.json')).name, 'orbit-workbench');
    assert.equal(load(path.join(plugin, 'mcp_config.json')).mcpServers.panel.env.ORBIT_HOME, storage);
    assert.ok(fs.existsSync(path.join(plugin, 'hook.mjs')));
    assert.ok(load(path.join(plugin, 'hooks.json'))['orbit-activity'].PreInvocation);
    assert.equal(first.panel, undefined);
    assert.equal(fs.existsSync(path.join(storage, 'panel.json')), false);
    const profiles = path.join(storage, 'profiles');
    const file = path.join(profiles, fs.readdirSync(profiles)[0]);
    const cfg = load(file);
    assert.equal(cfg.root, root);
    assert.equal(cfg.readOnly, undefined);
    assert.equal(cfg.commands, undefined);
    assert.equal(cfg.workflows, undefined);
    assert.equal(cfg.publicOrigin, 'https://orbit.test.ts.net');
    assert.equal(cfg.funnel, true);
    assert.match(first.endpoint, /^https:\/\/orbit\.test\.ts\.net\/[\w-]{32}\/mcp$/);
    assert.equal(first.oauthEnabled, false);
    assert.equal(first.funnel.active, true);
    assert.equal(cfg.allowPush, undefined);
    assert.notEqual(cfg.adminPort, 4317);
    assert.equal(find(), `console-${cfg.adminPort}.txt`);
    const second = await run(process.execPath, args('browser'), options);
    assert.match(second.stdout, /已复用运行中的 Orbit/);
    const pid = calls()[2][0];
    assert.deepEqual(calls(), [
      ['status', '--json', '--peers=false'],
      ['funnel', 'status', '--json'],
      [pid, 'funnel', '--https=443', `http://127.0.0.1:${cfg.mcpPort}`],
    ]);
    process.kill(pid, 0);
    assert.deepEqual(load(file), cfg);
    assert.deepEqual(fs.readdirSync(root), ['package.json']);
    assert.deepEqual(load(path.join(root, 'package.json')), pkg);
    await run(process.execPath, ['src/cli.mjs', 'stop', root], options);
    assert.equal((await exited)[0], 0);
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    const reopened = await start('browser');
    assert.equal(reopened.endpoint, first.endpoint);
    assert.equal(calls().length, 6);
    const newPid = calls()[5][0];
    process.kill(newPid, 0);
    child.kill('SIGKILL'); // No opportunity to run Orbit's exit handlers.
    await exited;
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(newPid, 0);
      } catch {
        break;
      }
      await pause(30);
    }
    assert.throws(() => process.kill(newPid, 0), { code: 'ESRCH' });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test('isolated Gemini demo uses global permissions, doctor and panel builder expose no credentials; stop targets the private service', async (t) => {
  const { storage, cfg } = await fixture(t);
  const options = {
    cwd: base,
    windowsHide: true,
    env: { ...process.env, ORBIT_HOME: storage },
    timeout: 30000,
  };
  const node = (...args) => run(process.execPath, args, options);
  const cli = (...args) => node('src/cli.mjs', ...args);
  await node('scripts/panel.mjs');
  const manifest = load(path.join(storage, 'plugins', 'orbit-workbench', 'mcp_config.json'));
  assert.equal(manifest.mcpServers.panel.command, process.execPath);
  // Use an isolated ORBIT_HOME. Prepare the offline demo without listening on default ports.
  const prepare = () =>
    node(
      '--input-type=module',
      '-e',
      "import {prepareProfile} from './src/startup/system.mjs'; await prepareProfile()",
    );
  await Promise.all([prepare(), prepare()]);
  assert.equal(fs.readdirSync(storage).filter((name) => name.startsWith('gemini-playground-')).length, 1);
  const file = path.join(storage, 'gemini-demo.json');
  const config = load(file);
  assert.equal(config.publicOrigin, '');
  assert.equal(config.readOnly, undefined);
  assert.equal(config.commands, undefined);
  assert.equal(config.workflows, undefined);
  assert.equal(config.allowPush, undefined);
  save(file, { ...config, adminPort: cfg.adminPort, mcpPort: cfg.mcpPort, funnel: false });
  const child = spawn(process.execPath, ['scripts/bootstrap.mjs', 'browser', '--headless'], {
    ...options,
    stdio: 'ignore',
  });
  const exited = once(child, 'exit');
  const link = path.join(storage, `console-${cfg.adminPort}.txt`);
  try {
    for (let i = 0; i < 200 && !fs.existsSync(link); i++) await pause(40);
    assert.ok(fs.existsSync(link));
    const secret = new URL(fs.readFileSync(link, 'utf8')).hash.slice(1);
    const again = await node('scripts/bootstrap.mjs', 'antigravity', '--headless');
    assert.match(again.stdout, /已复用运行中的 Orbit/);
    assert.equal((await cli('console')).stdout.trim(), fs.readFileSync(link, 'utf8'));
    const out = await cli('doctor', '--config', file);
    assert.equal(out.stdout.includes(secret), false);
    assert.match(out.stdout, /正常，仅核对本机元数据/);
    await assert.rejects(node('scripts/check-gemini.mjs', '--config', file), (error) => {
      assert.equal(error.code, 2);
      assert.ok(!(error.stdout + error.stderr).includes(secret));
      const report = JSON.parse(error.stdout);
      assert.equal(report.preflight, 'loopback-only');
      assert.deepEqual(report.checks, { health: true, resource: true, oauth: true, challenge: true });
      assert.deepEqual(report.evidence, []);
      assert.equal(report.authorized, 0);
      return true;
    });
    save(path.join(storage, 'preferences.json'), { locale: 'en' });
    const english = await cli('doctor', '--config', file);
    assert.match(english.stdout, /OK · local metadata only/);
    assert.doesNotMatch(english.stdout, /未检测到|仅核对|已停用/);
    const stop = await cli('stop', '--config', file);
    assert.ok(!stop.stdout.includes(secret));
    assert.equal((await exited)[0], 0);
    assert.equal(fs.existsSync(link), false);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
