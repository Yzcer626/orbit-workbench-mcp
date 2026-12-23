import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixture } from './fixture.mjs';
import { Workbench } from '../src/workbench.mjs';
import { serve } from '../src/http.mjs';
import { launch } from '../src/browser.mjs';
import { pinnedProfile } from '../src/startup.mjs';
import { readEndpoint } from '../src/endpoint.mjs';
import { save } from '../src/common.mjs';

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

test('one live MCP connection follows the server workspace in both directions', async (t) => {
  const { cfg, service, input, next, request, w, write, storage } = await pair(t);
  assert.equal((await fetch(cfg.admin + '/api/workspaces')).status, 401);
  assert.equal((await fetch(cfg.issuer + '/api/workspaces')).status, 404);
  assert.equal((await request('workspaces/pick', { root: '../unsafe' })).status, 400);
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
    for (const folder of [next, cfg]) {
      await button('切换工作区').click();
      if (folder === next) {
        await page.locator('dialog input').fill(next.root);
        await button('打开工作区').click();
      } else await page.locator('.workspace-choice').click();
      await page
        .locator('dialog')
        .getByText(/MCP 地址不变.*1 个有效授权/)
        .waitFor();
      assert.ok(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth));
      await button('打开工作区').click();
      await page.locator('#project').getByText(path.basename(folder.root), { exact: true }).waitFor();
      assert.equal(page.url(), cfg.admin + '/');
      await page.locator('[data-tab=connect]').click();
      assert.equal(await page.locator('.endpoint code').innerText(), service.auth.resource.href);
    }
  },
);
