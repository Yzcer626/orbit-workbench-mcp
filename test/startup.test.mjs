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
    assert.ok(await reconnect.isChecked());
    await reconnect.uncheck();
    await launchSettings.getByRole('button', { name: '保存启动设置' }).click();
    assert.equal(auth.reconnect, true);
    await page.locator('dialog small').filter({ hasText: '重新配对' }).waitFor();
    await page.locator('dialog').getByRole('button', { name: '确认', exact: true }).click();
    await page.getByText('已保存本项目的启动设置。').waitFor();
    assert.equal(auth.reconnect, false);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.locator('#nav [data-tab=connect]').click();
    await page.getByText('仅本次进程有效', { exact: true }).waitFor();
    assert.equal(await page.locator('#toast').isVisible(), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.locator('#nav [data-tab=settings]').click();
    await page
      .getByRole('region', { name: '工作台维护' })
      .getByRole('button', { name: '停止工作台' })
      .click();
    await page.locator('dialog small').filter({ hasText: '不会撤销' }).waitFor();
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
    const preset = region('命令执行').getByLabel('全局权限预设', { exact: true });
    assert.equal(await preset.isVisible(), false);
    await page.locator('#permission-settings summary').click();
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
    await page.locator('[data-tab=connect]').click();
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
