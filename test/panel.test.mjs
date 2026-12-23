import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { channel } from '../plugins/antigravity/channel.js';
import { launch } from '../src/execution/browser.mjs';
import { base, configure } from '../src/startup/config.mjs';
import { serve } from '../src/transport/http.mjs';
import { load, save, token } from '../src/common.mjs';
import { Workbench } from '../src/workbench.mjs';
import { fixture, port } from './fixture.mjs';

async function host(t, options) {
  const f = await fixture(t);
  const service = await serve(f.w, false, undefined, options);
  t.after(() => service.close());
  const client = new Client({ name: 'app-host', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(base, 'plugins', 'antigravity', 'server.mjs')],
      env: { ORBIT_HOME: f.storage },
    }),
  );
  t.after(() => client.close());
  const post = async (data, route = 'panel') => {
    const res = await fetch(f.cfg.admin + '/api/' + route, {
      method: 'POST',
      headers: { 'x-orbit-admin': service.key, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
    assert.ok(res.ok);
    return res.json();
  };
  const call = async (args) =>
    (await client.callTool({ name: 'orbit_panel_channel', arguments: args })).structuredContent;
  async function view() {
    const local = await channel();
    const view = local.publicKey;
    const { peer } = await call({ view });
    const cipher = await local.connect(peer);
    let counter = 0,
      last;
    return {
      async send(value = {}) {
        const seq = ++counter;
        last = { view, seq, box: await cipher.seal(`request:${seq}`, value) };
        const result = await call(last);
        assert.deepEqual(Object.keys(result), ['box']);
        return cipher.open(`response:${seq}`, result.box);
      },
      replay: () => call(last),
    };
  }
  return { ...f, service, client, post, view };
}

test('interactive App launch links just the requested tab, reuses it and detects a replaced iframe', async (t) => {
  const { cfg, raw, service, storage, view, client } = await host(t);
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  fs.writeFileSync(path.join(storage, `console-${cfg.adminPort}.txt`), `${cfg.admin}/#${service.key}`);
  service.startup.run = () => ({ status: 'reused', panel: 'reused' });
  async function run(tab, expectPrompt) {
    // Pipe input to the real launcher in a temporary home. No desktop or public network.
    const child = spawn(
      process.execPath,
      [
        '--import',
        'data:text/javascript,process.stdin.isTTY=process.stdout.isTTY=true',
        'scripts/bootstrap.mjs',
        'antigravity',
        '--config',
        cfg.filename,
      ],
      { cwd: base, env: { ...process.env, ORBIT_HOME: storage }, windowsHide: true, timeout: 10000 },
    );
    const done = once(child, 'close');
    let output = '',
      prompt = false,
      errors = '';
    child.stderr.on('data', (chunk) => (errors += chunk));
    child.stdout.setEncoding('utf8');
    for await (const data of child.stdout) {
      output += data;
      if (!prompt && output.includes('8 位数字')) {
        prompt = true;
        const { link, summary } = await tab.send();
        assert.equal(summary, undefined);
        assert.match(link.code, /^\d{8}$/);
        child.stdin.end(link.code + '\n');
      }
    }
    assert.equal((await done)[0], 0, errors);
    assert.equal(prompt, expectPrompt);
    assert.match(output, /Orbit Workbench/);
  }
  const first = await view();
  await run(first, true);
  const { link } = await first.send();
  assert.ok(link.binding);
  assert.equal(
    (await client.callTool({ name: 'orbit_workbench', arguments: {} })).structuredContent.offline,
    true,
  );
  await run(first, false);
  assert.equal((await first.send()).link.binding, link.binding);
  const reloaded = await view();
  assert.equal((await reloaded.send()).link.binding, undefined);
  await run(reloaded, true);
  assert.ok((await reloaded.send()).link.binding);
  assert.ok((await first.send({ ...link, path: 'state' })).locked);
  assert.ok(!fs.existsSync(path.join(cfg.state, 'panel-consent.json')));
  assert.equal(service.startup.tickets.size, 0);
});

test('only a locally confirmed view can dispatch console requests; codes, replays and project switches fail closed', async (t) => {
  const { w, cfg, root, storage, folder, post, view, client, service } = await host(t);
  const tab = await view(),
    other = await view();
  const proposed = w.propose({
    title: 'private operation',
    operations: [{ kind: 'create', path: 'approved', text: 'approved' }],
  });
  const request = {
    projectId: cfg.projectId,
    binding: 'invalid',
    path: `reviews/${proposed.id}/approve`,
    data: {},
  };
  assert.ok((await other.send(request)).locked);
  await post({ session: 'console', remember: true });
  const { key } = load(path.join(cfg.state, 'panel.json'));
  const headers = { 'x-orbit-panel': key, 'x-orbit-view': token() };
  assert.equal((await fetch(cfg.admin + '/api/state', { headers })).status, 401);
  assert.equal((await fetch(cfg.issuer + '/panel/link', { headers })).status, 404);
  const summary = await tab.send();
  assert.equal(summary.link.code, undefined);
  assert.equal(summary.link.binding, undefined);
  assert.equal(summary.summary.reviews[0].id, proposed.id);
  assert.ok((await tab.send(request)).locked);
  await post({ offer: true });
  const {
    link: { code },
  } = await tab.send();
  assert.match(code, /^\d{8}$/);
  const second = await other.send();
  assert.notEqual(second.link.code, code);
  assert.equal((await post({ code: '00000000' })).linked, false);
  assert.equal((await post({ code })).linked, true);
  assert.equal((await post({ code })).linked, false);
  const {
    link: { binding },
  } = await tab.send();
  assert.ok(binding);
  request.binding = binding;
  assert.ok((await other.send(request)).locked);
  assert.equal((await other.send()).link.binding, undefined);
  assert.equal(
    (await fetch(cfg.admin + '/api/state', { headers: { ...headers, 'x-orbit-binding': binding } })).status,
    401,
  );
  assert.ok((await tab.send({ ...request, path: 'panel', data: { offer: true } })).locked);
  assert.ok((await tab.send({ ...request, path: 'jobs', data: { command: 'node --version' } })).locked);
  const model = await client.callTool({ name: 'orbit_workbench', arguments: { ...request, code } });
  assert.doesNotMatch(JSON.stringify(model), /private operation|binding|approved/);
  assert.equal((await w.review(proposed.id)).status, 'pending');
  const selector = path.join(storage, 'panel.json');
  const different = path.join(folder, 'other');
  fs.mkdirSync(different);
  const cfg2 = configure({ root: different, adminPort: await port(), mcpPort: await port() }, storage);
  const otherService = await serve(new Workbench(cfg2));
  t.after(() => otherService.close());
  await fetch(cfg2.admin + '/api/panel', {
    method: 'POST',
    headers: { 'x-orbit-admin': otherService.key, 'content-type': 'application/json' },
    body: JSON.stringify({ session: 'console' }),
  });
  assert.ok((await tab.send(request)).locked);
  assert.ok((await tab.send({ ...request, path: 'permissions', data: { mode: 'turbo' } })).locked);
  assert.equal(w.permissions.resolve().mode, 'review');
  assert.ok(!fs.existsSync(path.join(root, 'approved')));
  save(selector, { projectId: cfg.projectId });
  assert.equal((await tab.send(request)).data.status, 'done');
  assert.deepEqual(await tab.replay(), { unavailable: true });
  assert.equal(fs.readFileSync(path.join(root, 'approved'), 'utf8'), 'approved');
  assert.deepEqual(await post({ activate: true }), { enabled: true, linked: true });
  await post({}, 'auth/reset');
  assert.ok((await tab.send({ ...request, path: 'state', data: undefined })).locked);
  assert.deepEqual(load(path.join(cfg.state, 'panel-consent.json')), { enabled: false });
  await post({ offer: true });
  const next = (await tab.send()).link.code;
  await post({ cancel: true });
  assert.equal((await post({ code: next })).linked, false);
  await post({ offer: true });
  assert.ok((await post({ code: (await tab.send()).link.code })).linked);
  await service.close();
  const restart = await serve(new Workbench(cfg));
  t.after(() => restart.close());
  assert.ok((await tab.send(request)).locked);
});

test('plugin workspace picker never redirects the current service to another running service', async (t) => {
  const { cfg, storage, folder, post, view } = await host(t);
  const tab = await view();
  const selector = path.join(storage, 'panel.json');
  const root = path.join(folder, 'other');
  fs.mkdirSync(root);
  const second = new Workbench(
    configure({ root, adminPort: await port(), mcpPort: await port() }, storage),
  );
  const other = await serve(second);
  t.after(() => other.close());
  const manage = async (data) =>
    (
      await fetch(second.cfg.admin + '/api/panel', {
        method: 'POST',
        headers: { 'x-orbit-admin': other.key, 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
    ).json();
  await manage({ session: 'console' });
  await post({ offer: true });
  await post({ code: (await tab.send()).link.code });
  const { binding } = (await tab.send()).link;
  const source = { projectId: cfg.projectId, binding, path: 'workspaces' };
  assert.deepEqual((await tab.send(source)).data, []);
  const dest = { projectId: second.cfg.projectId };
  assert.ok((await tab.send({ ...source, data: dest })).locked);
  assert.equal(load(selector).projectId, cfg.projectId);
  await manage({ offer: true });
  await manage({ code: (await tab.send()).link.code });
  const target = { ...dest, binding: (await tab.send()).link.binding, path: 'workspaces' };
  assert.deepEqual((await tab.send(target)).data, []);
  const input = { source: second.cfg.projectId, projectId: cfg.projectId, expectedMode: 'review' };
  assert.match((await tab.send({ ...target, data: input })).error, /expired/);
  assert.equal(load(selector).projectId, second.cfg.projectId);
  assert.ok((await tab.send({ ...source, path: 'state' })).locked);
  assert.equal((await tab.send()).link.binding, target.binding);
  assert.ok((await tab.send({ ...target, path: 'workspace', data: dest })).locked);
});

test('plugin folder selection is native, bound to the confirmed view and mode, and single-use', async (t) => {
  let selected,
    picks = 0;
  const { cfg, folder, storage, post, view, w, service, client } = await host(t, {
    pickFolder: async () => {
      ++picks;
      return selected;
    },
  });
  const root = path.join(folder, '本地 workspace');
  fs.mkdirSync(root);
  const tab = await view(),
    other = await view();
  const selector = path.join(storage, 'panel.json');
  await post({ offer: true });
  await post({ code: (await tab.send()).link.code });
  const source = { projectId: cfg.projectId, binding: (await tab.send()).link.binding, path: 'workspaces' };
  const pick = { ...source, data: { pick: true } };
  assert.ok((await other.send(pick)).locked);
  assert.ok((await tab.send({ ...source, data: { root } })).locked);
  assert.equal((await fetch(cfg.admin + '/api/workspaces/pick', { method: 'POST' })).status, 401);
  assert.equal(picks, 0);
  selected = null;
  assert.deepEqual((await tab.send(pick)).data, { cancelled: true });
  selected = cfg.root;
  assert.match((await tab.send(pick)).error, /already selected/);
  selected = storage;
  assert.match((await tab.send(pick)).error, /separate project/);
  selected = base;
  assert.equal((await tab.send(pick)).data.overlapsOrbit, true);
  selected = root;
  const choose = async () => {
    const { data } = await tab.send(pick);
    assert.equal(data.root, root);
    assert.equal(data.expectedMode, 'review');
    assert.equal(load(selector).projectId, cfg.projectId);
    const { projectId, selection, expectedMode } = data;
    return { ...source, data: { projectId, selection, expectedMode, source: cfg.projectId } };
  };
  const wrong = await choose();
  assert.ok((await other.send(wrong)).locked);
  assert.match(
    (await tab.send({ ...source, data: { ...wrong.data, projectId: cfg.projectId } })).error,
    /expired/,
  );
  assert.match((await tab.send(wrong)).error, /expired/);
  const stale = await choose();
  w.permissions.update({ mode: 'sandbox' });
  assert.match((await tab.send(stale)).error, /Permissions changed/);
  w.permissions.update({ mode: 'review' });
  const confirm = await choose();
  const { projectId } = confirm.data;
  const profile = path.join(storage, 'profiles', projectId + '.json');
  assert.ok(!fs.existsSync(profile));
  assert.ok(!fs.existsSync(path.join(storage, 'data', projectId)));
  service.auth.localToken();
  const url = service.auth.resource.href;
  const reply = await tab.send(confirm);
  assert.deepEqual(reply, { data: { projectId } });
  assert.deepEqual(load(selector), { projectId });
  const { link } = await tab.send();
  assert.ok(link.binding && link.binding !== source.binding);
  assert.equal(link.summary, false);
  assert.equal((await other.send()).link.binding, undefined);
  assert.ok(
    (await client.callTool({ name: 'orbit_panel_status', arguments: {} })).structuredContent.offline,
  );
  const target = { projectId, binding: link.binding };
  const state = (await tab.send({ ...target, path: 'state' })).data;
  assert.equal(state.root, root);
  assert.equal(state.remote, false);
  assert.equal(state.funnel, undefined);
  assert.equal(state.connection.authorized, 1);
  assert.equal(state.endpoint, url);
  assert.equal(state.permissions.mode, 'review');
  assert.ok(!fs.existsSync(profile));
  assert.ok((await tab.send({ ...source, path: 'state' })).locked);
  const back = {
    ...target,
    path: 'workspaces',
    data: { source: projectId, projectId: cfg.projectId, expectedMode: 'review' },
  };
  assert.deepEqual((await tab.send(back)).data, { projectId: cfg.projectId });
  assert.ok((await tab.send(confirm)).locked);
  const fresh = { ...source, binding: (await tab.send()).link.binding };
  assert.notEqual(fresh.binding, source.binding);
  assert.deepEqual((await tab.send(fresh)).data, [{ root, projectId }]);
  assert.equal((await tab.send({ ...fresh, path: 'state' })).data.endpoint, url);
});

test('a folder choice cannot take control from another plugin view or survive revocation', async (t) => {
  let root;
  const { cfg, folder, storage, post, view } = await host(t, { pickFolder: async () => root });
  root = path.join(folder, 'another');
  fs.mkdirSync(root);
  const second = new Workbench(
    configure({ root, adminPort: await port(), mcpPort: await port() }, storage),
  );
  const service = await serve(second);
  t.after(() => service.close());
  const manage = async (data) =>
    fetch(second.cfg.admin + '/api/panel', {
      method: 'POST',
      headers: { 'x-orbit-admin': service.key, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  const first = await view(),
    other = await view();
  await manage({ offer: true });
  await manage({ code: (await other.send()).link.code });
  const binding = (await other.send()).link.binding;
  assert.ok(binding);
  await post({ offer: true });
  await post({ code: (await first.send()).link.code });
  const source = {
    projectId: cfg.projectId,
    binding: (await first.send()).link.binding,
    path: 'workspaces',
  };
  const pick = { ...source, data: { pick: true } };
  const choose = async () => {
    const { projectId, expectedMode, selection } = (await first.send(pick)).data;
    return { source: cfg.projectId, projectId, selection, expectedMode };
  };
  const data = await choose();
  assert.match((await first.send({ ...source, data })).error, /already has an Orbit service/);
  assert.deepEqual((await first.send(source)).data, []);
  const pending = await choose();
  await post({ session: null });
  await post({ offer: true });
  await post({ code: (await first.send()).link.code });
  const fresh = (await first.send()).link.binding;
  assert.ok((await first.send({ ...source, data: pending })).locked);
  assert.match((await first.send({ ...source, binding: fresh, data: pending })).error, /expired/);
  await manage({ activate: true });
  assert.equal((await other.send()).link.binding, binding);
});

async function sandboxedPanel(t, client, post) {
  const view = await client.readResource({ uri: 'ui://orbit/workbench.html' });
  const browser = await launch('auto');
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 680 } });
  page.setDefaultTimeout(7500);
  const errors = [],
    wire = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('invoke', async (input) => {
    const reply = await client.callTool(input);
    wire.push(JSON.stringify({ input, reply }));
    return reply;
  });
  await page.route('http://127.0.0.1/host', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<body style="margin:0"><iframe style="border:none;width:100%;height:100%" sandbox="allow-scripts"></iframe></body>',
    }),
  );
  await page.goto('http://127.0.0.1/host');
  await post({ session: 'console', remember: true });
  await page.evaluate((html) => {
    window.addEventListener('message', async ({ data, source }) => {
      if (data.jsonrpc !== '2.0' || !data.id) return;
      const result =
        data.method === 'ui/initialize'
          ? { hostContext: { locale: 'en-US', theme: 'dark' } }
          : await window.invoke(data.params);
      source.postMessage({ id: data.id, jsonrpc: '2.0', result }, '*');
    });
    document.querySelector('iframe').srcdoc = html;
  }, view.contents[0].text);
  const frame = page.frameLocator('iframe');
  const button = (name) => frame.getByRole('button', { name, exact: true });
  return { browser, page, frame, button, wire, errors };
}

test(
  'sandboxed panel copies the same MCP URL directly before and after switching folders',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { client, post, folder, service } = await host(t, { pickFolder: async () => target });
    const target = path.join(folder, 'destination');
    fs.mkdirSync(target);
    const { frame, errors } = await sandboxedPanel(t, client, post);
    await post({ offer: true });
    const code = await frame.locator('.pair-code').innerText();
    assert.ok((await post({ code })).linked);
    const check = async () => {
      await frame.getByRole('button', { name: 'Connections', exact: true }).click();
      const row = frame.locator('.endpoint');
      assert.equal(await row.locator('code').innerText(), service.auth.resource.href);
      await row.evaluate(() => {
        // Observe the real copy event, but don't change the operator's clipboard.
        window.lastCopy = null;
        document.addEventListener(
          'copy',
          (e) => {
            e.preventDefault();
            const node = document.activeElement;
            window.lastCopy = node.value.slice(node.selectionStart, node.selectionEnd);
          },
          { once: true },
        );
      });
      await row.locator('button.outline').click();
      assert.equal(await row.evaluate(() => window.lastCopy), service.auth.resource.href);
      assert.equal(await frame.locator('dialog[open]').count(), 0);
    };
    await check();
    await frame.locator('#switch-workspace').click();
    await frame.locator('dialog button.primary').click();
    await frame.locator('dialog').getByText(target, { exact: true }).waitFor();
    await frame.locator('dialog button.primary').click();
    await frame.locator('#project').getByText('destination', { exact: true }).waitFor();
    await check();
    assert.deepEqual(errors, []);
  },
);

test(
  'sandboxed Antigravity App: pair, review, deny, approve, confirm global permissions and revoke at 360px',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    let picks = 0;
    const { w, cfg, root, service, client, post, folder, storage } = await host(t, {
      pickFolder: async () => (++picks === 1 ? null : target),
    });
    const target = path.join(folder, 'another local workspace');
    fs.mkdirSync(target);
    const next = new Workbench(
      configure({ root: target, adminPort: await port(), mcpPort: await port() }, storage),
    );
    t.after(() => next.close());
    const { browser, page, frame, button, wire, errors } = await sandboxedPanel(t, client, post);
    const locale = (locale) =>
      page.evaluate(
        (locale) =>
          document
            .querySelector('iframe')
            .contentWindow.postMessage(
              { jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { locale } },
              '*',
            ),
        locale,
      );
    try {
      await frame.getByText('Browser QA').waitFor();
      await locale('zh-CN');
      await frame.getByText('浏览器测试').waitFor();
      await frame.locator('#gate [aria-haspopup=menu]').click();
      await frame.getByRole('menuitemradio', { name: /极速模式/ }).click();
      assert.equal(w.permissions.resolve().mode, 'review');
      const denied = w.run({ command: 'node --version', timeoutSec: 30 }, 'console', {
        expectedMode: 'review',
      });
      const edit = w.propose({
        title: 'private change',
        operations: [{ kind: 'create', path: 'proposed.txt', text: 'private change body' }],
      });
      const admin = await browser.newPage();
      admin.setDefaultTimeout(5000);
      await admin.goto(cfg.admin + '/#' + service.key);
      await admin.getByRole('button', { name: '连接客户端', exact: true }).click();
      await admin.getByRole('button', { name: '授权插件控制台' }).click();
      const code = await frame.locator('.pair-code').innerText();
      assert.match(code, /^\d{8}$/);
      await admin.locator('dialog input').fill(code);
      await admin.locator('dialog').getByRole('button', { name: '授权插件控制台' }).click();
      await admin.getByText('插件控制台已授权').waitFor();
      await frame.getByText('private change', { exact: true }).waitFor();
      assert.equal(await frame.locator('[data-tab]').count(), 6);
      assert.equal(await frame.locator('body').evaluate((b) => b.scrollWidth <= innerWidth), true);
      await button('核对').first().click();
      await frame.locator('.diff').filter({ hasText: 'private change body' }).waitFor();
      await button('批准此次操作').click();
      await frame.locator('article .pill.done').waitFor();
      assert.equal((await w.review(edit.id)).status, 'done');
      assert.equal(fs.readFileSync(path.join(root, 'proposed.txt'), 'utf8'), 'private change body');
      await frame.locator('[data-tab=home]').click();
      await button('核对').click();
      await frame.locator('.command-line').filter({ hasText: 'node --version' }).waitFor();
      await button('拒绝').click();
      await frame.locator('article .pill.denied').waitFor();
      assert.equal((await w.review(denied.id)).status, 'denied');
      assert.equal(w.jobs.list().length, 0);
      await button('任务监控').click();
      await frame.getByText('暂无执行任务').waitFor();
      assert.equal(await button('运行命令').count(), 0);
      await button('切换工作区').click();
      const folderIcon = frame.locator('.workspace-current summary > svg:first-child');
      assert.equal(await folderIcon.evaluate((node) => getComputedStyle(node).transform), 'none');
      const picker = button('选择本地文件夹');
      await picker.click();
      await frame.locator('dialog button.primary[aria-busy=false]').waitFor();
      assert.equal(picks, 1);
      assert.equal(await frame.locator('dialog input').count(), 0);
      await picker.click();
      await frame.locator('dialog').getByText(target, { exact: true }).waitFor();
      await frame
        .locator('dialog')
        .getByText(/审批模式.*每次读取/)
        .waitFor();
      assert.ok(await frame.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
      await button('取消').click();
      assert.equal(load(path.join(storage, 'panel.json')).projectId, cfg.projectId);
      assert.ok(!fs.existsSync(path.join(next.cfg.state, 'panel.json')));
      await button('切换工作区').click();
      await picker.click();
      await button('授权并切换').click();
      await frame.locator('#project').getByText('another local workspace', { exact: true }).waitFor();
      assert.equal(await button('核对').count(), 0);
      assert.equal(service.startup.tickets.size, 0);
      await button('切换工作区').click();
      await frame.locator('.workspace-choice').click();
      await button('授权并切换').click();
      await frame.locator('#project').getByText(path.basename(root), { exact: true }).waitFor();
      const turbo = async () => {
        await frame.locator('#permissions>button').click();
        await frame.getByRole('menuitemradio', { name: /极速模式/ }).click();
        await frame
          .locator('dialog')
          .getByText(/所有工作区/)
          .waitFor();
      };
      await turbo();
      await button('取消').click();
      assert.equal(w.permissions.resolve().mode, 'review');
      await turbo();
      await button('开启极速模式').click();
      await button('极速模式').waitFor();
      assert.equal(w.permissions.resolve().mode, 'turbo');
      await frame.locator('[data-tab=settings]').click();
      await frame.getByLabel('全局权限预设', { exact: true }).selectOption('review');
      await button('审批模式').waitFor();
      assert.equal(w.permissions.resolve().mode, 'review');
      await frame.getByLabel('语言').selectOption('en');
      await frame.getByLabel('Language').waitFor();
      await locale('zh-CN');
      const settings = await frame.locator('body').innerText();
      assert.match(settings, /Language\n中文\nEnglish/);
      assert.doesNotMatch(settings.replace('Language\n中文\nEnglish', ''), /\p{Script=Han}/u);
      await frame.locator('[data-tab=home]').click();
      await button('Connections').click();
      await button('Disconnect plugin').click();
      await frame.locator('dialog').getByRole('button', { name: 'Disconnect plugin' }).click();
      await frame.locator('#gate').waitFor();
      assert.equal(await frame.locator('[data-tab]').count(), 0);
      for (const text of [service.key, 'private change', 'node --version', 'proposed.txt', root, target])
        assert.ok(!wire.join('').includes(text), text);
      assert.deepEqual(errors, []);
    } catch (e) {
      t.diagnostic(
        JSON.stringify({ errors, screen: await frame.locator('body').innerText(), calls: wire.length }),
      );
      throw e;
    }
  },
);
