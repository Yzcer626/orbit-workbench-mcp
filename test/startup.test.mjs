import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fixture } from './fixture.mjs';
import { base } from '../src/config.mjs';
import { atomic, pause, save } from '../src/common.mjs';
import { serve } from '../src/http.mjs';
import { launch } from '../src/browser.mjs';
import { Startup } from '../src/startup.mjs';

async function mock(t) {
  const f = await fixture(t);
  f.cfg.filename = path.join(f.storage, 'test.json');
  save(f.cfg.filename, f.raw);
  let calls = 0;
  const urls = [];
  const service = await serve(f.w, false, undefined, {
    oneClick: true,
    openBrowser: (url) => urls.push(url),
    openApp: () => {
      calls++;
      return 'reused';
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

  await run('antigravity');
  assert.equal(calls(), 1);
  assert.equal(urls.length, 3);
  assert.equal(new URL(urls[2]).origin, cfg.admin);
  assert.notEqual(urls[2], urls[0]);
  const expired = new URL(urls[2]).hash.slice(6);
  startup.tickets.set(expired, Date.now() - 1);
  assert.equal((await redeem(expired)).status, 401);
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
  const { storage, cfg, raw } = await fixture(t, { readOnly: true });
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
    save(file, { ...raw, readOnly: false });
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
    const res = await fetch(cfg.issuer + '/mcp', {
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
    const reconnect = page.getByRole('checkbox', { name: 'MCP 自动重连' });
    assert.ok(await reconnect.isChecked());
    await reconnect.uncheck();
    await page.getByRole('button', { name: '保存启动设置' }).click();
    assert.equal(auth.reconnect, true);
    await page.locator('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await page.getByText('已保存本项目的启动设置。').waitFor();
    assert.equal(auth.reconnect, false);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator('#nav [data-tab=connect]').click();
    await page.getByText('仅本次进程有效', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#nav [data-tab=settings]').click();
    await page.getByRole('button', { name: '停止工作台' }).click();
    await page.locator('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await page.getByText('已请求停止。', { exact: false }).waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('orbit')), null);
    assert.deepEqual(issues, []);
  },
);
