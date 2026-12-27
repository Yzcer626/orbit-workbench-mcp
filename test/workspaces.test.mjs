import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixture, port } from './fixture.mjs';
import { base } from '../src/startup/config.mjs';
import { Workbench } from '../src/workbench.mjs';
import { serve } from '../src/transport/http.mjs';
import { launch } from '../src/execution/browser.mjs';
import { pinnedProfile } from '../src/startup/startup.mjs';
import { readEndpoint } from '../src/transport/endpoint.mjs';
import { inside, save } from '../src/common.mjs';
import { workspaceFolder } from '../src/workspace/workspaces.mjs';

async function pair(t, extra) {
  const f = await fixture(t, extra);
  f.cfg.filename = path.join(f.storage, 'service.json');
  save(f.cfg.filename, f.raw);
  const service = await serve(f.w, false, undefined, {
    oneClick: true,
    publish: extra ? () => ({}) : undefined,
  });
  t.after(() => service.close());
  const root = path.join(f.folder, 'second workspace');
  fs.mkdirSync(root);
  const request = (route, data, project) =>
    fetch(f.cfg.admin + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        'x-orbit-admin': service.key,
        'content-type': 'application/json',
        ...(project && { 'x-orbit-project': project }),
      },
      body: JSON.stringify(data),
    });
  const next = await (await request('workspaces/pick', { root })).json();
  const input = { ...next, source: f.cfg.projectId, expectedMode: 'review' };
  return { ...f, service, next, input, request };
}

test('workspace path checks require an existing directory and never create or switch projects', async (t) => {
  const { cfg, service, folder, next, request, storage } = await pair(t);
  const missing = path.join(folder, 'missing');
  const pick = (root) => request('workspaces/pick', { root });
  for (const [root, message] of [
    ['../unsafe', /absolute/],
    [missing, /Folder not found/],
    [cfg.filename, /Expected a directory/],
    [folder, /state folder/],
    [storage, /state folder/],
    [cfg.state, /state or profiles/],
    [cfg.root, /already selected/],
  ]) {
    const response = await pick(root);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, message);
  }
  assert.deepEqual(await (await pick(next.root)).json(), next);
  assert.equal(service.auth.w.cfg.root, cfg.root);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(fs.existsSync(path.join(storage, 'data', next.projectId)), false);
});

test('browser folder picker endpoint returns selected path or cancelled state', async (t) => {
  const f = await fixture(t);
  f.cfg.filename = path.join(f.storage, 'service.json');
  save(f.cfg.filename, f.raw);
  const target = path.join(f.folder, 'picked workspace');
  fs.mkdirSync(target);
  const calls = [];
  const service = await serve(f.w, false, undefined, {
    oneClick: true,
    pickFolder: async (locale, _signal, options) => {
      calls.push({ locale, options });
      return calls.length === 1 ? target : null;
    },
  });
  t.after(() => service.close());
  assert.equal((await fetch(f.cfg.admin + '/api/folders/pick', { method: 'POST' })).status, 401);
  const post = (body) =>
    fetch(f.cfg.admin + '/api/folders/pick', {
      method: 'POST',
      headers: {
        'x-orbit-admin': service.key,
        'content-type': 'application/json',
        'x-orbit-locale': 'zh-CN',
      },
      body: JSON.stringify(body),
    });
  const first = await post({ initial: f.cfg.root });
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { root: target });
  assert.deepEqual(calls[0], { locale: 'zh-CN', options: { direct: true, initial: f.cfg.root } });
  const second = await post({});
  assert.equal(second.status, 200);
  assert.deepEqual(await second.json(), { cancelled: true });
});

test('workspace selection protects a custom service config outside the state folder', async (t) => {
  const { cfg, folder, raw } = await fixture(t);
  const target = path.join(folder, 'custom');
  fs.mkdirSync(target);
  const filename = path.join(target, 'service.json');
  save(filename, raw);
  assert.throws(() => workspaceFolder({ ...cfg, filename }, target), /Keep config outside/);
});

test('Orbit folders can be selected and keep their warning when revisited', async (t) => {
  const { cfg, service, next, request } = await pair(t);
  const pick = async (root) => (await request('workspaces/pick', { root })).json();
  assert.ok(!next.overlapsOrbit);
  const demo = await pick(path.join(base, 'demo'));
  assert.equal(demo.overlapsOrbit, true);
  assert.equal((await pick(base)).overlapsOrbit, true);
  // A checkout may sit directly under the drive root, home or temp directory.
  const parent = path.dirname(base);
  if (
    parent !== fs.realpathSync.native(os.homedir()) &&
    parent !== path.parse(parent).root &&
    !inside(parent, cfg.storage)
  )
    assert.equal((await pick(parent)).overlapsOrbit, true);
  assert.equal(service.auth.w.cfg.root, cfg.root);
  const open = ({ root, projectId }, source) =>
    request('workspaces', { root, projectId, source, expectedMode: 'review' });
  assert.ok((await open(demo, cfg.projectId)).ok);
  assert.equal(service.auth.w.cfg.root, fs.realpathSync.native(path.join(base, 'demo')));
  assert.ok((await open(cfg, demo.projectId)).ok);
  assert.deepEqual(await (await request('workspaces')).json(), [demo]);
});

test('one live MCP connection follows the server workspace in both directions', async (t) => {
  const { cfg, service, input, next, request, w, write, storage } = await pair(t);
  assert.equal((await fetch(cfg.admin + '/api/workspaces')).status, 401);
  assert.equal((await fetch(cfg.issuer + '/api/workspaces')).status, 404);
  assert.equal((await request('workspaces', { ...input, expectedMode: 'turbo' })).status, 400);
  assert.equal((await request('workspaces', { ...input, projectId: 'wrong' })).status, 400);
  write('which.txt', 'one');
  fs.writeFileSync(path.join(next.root, 'which.txt'), 'two');
  const endpoint = service.auth.resource.href;
  const { value } = service.auth.localToken();
  const client = new Client({ name: 'workspace-test', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: { Authorization: 'Bearer ' + value } },
    }),
  );
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const reply = await client.callTool({ name, arguments: args });
    assert.ok(!reply.isError, reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  };
  assert.equal((await call('project_info')).projectId, cfg.projectId);
  w.busy = true;
  assert.equal((await request('workspaces', input)).status, 400);
  assert.equal(service.auth.w, w);
  w.busy = false;
  const pending = await call('read_file', { path: 'which.txt' });
  service.auth.makePairing();
  assert.deepEqual(await (await request('workspaces', input)).json(), { projectId: next.projectId });
  assert.equal(service.auth.pairing, null);
  assert.equal((await w.review(pending.id)).status, 'cancelled');
  assert.equal((await request('workspaces', input)).status, 400);
  assert.equal((await request('auth/reset', {}, cfg.projectId)).status, 409);
  const state = await (await request('state')).json();
  assert.equal(state.endpoint, endpoint);
  assert.equal(state.connection.authorized, 1);
  assert.equal((await call('project_info')).projectId, next.projectId);
  const read = await call('read_file', { path: 'which.txt' });
  assert.ok((await request('reviews/' + read.id + '/approve', {})).ok);
  assert.equal((await call('review_status', { id: read.id })).result.text, 'two');
  const [back] = await (await request('workspaces')).json();
  assert.equal(back.root, cfg.root);
  assert.ok((await request('workspaces', { ...back, source: next.projectId, expectedMode: 'review' })).ok);
  assert.equal((await call('project_info')).projectId, cfg.projectId);
  assert.equal(fs.readdirSync(storage).filter((f) => f.startsWith('console-')).length, 1);
});

test('public MCP issuer, OAuth settings and service profile survive a workspace switch and pinned restart', async (t) => {
  const { cfg, service, input, next, request, storage } = await pair(t, {
    funnel: true,
    publicOrigin: 'https://orbit.example.ts.net',
  });
  const first = await (await request('state')).json();
  assert.ok((await request('workspaces', input)).ok);
  assert.ok((await request('auth/oauth', { oauthEnabled: true })).ok);
  assert.equal(readEndpoint(cfg).oauthEnabled, true);
  assert.equal(readEndpoint(service.auth.w.cfg).endpoint, undefined);
  const state = await (await request('state')).json();
  assert.equal(state.endpoint, first.endpoint);
  assert.equal(state.startup.identity, first.startup.identity);
  assert.equal(state.funnel.active, true);
  assert.equal(state.remote, true);
  assert.equal(state.root, next.root);
  assert.ok((await request('startup/default', { enabled: true })).ok);
  const pin = pinnedProfile(storage);
  assert.deepEqual(pin.workspace, next);
  await service.close();
  const reopened = await serve(new Workbench(cfg), false, undefined, {
    workspace: pin.workspace,
    publish: () => ({}),
  });
  t.after(() => reopened.close());
  assert.equal(reopened.auth.resource.href, first.endpoint);
  assert.equal(reopened.auth.w.cfg.root, next.root);
});

test('workspace history persists across restarts, seeds existing profiles and skips removed folders', async (t) => {
  const { cfg, service, input, next, folder, request, storage } = await pair(t);
  const third = path.join(folder, 'third workspace');
  const fourth = path.join(folder, 'fourth workspace');
  fs.mkdirSync(third);
  fs.mkdirSync(fourth);
  const thirdChoice = await (await request('workspaces/pick', { root: third })).json();
  assert.ok((await request('workspaces', input)).ok);
  assert.ok(
    (
      await request('workspaces', {
        ...thirdChoice,
        source: next.projectId,
        expectedMode: 'review',
      })
    ).ok,
  );
  // Also seed a saved profile on disk to verify discovery after restart.
  fs.mkdirSync(path.join(storage, 'profiles'), { recursive: true });
  save(path.join(storage, 'profiles', 'seeded.json'), { root: fourth });
  await service.close();

  const adminPort = await port();
  const mcpPort = await port();
  const nextCfg = { ...cfg, adminPort, mcpPort, admin: `http://127.0.0.1:${adminPort}` };
  const restarted = await serve(new Workbench(nextCfg), false, undefined, { oneClick: true });
  t.after(() => restarted.close());
  const list = async () =>
    (
      await fetch(nextCfg.admin + '/api/workspaces', {
        headers: { 'x-orbit-admin': restarted.key },
      })
    ).json();
  const history = await list();
  assert.deepEqual(
    history.map((item) => item.root),
    [thirdChoice.root, next.root, fs.realpathSync.native(fourth)],
  );
  // Deleting a folder removes it cleanly from the list without error.
  fs.rmSync(fourth, { recursive: true, force: true });
  assert.deepEqual(
    (await list()).map((item) => item.root),
    [thirdChoice.root, next.root],
  );
});

test(
  'browser workspace picker confirms client access and keeps the same URL at 360px',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { cfg, service, next } = await pair(t);
    service.auth.localToken();
    const browser = await launch('auto');
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 670 } });
    page.setDefaultTimeout(5000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await page.goto(cfg.admin + '/#' + service.key);
    const input = page.getByLabel('工作区路径');
    const open = button('打开工作区');
    await button('切换工作区').click();
    assert.ok(await open.isDisabled());
    await input.fill(path.join(next.root, 'missing'));
    await page.getByText(/文件夹不存在或无法访问/).waitFor();
    assert.ok(await open.isDisabled());
    await input.fill(cfg.filename);
    await input.blur();
    await page.getByText('请选择目录。').waitFor();
    assert.ok(await open.isDisabled());
    const orbit = fs.realpathSync.native(base);
    await input.fill(`"${orbit}"`);
    await input.press('Enter');
    await page.locator('dialog strong').getByText(orbit, { exact: true }).waitFor();
    await page
      .locator('dialog')
      .getByText(/Orbit 安装目录/)
      .waitFor();
    assert.ok(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
    await button('取消').click();
    assert.equal(service.auth.w.cfg.root, cfg.root);
    for (const folder of [next, cfg]) {
      await button('切换工作区').click();
      if (folder === next) {
        await input.fill(next.root);
        await page.getByText('已找到文件夹').waitFor();
        assert.ok(await open.isEnabled());
        assert.equal(service.auth.w.cfg.root, cfg.root);
        await open.click();
      } else await page.locator('.workspace-choice').click();
      await page
        .locator('dialog')
        .getByText(/MCP 地址不变.*1 个有效授权/)
        .waitFor();
      assert.ok(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
      await button('打开工作区').click();
      await page.locator('#project').getByText(path.basename(folder.root), { exact: true }).waitFor();
      assert.equal(page.url(), cfg.admin + '/');
      await button('连接客户端').click();
      assert.equal(await page.locator('.endpoint code').innerText(), service.auth.resource.href);
    }
  },
);
