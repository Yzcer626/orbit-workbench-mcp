import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fixture } from './fixture.mjs';
import { load, save } from '../src/common.mjs';
import { configure } from '../src/config.mjs';
import { serve } from '../src/http.mjs';
import { Workbench } from '../src/workbench.mjs';
import { endpointFile, readEndpoint } from '../src/endpoint.mjs';
import { funnelProfile, startFunnel } from '../src/funnel.mjs';

test('per-project seed, tray URL and live sign-in setting survive restart independently of grants', async (t) => {
  const { w, cfg } = await fixture(t);
  const request = (url, options = {}) =>
    fetch(url, { ...options, headers: { ...options.headers, connection: 'close' } });
  const credentials = path.join(cfg.state, 'credentials.json');
  save(credentials, { existing: 'preserved' });
  save(endpointFile(cfg), { mcpPath: '/obsolete' });
  const service = await serve(w);
  t.after(() => service.close());
  const { mcp_path_seed, existing } = load(credentials);
  assert.equal(existing, 'preserved');
  assert.match(mcp_path_seed, /^[a-f0-9]{64}$/);
  const key = createHmac('sha256', mcp_path_seed)
    .update('gemini-local-mcp-endpoint-v1')
    .digest('base64url')
    .slice(0, 32);
  const mcpPath = `/${key}/mcp`;
  const endpoint = cfg.issuer + mcpPath;
  assert.deepEqual(readEndpoint(cfg), { mcpPath, endpoint, oauthEnabled: false });
  const admin = cfg.admin + '/api/auth/oauth';
  const headers = { 'x-orbit-admin': service.key, 'content-type': 'application/json' };
  const set = (oauthEnabled) =>
    request(admin, { method: 'POST', headers, body: JSON.stringify({ oauthEnabled }) });
  const state = await (await request(cfg.admin + '/api/state', { headers })).json();
  assert.equal(state.oauthEnabled, false);
  assert.equal(state.endpoint, endpoint);
  assert.ok(!JSON.stringify(state).includes(mcp_path_seed));
  assert.equal((await request(admin, { method: 'POST' })).status, 401);
  assert.equal((await set('true')).status, 400);
  const loginClosed = async () => {
    for (const route of ['/authorize', '/login', '/register', '/consent', '/token']) {
      const method = route === '/authorize' ? 'GET' : 'POST';
      assert.equal((await request(cfg.issuer + route, { method })).status, 404, route);
    }
  };
  await loginClosed();
  const local = service.auth.localToken();
  const bearer = { headers: { authorization: 'Bearer ' + local.value } };
  assert.equal((await request(cfg.issuer + '/mcp', bearer)).status, 404);
  assert.equal((await request(cfg.issuer + '/.well-known/oauth-protected-resource')).status, 404);
  assert.equal((await request(endpoint, bearer)).status, 405);
  assert.ok((await set(true)).ok);
  assert.equal((await request(cfg.issuer + '/authorize')).status, 400);
  assert.equal(readEndpoint(cfg).oauthEnabled, true);
  save(endpointFile(cfg), { ...readEndpoint(cfg), oauthEnabled: false });
  await loginClosed();
  assert.equal(service.auth.status().authorized, 1);
  assert.ok((await set(true)).ok);
  await service.close();
  const restarted = await serve(new Workbench(cfg));
  t.after(() => restarted.close());
  assert.equal(load(credentials).mcp_path_seed, mcp_path_seed);
  assert.deepEqual(readEndpoint(cfg), { mcpPath, endpoint, oauthEnabled: true });
  assert.equal((await request(cfg.issuer + '/authorize')).status, 400);
});

test('Funnel is opt-in, resolves the ts.net origin and forwards only the active MCP port until shutdown', async (t) => {
  const { cfg, raw, storage } = await fixture(t);
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  const status = async (_cli, args) => {
    assert.deepEqual(args, ['status', '--json', '--peers=false']);
    return {
      stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'orbit.example.ts.net.' } }),
    };
  };
  assert.equal(await funnelProfile(cfg, false, assert.fail), cfg);
  await assert.rejects(
    funnelProfile(cfg, true, async () => {
      throw new Error('missing');
    }),
    /Tailscale CLI/,
  );
  const remote = await funnelProfile(cfg, true, status);
  assert.equal(remote.issuer, 'https://orbit.example.ts.net');
  const controller = new AbortController();
  const proxy = (announce) => (_cli, args) => {
    assert.deepEqual(args, ['funnel', '--https=443', `http://127.0.0.1:${cfg.mcpPort}`]);
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {
      proc.stdout.end();
      proc.stderr.end();
      proc.emit('close');
    };
    queueMicrotask(() => (announce ? proc.stdout.write(remote.issuer + '/\n') : proc.kill()));
    return proc;
  };
  await assert.rejects(startFunnel(remote, controller.signal, proxy(false)), /did not start/);
  assert.deepEqual(load(cfg.filename), raw);
  const launch = t.mock.fn(proxy(true));
  await startFunnel(remote, controller.signal, launch);
  const child = launch.mock.calls[0].result;
  const saved = configure(load(cfg.filename), storage, cfg.filename);
  assert.equal(saved.funnel, true);
  assert.deepEqual(await funnelProfile(saved, false, status), remote);
  const service = await serve(new Workbench(saved));
  t.after(() => service.close());
  const state = readEndpoint(saved);
  assert.equal(state.endpoint, remote.issuer + state.mcpPath);
  assert.equal(state.oauthEnabled, false);
  controller.abort();
  assert.ok(child.stdout.writableEnded);
});
