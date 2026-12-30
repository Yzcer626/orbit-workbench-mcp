import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fixture } from './fixture.mjs';
import { base } from '../src/startup/config.mjs';
import { atomic, pause, save } from '../src/common.mjs';
import { serve } from '../src/transport/http.mjs';
import { launch } from '../src/execution/browser.mjs';
import { Startup, browserLaunchCommand, listChromeProfiles } from '../src/startup/startup.mjs';

async function mock(t) {
  const f = await fixture(t);
  f.cfg.filename = path.join(f.storage, 'test.json');
  save(f.cfg.filename, f.raw);
  let calls = 0;
  const urls = [];
  const service = await serve(f.w, false, undefined, {
    oneClick: true,
    openBrowser: (url) => urls.push(url),
    openApp: ({ orbitPanel }) => {
      calls++;
      return orbitPanel ? { status: 'reused', panel: 'opened' } : 'reused';
    },
  });
  t.after(() => service.close());
  return { ...f, ...service, calls: () => calls, urls };
}

test('either launcher can reuse a service; only the local browser gets a single-use console link', async (t) => {
  const { cfg, storage, calls, urls, key, startup } = await mock(t);
  atomic(path.join(storage, `console-${cfg.adminPort}.txt`), `${cfg.admin}/#${key}`);
  const run = (mode, ...args) =>
    promisify(execFile)(
      process.execPath,
      ['scripts/bootstrap.mjs', mode, '--config', cfg.filename, ...args],
      { cwd: base, env: { ...process.env, ORBIT_HOME: storage }, windowsHide: true, timeout: 15000 },
    );
  await run('browser', '--headless');
  await run('antigravity', '--headless');
  assert.deepEqual(urls, []);
  assert.equal(calls(), 0);

  await run('browser');
  assert.equal(calls(), 0);
  assert.equal(urls.length, 2);
  assert.equal(urls[1], 'https://gemini.google.com/app');
  assert.ok(!urls.some((url) => url.includes(key)));
  const local = new URL(urls[0]);
  assert.equal(local.origin, cfg.admin);
  assert.match(local.hash, /^#open=[\w-]{43}$/);
  const ticket = local.hash.slice(6);
  const redeem = (value, origin = cfg.admin, server = cfg.admin) =>
    fetch(server + '/console/session', {
      method: 'POST',
      headers: { origin, 'x-orbit-ticket': value },
    });
  assert.equal((await redeem(ticket, cfg.issuer, cfg.issuer)).status, 404);
  assert.equal((await redeem(ticket, 'https://example.org')).status, 403);
  assert.equal((await redeem('wrong')).status, 401);
  assert.equal((await (await redeem(ticket)).json()).key, key);
  assert.equal((await redeem(ticket)).status, 401);

  const app = await run('antigravity');
  assert.match(app.stdout, /Orbit Workbench/);
  assert.equal(calls(), 1);
  assert.equal(urls.length, 2);
  assert.equal(startup.tickets.size, 0);
  await run('browser');
  assert.equal(urls.length, 4);
  assert.equal(new URL(urls[2]).origin, cfg.admin);
  assert.notEqual(urls[2], urls[0]);
  const expired = new URL(urls[2]).hash.slice(6);
  startup.tickets.set(expired, Date.now() - 1);
  assert.equal((await redeem(expired)).status, 401);
});

test(
  'Windows launcher waits for a running App, not its workers',
  { skip: process.platform !== 'win32' },
  async () => {
    await promisify(execFile)(
      path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-File', 'test/antigravity-launch.ps1'],
      { cwd: base, windowsHide: true, timeout: 10000 },
    );
  },
);

test('App launch requests the Orbit tab even with Gemini off, without web tickets or browser fallback', async (t) => {
  const { cfg } = await fixture(t);
  const requests = [];
  const startup = new Startup(
    cfg,
    true,
    (options) => {
      requests.push(options);
      return options.openGemini
        ? { status: 'opened', panel: 'missing' }
        : { status: 'app', panel: 'reused' };
    },
    () => assert.fail('unexpected system browser'),
  );
  assert.deepEqual(await startup.launch('antigravity'), { status: 'opened', panel: 'missing' });
  startup.options.openGemini = false;
  assert.deepEqual(await startup.launch('antigravity'), { status: 'app', panel: 'reused' });
  assert.deepEqual(
    requests.map((r) => [r.orbitPanel, r.openGemini]),
    [
      [true, true],
      [true, false],
    ],
  );
  assert.equal(startup.tickets.size, 0);
});

test('cold App startup overlaps network setup without launching a browser or a second helper', async (t) => {
  const { w } = await fixture(t);
  let launches = 0;
  const urls = [];
  const service = await serve(w, false, undefined, {
    oneClick: true,
    launchApp: true,
    openApp: ({ orbitPanel, openGemini }) => {
      launches++;
      assert.equal(orbitPanel, true);
      assert.equal(openGemini, true);
      return { status: 'opened', panel: 'opened' };
    },
    openBrowser: (url) => urls.push(url),
    publish: async (cfg) => {
      await Promise.resolve();
      assert.equal(launches, 1);
      return { profile: { ...cfg, funnel: true } };
    },
  });
  t.after(() => service.close());
  assert.deepEqual(await service.appLaunch, { status: 'opened', panel: 'opened' });
  assert.equal(service.startup.cfg, w.cfg);
  assert.deepEqual(urls, []);
  assert.equal(launches, 1);
  assert.equal(service.startup.tickets.size, 0);
});

test('read-only App consent is local, opt-in, revocable and never persists a live key', async (t) => {
  const { cfg, key, close } = await mock(t);
  const request = async (url, token, body) =>
    fetch(cfg.admin + '/api/' + url, {
      method: 'POST',
      headers: { 'x-orbit-admin': token, 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify(body),
    });
  const panel = async (token, body) => (await request('panel', token, body)).json();
  const file = path.join(cfg.state, 'panel.json');
  assert.equal((await request('panel', '', { activate: true })).status, 401);
  assert.deepEqual(await panel(key, { activate: true }), { enabled: false });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await panel(key, { session: 'console', remember: true }), { enabled: true });
  const original = JSON.parse(fs.readFileSync(file, 'utf8')).key;
  assert.notEqual(original, key);
  await close();
  assert.equal(fs.existsSync(file), false);
  const { Workbench } = await import('../src/workbench.mjs');
  const service = await serve(new Workbench(cfg));
  t.after(() => service.close());
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(await panel(service.key, { activate: true }), { enabled: true });
  assert.notEqual(JSON.parse(fs.readFileSync(file, 'utf8')).key, original);
  await panel(service.key, { session: null });
  assert.deepEqual(await panel(service.key, { activate: true }), { enabled: false });
  assert.equal(fs.existsSync(file), false);
});

test('Antigravity launch repairs its own plugin on reuse without granting access or resetting custom hooks', async (t) => {
  const { cfg, storage, key } = await mock(t);
  atomic(path.join(storage, `console-${cfg.adminPort}.txt`), `${cfg.admin}/#${key}`);
  const run = (mode) =>
    promisify(execFile)(
      process.execPath,
      ['scripts/bootstrap.mjs', mode, '--headless', '--config', cfg.filename],
      { cwd: base, env: { ...process.env, ORBIT_HOME: storage }, windowsHide: true, timeout: 15000 },
    );
  const dir = path.join(storage, 'plugins', 'orbit-workbench');
  const hooks = path.join(dir, 'hooks.json');
  const wrapper = path.join(dir, 'hook.mjs');
  await run('browser');
  assert.ok(!fs.existsSync(dir));
  const first = await run('antigravity');
  assert.ok(first.stdout.includes(dir));
  const { logo } = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
  assert.match(logo, /^orbit-[a-f0-9]{12}\.svg$/);
  assert.equal(
    fs.readFileSync(path.join(dir, logo), 'utf8'),
    fs.readFileSync(path.join(base, 'ui', 'assets', 'orbit.svg'), 'utf8'),
  );
  assert.match(first.stdout, /插件已更新/);
  assert.equal(fs.existsSync(path.join(cfg.state, 'conversations.json')), false);
  assert.equal(fs.existsSync(path.join(cfg.state, 'panel.json')), false);
  const original = fs.readFileSync(wrapper, 'utf8');
  assert.ok(!original.includes(key));
  fs.utimesSync(hooks, 10000, 10000);
  const time = fs.statSync(hooks).mtimeMs;
  fs.writeFileSync(wrapper, 'old');
  await run('antigravity');
  assert.equal(fs.readFileSync(wrapper, 'utf8'), original);
  assert.equal(fs.statSync(hooks).mtimeMs, time);
  const unchanged = await run('antigravity');
  assert.doesNotMatch(unchanged.stdout, /插件已更新/);
  const disabled = { 'orbit-activity': { enabled: false } };
  save(hooks, disabled);
  const next = await run('antigravity');
  assert.match(next.stderr, /Custom hooks.json/);
  assert.match(next.stdout, /已复用运行中的 Orbit/);
  assert.deepEqual(JSON.parse(fs.readFileSync(hooks, 'utf8')), disabled);
});

test('saved preferences survive the two-launcher upgrade; browser failures keep the console available manually', async (t) => {
  const { cfg } = await fixture(t);
  const saved = {
    autoOpen: true,
    openGemini: false,
    projectName: 'Demo',
    reuseTab: true,
    reconnect: false,
  };
  save(path.join(cfg.state, 'startup.json'), saved);
  const urls = [];
  const startup = new Startup(
    cfg,
    true,
    () => assert.fail('unexpected App launch'),
    (url) => urls.push(url),
  );
  assert.equal(startup.options.reconnect, false);
  assert.equal(startup.options.projectName, 'Demo');
  assert.equal((await startup.launch('browser')).status, 'consoleOnly');
  assert.equal(urls.length, 1);
  assert.equal(new URL(urls[0]).origin, cfg.admin);
  startup.options.openGemini = true;
  startup.browser = () => {
    throw new Error('No display');
  };
  assert.deepEqual(await startup.launch('browser'), { consoleOpened: false, status: 'browserFailed' });
});

test('Chrome profile discovery, launch command resolution and profile persistence work safely', async (t) => {
  const { cfg, storage } = await fixture(t);
  const localState = path.join(storage, 'Local State');
  save(localState, {
    profile: {
      info_cache: {
        'Profile 10': { name: 'Work', gaia_name: 'Work Account' },
        'Profile 2': { name: 'Mary', gaia_name: '' },
        Default: { name: 'Dreith', gaia_name: 'Dreith Palka' },
        'Profile 1': { name: 'Loreen', user_name: 'loreen@example.com' },
        '../escape': { name: 'Bad' },
        '-flag': { name: 'BadFlag' },
      },
    },
  });
  assert.deepEqual(listChromeProfiles(localState), [
    { id: 'Default', name: 'Dreith', account: 'Dreith Palka', label: 'Dreith (Dreith Palka)' },
    {
      id: 'Profile 1',
      name: 'Loreen',
      account: 'loreen@example.com',
      label: 'Loreen (loreen@example.com)',
    },
    { id: 'Profile 2', name: 'Mary', account: '', label: 'Mary' },
    { id: 'Profile 10', name: 'Work', account: 'Work Account', label: 'Work (Work Account)' },
  ]);
  assert.deepEqual(listChromeProfiles(path.join(storage, 'missing')), []);
  fs.writeFileSync(path.join(storage, 'corrupt'), '{bad json');
  assert.deepEqual(listChromeProfiles(path.join(storage, 'corrupt')), []);

  assert.deepEqual(
    browserLaunchCommand('https://gemini.google.com/app', {
      profile: 'Profile 1',
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      chrome: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    }),
    {
      executable: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      args: ['--profile-directory=Profile 1', 'https://gemini.google.com/app'],
      detached: true,
    },
  );
  assert.deepEqual(
    browserLaunchCommand('https://gemini.google.com/app', {
      profile: '',
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      chrome: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    }),
    {
      executable: path.join('C:\\Windows', 'System32', 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', 'https://gemini.google.com/app'],
      detached: false,
    },
  );
  assert.deepEqual(
    browserLaunchCommand('https://gemini.google.com/app', {
      profile: 'Profile 1',
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      chrome: null,
    }),
    {
      executable: path.join('C:\\Windows', 'System32', 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', 'https://gemini.google.com/app'],
      detached: false,
    },
  );
  assert.deepEqual(
    browserLaunchCommand('https://gemini.google.com/app', {
      profile: '--evil',
      platform: 'darwin',
      env: {},
      chrome: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    }),
    {
      executable: '/usr/bin/open',
      args: ['https://gemini.google.com/app'],
      detached: false,
    },
  );

  const calls = [];
  const startup = new Startup(
    cfg,
    true,
    () => assert.fail('unexpected App launch'),
    (url, opts) => calls.push({ url, opts }),
    () => listChromeProfiles(localState),
  );
  assert.equal(startup.state().browserProfiles.length, 4);
  assert.equal(startup.options.browserProfile, '');
  await startup.launch('browser');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts, undefined);
  assert.equal(calls[1].opts, undefined);

  const authStub = { reconnect: true, reset() {} };
  startup.update({ browserProfile: 'Profile 1' }, authStub);
  assert.equal(new Startup(cfg).options.browserProfile, 'Profile 1');
  startup.update({ reuseTab: false }, authStub);
  assert.equal(new Startup(cfg).options.browserProfile, 'Profile 1');
  for (const invalid of ['../bad', '-flag', 'Profile/1', 'Profile\\1', 123]) {
    assert.throws(() => startup.update({ browserProfile: invalid }, authStub), /Invalid startup settings/);
  }
  await startup.launch('browser');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls[2].opts, { profile: 'Profile 1' });
  assert.deepEqual(calls[3].opts, { profile: 'Profile 1' });
});

test('desktop controls are local only, accept no URLs or executable paths and coalesce launches', async (t) => {
  const { cfg, key, startup, calls, storage, root } = await mock(t);
  const post = (url, data, admin = key, origin = cfg.admin) =>
    fetch(origin + '/api/' + url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-orbit-admin': admin },
      body: JSON.stringify(data),
    });
  for (const action of ['launch', 'startup', 'startup/default']) {
    assert.equal((await post(action, {}, '')).status, 401);
    assert.equal((await post(action, {}, key, cfg.issuer)).status, 404);
  }
  assert.equal((await post('launch', { url: 'https://example.org' })).status, 400);
  assert.equal((await post('launch', { mode: 'file:///test' })).status, 400);
  assert.equal((await post('launch', { mode: 'browser', url: 'https://example.org' })).status, 400);
  for (const bad of [
    { path: 'C:/test.exe' },
    { projectName: '-AppOnly' },
    { openGemini: 'true' },
    { url: 'https://example.org' },
  ]) {
    assert.equal((await post('startup', { ...startup.options, ...bad })).status, 400);
  }
  assert.equal(calls(), 0);
  const settings = { ...startup.options, projectName: 'My demo', reuseTab: false };
  assert.ok((await post('startup', settings)).ok);
  assert.deepEqual(new Startup(cfg).options, settings);
  for (const invalid of [{}, { reconnect: null }, { reuseTab: 1 }, { openGemini: true, extra: 1 }]) {
    assert.equal((await post('startup', invalid)).status, 400);
  }
  assert.ok((await post('startup', { reuseTab: true })).ok);
  assert.deepEqual(new Startup(cfg).options, { ...settings, reuseTab: true });
  assert.equal(fs.existsSync(path.join(root, 'startup.json')), false);
  assert.equal(fs.existsSync(path.join(storage, 'preferences.json')), false);
  assert.equal((await (await post('launch', {})).json()).status, 'reused');
  assert.equal(calls(), 1);
  await Promise.all([startup.open(), startup.open(), startup.open()]);
  assert.equal(calls(), 2);
  const failing = new Startup(cfg, false, () => {
    throw new Error('private data');
  });
  assert.deepEqual(await failing.open(), { status: 'unsupported' });
});

test('one-click CLI pins the right profile, reuses a running service, restores in a fresh Node process and refuses changed settings', async (t) => {
  const { storage, cfg, raw } = await fixture(t, { readOnly: true, funnel: false });
  const options = {
    cwd: base,
    windowsHide: true,
    env: { ...process.env, ORBIT_HOME: storage },
    timeout: 40000,
  };
  const file = path.join(storage, 'one-click.json');
  const link = path.join(storage, `console-${cfg.adminPort}.txt`);
  save(file, raw);
  const node = (...args) => promisify(execFile)(process.execPath, ['src/cli.mjs', ...args], options);
  let child, exited;
  async function start(mode, ...args) {
    child = spawn(process.execPath, ['scripts/bootstrap.mjs', mode, '--headless', ...args], {
      ...options,
      stdio: 'ignore',
    });
    exited = once(child, 'exit');
    for (let i = 0; i < 200 && !fs.existsSync(link) && child.exitCode === null; i++) await pause(50);
    assert.ok(fs.existsSync(link));
    return new URL(fs.readFileSync(link, 'utf8')).hash.slice(1);
  }
  const stop = async () => {
    await node('stop', '--config', file);
    assert.equal((await exited)[0], 0);
    assert.equal(fs.existsSync(link), false);
  };
  const api = (key, route, data) =>
    fetch(cfg.admin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: { 'x-orbit-admin': key, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  try {
    const key = await start('browser', '--config', file);
    const pinned = await api(key, 'startup/default', { enabled: true });
    assert.equal((await pinned.json()).pinned, true);
    const grant = await (await api(key, 'auth/local', {})).json();
    const again = await node('antigravity', '--headless');
    assert.match(again.stdout, /已复用运行中的 Orbit/);
    assert.ok(!again.stdout.includes(grant.value));
    assert.equal((await api(key, 'state')).status, 200);
    save(file, { ...raw, publicOrigin: 'https://different.example.org' });
    await assert.rejects(
      node('browser', '--headless'),
      (e) => e.code === 1 && e.stderr.includes('正在运行的项目或配置不同'),
    );
    save(file, raw);
    await stop();
    const next = await start('antigravity');
    assert.notEqual(key, next);
    assert.equal((await api(key, 'state')).status, 401);
    assert.equal((await (await api(next, 'state')).json()).connection.state, 'restored');
    const { endpoint } = await (await api(next, 'state')).json();
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer ${grant.value}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });
    assert.ok(res.ok);
    assert.ok((await res.json()).result.tools.length);
    assert.equal((await (await api(next, 'state')).json()).connection.state, 'received');
    await stop();
  } finally {
    if (child?.exitCode === null) child.kill();
  }
});

test(
  'console makes launches observable and explicitly confirms changing the grant policy',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { cfg, key, calls, auth, startup, urls } = await mock(t);
    const browser = await launch('auto');
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
    page.setDefaultTimeout(5000);
    const issues = [];
    page.on('pageerror', (e) => issues.push(e.message));
    await startup.launch('browser');
    await page.goto(urls[0]);
    await page.getByRole('button', { name: '在浏览器打开', exact: true }).waitFor();
    assert.equal(page.url(), cfg.admin + '/');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('orbit')), key);
    await page.getByRole('button', { name: '在 Antigravity 打开', exact: true }).click();
    await page.getByText('已复用 Gemini 标签页', { exact: true }).first().waitFor();
    assert.equal(calls(), 1);
    await page.locator('#nav [data-tab=settings]').click();
    const launchSettings = page.getByRole('region', { name: '一键启动与重连' });
    const reconnect = launchSettings.getByRole('checkbox', { name: 'MCP 自动重连' });
    assert.equal(await launchSettings.getByRole('button', { name: '保存启动设置' }).count(), 0);
    auth.localToken();
    const saved = () => page.waitForResponse((r) => r.url() === cfg.admin + '/api/startup');
    const open = launchSettings.getByRole('checkbox', { name: '启动时自动打开 Gemini' });
    await Promise.all([saved(), open.uncheck()]);
    await launchSettings.locator('summary').click();
    const reuse = launchSettings.getByRole('checkbox', { name: '优先复用 Gemini 标签页' });
    await Promise.all([saved(), reuse.uncheck()]);
    const project = launchSettings.getByRole('textbox');
    await project.fill('  My demo  ');
    await Promise.all([saved(), project.press('Enter')]);
    assert.deepEqual(new Startup(cfg).options, {
      reconnect: true,
      openGemini: false,
      reuseTab: false,
      projectName: 'My demo',
      browserProfile: '',
    });
    await project.fill('-invalid');
    const [rejected] = await Promise.all([saved(), project.blur()]);
    assert.equal(rejected.status(), 400);
    await page.waitForFunction((input) => input.value === 'My demo', await project.elementHandle());
    assert.ok(await reconnect.isChecked());
    await reconnect.click();
    assert.equal(auth.reconnect, true);
    await page.locator('dialog small').filter({ hasText: '重新配对' }).waitFor();
    await page.locator('dialog').getByRole('button', { name: '取消', exact: true }).click();
    assert.ok(await reconnect.isChecked());
    assert.equal(auth.reconnect, true);
    assert.equal(auth.status().authorized, 1);
    await reconnect.click();
    await page.locator('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await page.getByText('已保存本项目的启动设置。').waitFor();
    assert.equal(await reconnect.isChecked(), false);
    assert.equal(auth.reconnect, false);
    assert.equal(auth.status().authorized, 0);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator('[data-tab=home]').click();
    await page.getByRole('button', { name: '连接客户端', exact: true }).click();
    await page.getByText('仅本次进程有效', { exact: true }).waitFor();
    assert.equal(await page.locator('#toast').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#nav [data-tab=settings]').click();
    await page
      .getByRole('region', { name: '工作台维护' })
      .getByRole('button', { name: '停止工作台' })
      .click();
    await page
      .getByRole('dialog')
      .getByText(/不会撤销已保存的授权/)
      .waitFor();
    await page.locator('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await page.getByText('已请求停止。', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('orbit')), null);
    assert.deepEqual(issues, []);
  },
);

test(
  'console: optional explanations, accessible details and inline confirmation consequences',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { cfg, key, auth } = await mock(t);
    auth.localToken();
    const browser = await launch('auto');
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 740 }, hasTouch: true });
    page.setDefaultTimeout(5000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const region = (name) => page.getByRole('region', { name, exact: true });
    const tip = page.getByRole('tooltip');
    await page.goto(cfg.admin + '/#' + key);
    await button('在浏览器打开').waitFor();
    assert.ok(!(await page.locator('#content').innerText()).includes(cfg.filename));
    await page.locator('[data-tab=settings]').click();
    const info = button('说明：MCP 自动重连');
    await info.waitFor();
    assert.equal(await tip.count(), 0);
    await info.hover();
    assert.match(await tip.innerText(), /重启后/);
    assert.equal(await info.getAttribute('aria-describedby'), await tip.getAttribute('id'));
    await page.mouse.move(0, 0);
    await tip.waitFor({ state: 'hidden' });
    await button('设为默认项目').focus();
    await page.keyboard.press('Tab');
    assert.match(await tip.innerText(), /重启后/);
    await page.keyboard.press('Escape');
    await tip.waitFor({ state: 'hidden' });
    const preset = region('操作权限').getByLabel('全局权限预设', { exact: true });
    await preset.waitFor();
    const previous = await preset.elementHandle();
    await button('刷新').click();
    await previous.waitForElementState('hidden');
    await preset.waitFor();
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('#app-settings summary').click();
    await button('说明：权限').hover();
    assert.match(await tip.innerText(), /审批模式.*极速模式/);
    await page.mouse.move(0, 0);
    await page.locator('#target .help').tap();
    const box = await tip.boundingBox();
    assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 360 && box.y + box.height <= 640);
    await page.locator('#target .help').tap();
    await tip.waitFor({ state: 'hidden' });
    await page.locator('[data-tab=home]').click();
    await button('连接客户端').click();
    const mcp = region('Orbit MCP');
    await mcp.getByText(auth.resource.href, { exact: true }).waitFor();
    assert.equal(await page.getByText(auth.resource.href, { exact: true }).count(), 1);
    assert.ok(await mcp.getByText('最早到期时间').isVisible());
    assert.ok(await mcp.getByText('暂无请求').isVisible());
    const methods = region('接入方式');
    const toggle = methods.getByRole('switch', { name: 'OAuth 登录授权' });
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    await toggle.click();
    await methods.getByRole('switch', { checked: true }).waitFor();
    assert.equal((await fetch(cfg.issuer + '/authorize')).status, 400);
    await toggle.click();
    await methods.getByRole('switch', { checked: false }).waitFor();
    assert.equal((await fetch(cfg.issuer + '/authorize')).status, 404);
    assert.ok(await methods.getByRole('button', { name: '生成临时令牌' }).isVisible());
    assert.ok(await methods.getByText('需要 HTTPS').isVisible());
    const management = region('连接管理');
    const config = management.getByText(cfg.filename, { exact: true });
    assert.equal(await config.isVisible(), false);
    await page.locator('#connection-details summary').click();
    await config.waitFor();
    const revoke = management.getByRole('button', { name: '撤销全部授权' });
    await revoke.click();
    await page.locator('dialog small').filter({ hasText: '不会停止' }).waitFor();
    assert.equal(await page.locator('dialog .help').count(), 0);
    await button('取消').click();
    assert.equal(auth.status().authorized, 1);
    await revoke.click();
    await button('确认').click();
    await mcp.getByText('授权已撤销', { exact: true }).waitFor();
    assert.equal(await mcp.getByText('最早到期时间').count(), 0);
    assert.equal(await mcp.getByText('上次 MCP 请求').count(), 0);
    assert.equal(auth.status().authorized, 0);
    assert.ok(await config.isVisible());
  },
);
