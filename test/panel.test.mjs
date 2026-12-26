import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { ListRootsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { conversationWorkspace, projectWorkspace } from '../src/integrations/panel-context.mjs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { channel } from '../plugins/antigravity/channel.js';
import { launch } from '../src/execution/browser.mjs';
import { base, configure } from '../src/startup/config.mjs';
import { serve } from '../src/transport/http.mjs';
import { hash, load, save, token, uid } from '../src/common.mjs';
import { Workbench } from '../src/workbench.mjs';
import { fixture, port } from './fixture.mjs';

async function host(t, options) {
  const f = await fixture(t);
  const service = await serve(f.w, false, undefined, options);
  t.after(() => service.close());
  const client = new Client({ name: 'app-host', version: '1' }, { capabilities: { roots: {} } });
  const context = { roots: [] };
  client.setRequestHandler(ListRootsRequestSchema, () => ({
    roots: context.roots.map((dir) => ({ uri: pathToFileURL(dir).href })),
  }));
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [path.join(base, 'plugins', 'antigravity', 'server.mjs')],
      env: { ORBIT_HOME: f.storage, LOCALAPPDATA: f.storage },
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
  const html = (await client.readResource({ uri: 'ui://orbit/workbench.html' })).contents[0].text;
  const app = html.match(/const orbitAppInstance = "([\w-]+)"/)[1];
  assert.ok(!html.includes(service.key));
  assert.ok(!html.includes(load(path.join(f.storage, 'panel-' + f.cfg.adminPort + '.json')).key));
  async function view() {
    const local = await channel();
    const view = local.publicKey;
    const { peer } = await call({ view });
    const cipher = await local.connect(peer);
    let counter = 0,
      last;
    return {
      async open(follow = true) {
        return this.send({ app, follow });
      },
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
  return { ...f, service, client, post, view, context };
}

test('cold and reused App views connect without a prompt or summary sharing', async (t) => {
  const { cfg, raw, storage, service, client, view } = await host(t);
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  service.startup.run = () => ({ status: 'reused', panel: 'reused' });
  const first = await view();
  const original = (await first.open()).link;
  for (let i = 0; i < 2; i++) {
    const { stdout } = await promisify(execFile)(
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
    assert.match(stdout, /Orbit Workbench/);
    assert.doesNotMatch(stdout, /8 位数字|授权插件控制台/);
    const next = await view();
    const { link } = await next.open();
    assert.ok(link.binding && link.binding !== original.binding);
    assert.equal((await next.send({ ...link, path: 'state' })).data.root, cfg.root);
    assert.equal((await first.send({ ...original, path: 'state' })).data.root, cfg.root);
  }
  assert.equal(
    (await client.callTool({ name: 'orbit_workbench', arguments: {} })).structuredContent.offline,
    true,
  );
  assert.ok(!fs.existsSync(path.join(cfg.state, 'panel-consent.json')));
  assert.equal(service.startup.tickets.size, 0);
});

test('tool-only channels, stale bindings and replayed calls cannot control the console', async (t) => {
  const { w, cfg, root, post, view, client, service } = await host(t);
  const tab = await view(),
    other = await view();
  const proposed = w.propose({
    title: 'private operation',
    operations: [{ kind: 'create', path: 'approved', text: 'approved' }],
  });
  const { link } = await tab.open();
  const request = { ...link, path: 'reviews/' + proposed.id + '/approve', data: {} };
  assert.ok((await other.send()).locked);
  assert.ok((await other.send({ app: token(), follow: true })).locked);
  assert.ok((await other.send(request)).locked);
  await other.open();
  assert.ok((await other.send(request)).locked);
  assert.ok((await tab.send({ ...request, path: 'workspaces/follow', data: { root } })).locked);
  assert.ok((await tab.send({ ...request, path: 'panel', data: { offer: true } })).locked);
  assert.ok((await tab.send({ ...request, path: 'jobs', data: { command: 'node --version' } })).locked);
  await post({ session: 'console', remember: true });
  const { key } = load(path.join(cfg.state, 'panel.json'));
  const headers = { 'x-orbit-panel': key, 'x-orbit-view': token(), 'x-orbit-project': cfg.projectId };
  assert.equal((await fetch(cfg.admin + '/api/state', { headers })).status, 401);
  assert.equal(
    (await fetch(cfg.issuer + '/api/workspaces/follow', { method: 'POST', headers })).status,
    404,
  );
  const model = await client.callTool({ name: 'orbit_workbench', arguments: request });
  assert.doesNotMatch(JSON.stringify(model), /private operation|binding|approved/);
  assert.equal((await w.review(proposed.id)).status, 'pending');
  assert.equal((await tab.send(request)).data.status, 'done');
  assert.deepEqual(await tab.replay(), { unavailable: true });
  assert.equal(fs.readFileSync(path.join(root, 'approved'), 'utf8'), 'approved');
  await post({}, 'auth/reset');
  assert.equal((await tab.send({ ...link, path: 'state' })).data.connection.authorized, 0);
  assert.equal(
    (await client.callTool({ name: 'orbit_workbench', arguments: {} })).structuredContent.offline,
    true,
  );
  await service.close();
  const restart = await serve(new Workbench(cfg));
  t.after(() => restart.close());
  assert.ok((await tab.send({ ...link, path: 'state' })).locked);
  assert.notEqual((await tab.open()).link.binding, link.binding);
});

test('opening the console follows one host folder; background updates and stale views cannot switch it back', async (t) => {
  const { cfg, folder, service, view, context } = await host(t);
  const target = path.join(folder, 'other 项目');
  fs.mkdirSync(target);
  service.auth.localToken();
  const endpoint = service.auth.resource.href;
  const tab = await view(),
    other = await view();
  const before = (await tab.open()).link;
  context.roots = [target];
  assert.equal((await tab.send({ ...before, path: 'state' })).data.root, cfg.root);
  const { link, switched } = await other.open();
  assert.ok(switched);
  assert.equal(service.auth.w.cfg.root, target);
  const state = (await other.send({ ...link, path: 'state' })).data;
  assert.equal(state.endpoint, endpoint);
  assert.equal(state.connection.authorized, 1);
  assert.equal(state.root, target);
  assert.ok((await tab.send({ ...before, path: 'permissions', data: { mode: 'turbo' } })).locked);
  assert.equal(service.auth.w.permissions.resolve().mode, 'review');
  context.roots = [cfg.root];
  const reconnected = await tab.open(false);
  assert.equal(reconnected.link.projectId, link.projectId);
  context.roots = [cfg.root, target];
  assert.equal((await tab.open()).issue, 'panelUnknownWorkspace');
  assert.equal(service.auth.w.cfg.root, target);
  context.roots = [];
  assert.equal((await tab.open()).link.projectId, link.projectId);
  context.roots = [cfg.root];
  const back = (await tab.open()).link;
  assert.equal(back.projectId, cfg.projectId);
  assert.notEqual(back.binding, before.binding);
  assert.ok((await tab.send({ ...before, path: 'state' })).locked);
});

test('automatic following respects pending work, active jobs and elevated access', async (t) => {
  const { w, cfg, folder, service, view, context } = await host(t);
  const target = path.join(folder, 'destination');
  fs.mkdirSync(target);
  context.roots = [target];
  const tab = await view();
  w.busy = true;
  assert.match((await tab.open()).error, /active tasks/);
  w.busy = false;
  assert.equal(service.auth.w.cfg.root, cfg.root);
  service.auth.localToken();
  w.permissions.update({ mode: 'turbo' });
  assert.equal((await tab.open()).choice.root, target);
  w.permissions.update({ mode: 'review' });
  const r = w.propose({ title: 'edit', operations: [{ kind: 'create', path: 'file', text: 'draft' }] });
  const { link, choice } = await tab.open();
  assert.equal(choice.root, target);
  const another = await view();
  assert.notEqual((await another.open()).choice.selection, choice.selection);
  assert.equal((await w.review(r.id)).status, 'pending');
  const data = {
    source: cfg.projectId,
    projectId: choice.projectId,
    expectedMode: choice.expectedMode,
    selection: choice.selection,
  };
  assert.equal((await tab.send({ ...link, path: 'workspaces', data })).data.projectId, choice.projectId);
  assert.equal(service.auth.w.cfg.root, target);
});

test('match an existing service before switching; do not guess among multiple services', async (t) => {
  const { cfg, storage, folder, view, context, post, service } = await host(t);
  const root = path.join(folder, 'other');
  fs.mkdirSync(root);
  const second = await serve(
    new Workbench(configure({ root, adminPort: await port(), mcpPort: await port() }, storage)),
  );
  t.after(() => second.close());
  const tab = await view();
  assert.equal((await tab.open()).issue, 'panelManyServices');
  await post({ activate: true });
  assert.equal((await tab.open()).link.projectId, cfg.projectId);
  context.roots = [root];
  const { link } = await tab.open();
  assert.equal((await tab.send({ ...link, path: 'state' })).data.root, root);
  assert.equal(service.auth.w.cfg.root, cfg.root);
  context.roots = [cfg.root];
  assert.equal((await tab.open()).link.projectId, cfg.projectId);
  assert.equal(second.auth.w.cfg.root, root);
});

test('existing conversation uses only its own local workspace metadata, not the last hook', async (t) => {
  const { storage, root, folder } = await fixture(t);
  const database = path.join(folder, 'summaries.db');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(database);
  const one = uid(),
    multi = uid(),
    unknown = uid(),
    remote = uid();
  try {
    db.exec('CREATE TABLE conversation_summaries(conversation_id TEXT, workspace_uris TEXT)');
    const insert = db.prepare('INSERT INTO conversation_summaries VALUES(?,?)');
    const uri = pathToFileURL(root).href;
    insert.run(one, JSON.stringify([uri]));
    insert.run(multi, JSON.stringify([uri, uri]));
    insert.run(remote, JSON.stringify(['file://server/private']));
  } finally {
    db.close();
  }
  const hint = path.join(storage, 'panel-activity.json');
  save(hint, { id: hash(unknown), root: folder, at: Date.now() });
  const match = await conversationWorkspace(one, database, storage);
  assert.equal(match.root, root);
  assert.equal(match.native, one.slice(0, 8));
  for (const id of [multi, remote, 'bad', uid()])
    assert.equal((await conversationWorkspace(id, database, storage)).issue, 'panelUnknownWorkspace');
  assert.equal((await conversationWorkspace(unknown, database, storage)).root, folder);
  save(hint, { id: hash(unknown), root: folder, at: 1 });
  assert.equal((await conversationWorkspace(unknown, database, storage)).issue, 'panelUnknownWorkspace');
});

test('plugin folder selection is native, bound to the originating view and mode, and single-use', async (t) => {
  let selected,
    picks = 0;
  const { cfg, folder, storage, view, w, service, client } = await host(t, {
    pickFolder: async () => {
      ++picks;
      return selected;
    },
  });
  const root = path.join(folder, '本地 workspace');
  fs.mkdirSync(root);
  const tab = await view(),
    other = await view();
  const source = { ...(await tab.open()).link, path: 'workspaces' };
  const second = (await other.open()).link;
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
    assert.equal(service.auth.w.cfg.projectId, cfg.projectId);
    const { projectId, selection, expectedMode } = data;
    return { ...source, data: { projectId, selection, expectedMode, source: cfg.projectId } };
  };
  const wrong = await choose();
  assert.ok((await other.send(wrong)).locked);
  assert.match((await other.send({ ...wrong, ...second })).error, /expired/);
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
  assert.equal(service.auth.w.cfg.projectId, projectId);
  const { link } = await tab.open(false);
  assert.ok(link.binding && link.binding !== source.binding);
  assert.equal(link.projectId, projectId);
  assert.ok((await other.send({ ...second, path: 'state' })).locked);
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
  const fresh = { ...source, binding: (await tab.open(false)).link.binding };
  assert.notEqual(fresh.binding, source.binding);
  assert.deepEqual((await tab.send(fresh)).data, [{ root, projectId }]);
  assert.equal((await tab.send({ ...fresh, path: 'state' })).data.endpoint, url);
});

async function sandboxedPanel(t, client) {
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
    const { client, folder, service } = await host(t, { pickFolder: async () => target });
    const target = path.join(folder, 'destination');
    fs.mkdirSync(target);
    const { frame, errors } = await sandboxedPanel(t, client);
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
  'opening a conversation panel follows its workspace; a pending review requires confirmation',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { client, folder, service, context, root } = await host(t);
    const target = path.join(folder, 'other project');
    fs.mkdirSync(target);
    context.roots = [target];
    const { page, frame, button, errors } = await sandboxedPanel(t, client);
    await frame.locator('#project').getByText('other project', { exact: true }).waitFor();
    assert.equal(service.auth.w.cfg.root, target);
    assert.ok(await frame.locator('body').evaluate((b) => b.scrollWidth <= innerWidth));
    const review = service.auth.w.propose({
      title: 'draft',
      operations: [{ kind: 'create', path: 'file', text: 'draft' }],
    });
    context.roots = [root];
    const reopen = () => page.locator('iframe').evaluate((el) => (el.srcdoc = el.srcdoc));
    await reopen();
    const dialog = frame.locator('dialog');
    await dialog.getByText(root, { exact: true }).waitFor();
    await dialog.getByText('Switch to this conversation’s workspace?').waitFor();
    await dialog.getByText(/Pending reviews/).waitFor();
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth));
    await button('Cancel').click();
    assert.equal(service.auth.w.cfg.root, target);
    assert.equal((await service.auth.w.review(review.id)).status, 'pending');
    await reopen();
    await dialog.getByText(root, { exact: true }).waitFor();
    await dialog.locator('button.primary').click();
    await frame.locator('#project').getByText('project', { exact: true }).waitFor();
    assert.equal(service.auth.w.cfg.root, root);
    assert.deepEqual(errors, []);
  },
);

test(
  'sandboxed Antigravity App: auto-connect, review, deny, approve, confirm global permissions and reconnect at 360px',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    let picks = 0;
    const { w, cfg, root, service, client, folder, storage } = await host(t, {
      pickFolder: async () => (++picks === 1 ? null : target),
    });
    const target = path.join(folder, 'another local workspace');
    fs.mkdirSync(target);
    const next = new Workbench(
      configure({ root: target, adminPort: await port(), mcpPort: await port() }, storage),
    );
    t.after(() => next.close());
    const { browser, page, frame, button, wire, errors } = await sandboxedPanel(t, client);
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
      await frame.locator('[data-tab=home]').waitFor();
      assert.equal(await frame.locator('.pair-code').count(), 0);
      await page.locator('iframe').evaluate((el) => (el.srcdoc = el.srcdoc));
      await frame.locator('[data-tab=home]').waitFor();
      assert.equal(w.permissions.resolve().mode, 'review');
      const denied = await w.run({ command: 'node --version', timeoutSec: 30 }, 'console', {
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
      assert.equal(await admin.getByRole('button', { name: '授权插件控制台' }).count(), 0);
      await admin.getByRole('button', { name: '向模型共享状态摘要' }).waitFor();
      await frame.getByRole('button', { name: 'Settings', exact: true }).click();
      await frame.getByLabel('Language').selectOption('zh-CN');
      await frame.locator('[data-tab=home]').click();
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
      assert.equal(service.auth.w.cfg.projectId, cfg.projectId);
      assert.ok(!fs.existsSync(path.join(next.cfg.state, 'panel.json')));
      await button('切换工作区').click();
      await picker.click();
      await button('打开工作区').click();
      await frame.locator('#project').getByText('another local workspace', { exact: true }).waitFor();
      assert.equal(await button('核对').count(), 0);
      assert.equal(service.startup.tickets.size, 0);
      await button('切换工作区').click();
      await frame.locator('.workspace-choice').click();
      await button('打开工作区').click();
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
      await button('Revoke all').click();
      await frame.locator('dialog').getByRole('button', { name: 'Confirm' }).click();
      await frame.locator('[data-tab=home]').click();
      await frame.locator('#project').getByText(path.basename(root), { exact: true }).waitFor();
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

test('PanelAccess and GrantCache tolerate already-removed state files during cleanup', async (t) => {
  const { w, cfg } = await fixture(t);
  const { PanelAccess } = await import('../src/integrations/panel-access.mjs');
  const { GrantCache } = await import('../src/transport/grants.mjs');
  const panel = new PanelAccess(w);
  panel.publish();
  panel.setSummary('console');
  fs.unlinkSync(panel.bridge);
  fs.unlinkSync(panel.file);
  assert.doesNotThrow(() => panel.close());
  assert.equal(panel.bridgeKey, undefined);
  assert.equal(panel.summaryKey, null);
  const cache = new GrantCache(cfg);
  assert.doesNotThrow(() => cache.clear());
});

test('warm Antigravity launch rotates panelLaunch so an already-open panel re-follows workspace', async (t) => {
  const { service, post, view } = await host(t, {
    oneClick: true,
    openApp: () => ({ status: 'reused', panel: 'reused' }),
  });
  const tab = await view();
  const { link } = await tab.open();
  const before = (await tab.send({ ...link, path: 'state' })).data.panelLaunch;
  assert.equal(typeof before, 'string');
  assert.ok(before.length > 10);
  await post({ mode: 'antigravity' }, 'launch');
  const after = (await tab.send({ ...link, path: 'state' })).data.panelLaunch;
  assert.equal(typeof after, 'string');
  assert.notEqual(after, before);
  await service.close();
});

test('home-screen project picker resolves a unique workspace and refuses ambiguous names', async (t) => {
  const { folder, storage } = await fixture(t);
  const uniqueDir = path.join(folder, 'orbit-unique');
  const dupA = path.join(folder, 'a', 'shared-name');
  const dupB = path.join(folder, 'b', 'shared-name');
  fs.mkdirSync(uniqueDir, { recursive: true });
  fs.mkdirSync(dupA, { recursive: true });
  fs.mkdirSync(dupB, { recursive: true });
  save(path.join(storage, 'workspaces.json'), [uniqueDir, dupA, dupB]);
  const missingDb = path.join(storage, 'none.db');
  const found = await projectWorkspace('orbit-unique', missingDb, storage);
  assert.equal(found.root, fs.realpathSync.native(uniqueDir));
  assert.deepEqual(await projectWorkspace('shared-name', missingDb, storage), {
    issue: 'panelUnknownWorkspace',
  });
  assert.deepEqual(await projectWorkspace('nonexistent', missingDb, storage), {
    issue: 'panelUnknownWorkspace',
  });
});

test('initial startup adopts detected Antigravity workspace without prompting; subsequent switches still confirm', async (t) => {
  const { w, folder, service, view, context } = await host(t, {
    oneClick: true,
    initialFollow: true,
  });
  const firstTarget = path.join(folder, 'initial-project');
  const secondTarget = path.join(folder, 'next-project');
  fs.mkdirSync(firstTarget);
  fs.mkdirSync(secondTarget);
  service.auth.localToken();
  w.permissions.update({ mode: 'turbo' });

  // First connect on a fresh default startup binds directly without confirmation.
  context.roots = [firstTarget];
  const tab = await view();
  const initial = await tab.open();
  assert.equal(initial.choice, undefined);
  assert.equal(initial.switched, true);
  assert.equal(service.auth.w.cfg.root, fs.realpathSync.native(firstTarget));

  // Subsequent workspace switches in turbo mode still ask for confirmation.
  context.roots = [secondTarget];
  const next = await tab.open();
  assert.equal(next.choice.root, fs.realpathSync.native(secondTarget));
  assert.equal(service.auth.w.cfg.root, fs.realpathSync.native(firstTarget));
});

test('Antigravity panel bridge allows memory updates and scoped note operations', async (t) => {
  const { view } = await host(t);
  const tab = await view();
  const { link } = await tab.open();

  const mem1 = await tab.send({
    ...link,
    path: 'memory',
    data: { body: 'Remember workspace rule' },
  });
  assert.equal(mem1.error, undefined);
  assert.equal(mem1.data.body, 'Remember workspace rule');
  const mem2 = await tab.send({
    ...link,
    path: 'memory',
    data: { body: 'Updated rule', version: mem1.data.version },
  });
  assert.equal(mem2.error, undefined);
  const rolled = await tab.send({
    ...link,
    path: 'memory/rollback',
    data: { version: mem1.data.version },
  });
  assert.equal(rolled.error, undefined);
  assert.equal(rolled.data.body, 'Remember workspace rule');

  for (const scope of ['workspace', 'global']) {
    const created = await tab.send({
      ...link,
      path: `notes/${scope}`,
      data: { title: `Panel ${scope} note`, body: 'initial' },
    });
    assert.equal(created.error, undefined);
    const note = created.data;
    const updated = await tab.send({
      ...link,
      path: `notes/${scope}/${note.id}/update`,
      data: { version: note.version, title: `Panel ${scope} v2`, body: 'updated' },
    });
    assert.equal(updated.error, undefined);
    assert.equal(updated.data.title, `Panel ${scope} v2`);
    const archived = await tab.send({
      ...link,
      path: `notes/${scope}/${note.id}/archive`,
      data: { archived: true },
    });
    assert.equal(archived.error, undefined);
    assert.equal(archived.data.status, 'archived');
    const deleted = await tab.send({
      ...link,
      path: `notes/${scope}/${note.id}/delete`,
      data: {},
    });
    assert.equal(deleted.error, undefined);
    assert.equal(deleted.data.deleted, true);
  }
});
