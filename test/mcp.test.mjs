import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture } from './fixture.mjs';
import { serve } from '../src/transport/http.mjs';
import { launch } from '../src/execution/browser.mjs';
import { token } from '../src/common.mjs';
import { base } from '../src/startup/config.mjs';

const newClient = () => new Client({ name: 'orbit-test', version: '1.0.0' });
async function start(t, opts) {
  const f = await fixture(t, opts);
  const service = await serve(f.w);
  t.after(() => service.close());
  const admin = (url, method = 'GET', data) =>
    fetch(f.cfg.admin + '/api/' + url, {
      method,
      headers: { 'x-orbit-admin': service.key, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });
  return { ...f, admin, service };
}
async function connect(url, value) {
  const client = newClient();
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: `Bearer ${value}` } },
    }),
  );
  return client;
}
test('Streamable HTTP client → review → local approval → file → restore, prompts and resources', async (t) => {
  const { cfg, ws, admin, write } = await start(t);
  write('hello.txt', 'world');
  assert.equal((await fetch(cfg.admin + '/api/state')).status, 401);
  assert.equal((await fetch(cfg.issuer + '/api/state')).status, 404);
  const { endpoint } = await (await admin('state')).json();
  assert.equal((await fetch(cfg.issuer + '/mcp', { method: 'POST' })).status, 404);
  assert.equal((await fetch(endpoint, { method: 'POST' })).status, 401);
  const { value } = await (await admin('auth/local', 'POST')).json();
  const client = await connect(endpoint, value);
  t.after(() => client.close());
  const list = await client.listTools();
  assert.equal(list.tools.length, 25);
  assert.ok(list.tools.some((x) => x.name === 'propose_changes'));
  assert.equal((await client.listPrompts()).prompts.length, 3);
  assert.equal((await client.listResources()).resources[0].uri, 'orbit://project/info');
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await call('project_info')).readOnly, undefined);
  const read = await call('read_file', { path: 'hello.txt' });
  assert.equal(read.status, 'pending');
  assert.ok(!JSON.stringify(read).includes('world'));
  assert.equal((await admin(`reviews/${read.id}/approve`, 'POST')).status, 200);
  const file = (await call('review_status', { id: read.id })).result;
  assert.equal(file.text, 'world');
  const review = await call('propose_changes', {
    title: '测试 / edit',
    operations: [{ kind: 'write', path: file.path, sha256: file.sha256, text: 'Orbit' }],
  });
  assert.equal(review.status, 'pending');
  assert.equal(ws.read(file.path).text, 'world');
  assert.equal((await (await admin('state')).json()).reviews[0].title, '测试 / edit');
  const decide = (id) => admin('reviews/' + id + '/approve', 'POST');
  assert.equal((await decide(review.id)).status, 200);
  assert.equal(ws.read(file.path).text, 'Orbit');
  const { result } = await call('review_status', { id: review.id });
  const undo = await call('checkpoint_restore', { id: result.checkpoint });
  await decide(undo.id);
  assert.equal(ws.read(file.path).text, 'world');
  await admin('auth/reset', 'POST');
  assert.equal((await fetch(endpoint, { headers: { Authorization: `Bearer ${value}` } })).status, 401);
});
test('MCP starts jobs under the live policy; the console can monitor but not submit commands', async (t) => {
  const { cfg, admin, w } = await start(t);
  const { endpoint } = await (await admin('state')).json();
  const { value } = await (await admin('auth/local', 'POST')).json();
  const client = await connect(endpoint, value);
  t.after(() => client.close());
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const info = await call('project_info');
  assert.equal(info.permissions.mode, 'review');
  assert.equal(info.recipes, undefined);
  assert.equal(info.shell, process.platform === 'win32' ? 'cmd.exe' : '/bin/sh');
  const command = 'node --version';
  assert.equal((await client.callTool({ name: 'job_start', arguments: { name: 'test' } })).isError, true);
  assert.equal(
    (await client.callTool({ name: 'job_start', arguments: { command, mode: 'turbo' } })).isError,
    true,
  );
  assert.equal((await admin('recipes/test', 'POST')).status, 404);
  assert.equal((await admin('jobs', 'POST', { command, approved: true })).status, 404);
  assert.equal((await fetch(cfg.issuer + '/api/permissions', { method: 'POST' })).status, 404);
  assert.equal((await fetch(cfg.admin + '/api/permissions', { method: 'POST' })).status, 401);
  const review = await call('job_start', { command });
  assert.equal(review.status, 'pending');
  assert.equal(w.jobs.list().length, 0);
  assert.equal((await admin(`reviews/${review.id}/approve`, 'POST')).status, 200);
  const { result } = await call('review_status', { id: review.id });
  const logs = await call('job_logs', { id: result.jobId, waitSeconds: 5 });
  assert.equal(logs.code, 0);
  assert.match(logs.log, /v\d+\./);
  assert.equal((await admin('permissions', 'POST', { scope: 'global', mode: 'turbo' })).status, 200);
  assert.equal((await call('project_info')).permissions.mode, 'turbo');
  assert.equal((await admin('jobs', 'POST', { command })).status, 404);
  const turbo = await call('job_start', { command: 'node -e "console.log(40 + 2)"', timeoutSec: 5 });
  assert.equal(turbo.status, 'done');
  assert.match((await call('job_logs', { id: turbo.result.jobId, waitSeconds: 5 })).log, /42/);
  const local = await (await admin(`jobs/${turbo.result.jobId}`)).json();
  assert.equal(local.status, 'passed');
  assert.match(local.log, /42/);
  assert.equal(w.reviews.size, 1);
  assert.equal((await admin('permissions', 'POST', { scope: 'global', mode: 'review' })).status, 200);
  const pending = await call('job_start', { command });
  assert.equal(pending.status, 'pending');
  await admin(`reviews/${pending.id}/deny`, 'POST');
  assert.equal(w.jobs.list().length, 2);
});

async function authorization(endpoint, admin) {
  assert.ok((await admin('auth/oauth', 'POST', { oauthEnabled: true })).ok);
  const resource = new URL((await (await admin('state')).json()).endpoint);
  const metadata = await (
    await fetch(endpoint + '/.well-known/oauth-protected-resource' + resource.pathname)
  ).json();
  assert.equal(metadata.resource, resource.href);
  const auth = await (await fetch(endpoint + '/.well-known/oauth-authorization-server')).json();
  const redirect_uri = 'https://oauth-redirect.googleusercontent.com/r/orbit-test';
  const reg = await fetch(auth.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Orbit QA',
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  assert.equal(reg.status, 201);
  const { client_id } = await reg.json();
  const verifier = token();
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri,
    resource: metadata.resource,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'test-flow',
    scope: 'mcp',
  });
  return { metadata, auth, redirect_uri, client_id, verifier, query };
}

test(
  'native browser form keeps the correct origin and reaches a third origin through the callback',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { cfg, admin, service } = await start(t, { readOnly: true });
    const { auth, query, redirect_uri } = await authorization(cfg.issuer, admin);
    const local = async (handler) => {
      const server = createServer(handler);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => server.close());
      return 'http://127.0.0.1:' + server.address().port;
    };
    const end = await local((_req, res) => res.end('Returned'));
    const calls = [];
    const callback = await local((req, res) => {
      const params = new URL(req.url, callback).searchParams;
      calls.push({
        method: req.method,
        referer: req.headers.referer,
        state: params.get('state'),
        hasCode: !!params.get('code'),
      });
      res.writeHead(302, { location: end + '/done' }).end();
    });
    // Replace the validated target before any browser response. The browser follows
    // the full chain with its real CSP and headers; nothing is ever sent to Google.
    const consent = service.auth.consent.bind(service.auth);
    let destination;
    t.mock.method(service.auth, 'consent', (...args) => {
      const result = consent(...args);
      const url = new URL(result.location);
      destination = url.origin + url.pathname;
      return { ...result, location: callback + url.pathname + url.search };
    });
    const browser = await launch('auto');
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(7000);
    await page.goto(auth.authorization_endpoint + '?' + query);
    const { value } = await (await admin('auth/pair', 'POST')).json();
    await page.locator('input[name=pair]').fill(value);
    const response = page.waitForResponse(cfg.issuer + '/consent');
    await page.locator('form button').click();
    const submission = await response;
    assert.equal(submission.status(), 200);
    assert.equal(await submission.request().headerValue('origin'), cfg.issuer);
    assert.equal(await submission.request().headerValue('referer'), cfg.issuer + '/');
    assert.equal(await submission.headerValue('referrer-policy'), 'no-referrer');
    assert.equal(destination, redirect_uri);
    await page.waitForURL(end + '/done');
    assert.deepEqual(calls, [{ method: 'GET', referer: undefined, state: 'test-flow', hasCode: true }]);
  },
);

test('HTML return uses only the registered callback, preserves state and rejects resubmission', async (t) => {
  const { cfg, admin } = await start(t, { readOnly: true });
  const { auth, query, redirect_uri } = await authorization(cfg.issuer, admin);
  const state = 'link & quotes " <> ;#%';
  query.set('state', state);
  const page = await fetch(auth.authorization_endpoint + '?' + query);
  assert.match(page.headers.get('content-security-policy'), /form-action 'self'$/);
  const nonce = (await page.text()).match(/name="nonce" value="([\w-]+)"/)[1];
  const { value } = await (await admin('auth/pair', 'POST')).json();
  const submit = () =>
    fetch(cfg.issuer + '/consent', {
      method: 'POST',
      headers: { origin: cfg.issuer, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      body: new URLSearchParams({ nonce, pair: value, redirect_uri: 'https://invalid.example.org/' }),
      redirect: 'manual',
    });
  const response = await submit();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('location'), null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*form-action 'none'/);
  const html = await response.text();
  assert.doesNotMatch(html, /<script|<form|invalid\.example/);
  assert.ok(!html.includes(value) && !html.includes(nonce));
  const link = html.match(/<a rel="noreferrer" href="([^"]+)"/)[1];
  assert.ok(html.includes('content="0;url=' + link + '"'));
  const target = new URL(link.replaceAll('&#38;', '&'));
  assert.equal(target.origin + target.pathname, redirect_uri);
  assert.equal(target.searchParams.get('state'), state);
  assert.ok(target.searchParams.get('code'));
  const replay = await submit();
  assert.equal(replay.status, 403);
  assert.equal(replay.headers.has('location'), false);
  const text = await replay.text();
  assert.match(text, /不要刷新或重复提交/);
  assert.ok(!text.includes(target.searchParams.get('code')));
});

test('OAuth metadata, registration, one-time operator pairing, PKCE, refresh and revocation with SDK client', async (t) => {
  const { cfg, admin, service } = await start(t);
  const endpoint = cfg.issuer;
  const { metadata, auth, redirect_uri, client_id, verifier, query } = await authorization(endpoint, admin);
  const page = await fetch(auth.authorization_endpoint + '?' + query, { redirect: 'manual' });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin');
  const form = await page.text();
  assert.match(form, /<html lang="zh-CN">/);
  assert.match(form, /授权并返回 Gemini/);
  assert.doesNotMatch(form, /READ ONLY|LOCAL PERMISSIONS|Turbo/);
  const saved = await fetch(cfg.admin + '/api/preferences', {
    method: 'POST',
    headers: { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ locale: 'en' }),
  });
  assert.ok(saved.ok);
  const english = await (
    await fetch(auth.authorization_endpoint + '?' + query, { redirect: 'manual' })
  ).text();
  assert.match(english, /<html lang="en">/);
  assert.match(english, /Authorize and return to Gemini/);
  assert.doesNotMatch(english, /\p{Script=Han}/u);
  const nonce = form.match(/name="nonce" value="([\w-]+)"/)[1];
  const { value } = await (await admin('auth/pair', 'POST')).json();
  for (const origin of [undefined, 'null', 'https://gemini.google.com', 'https://other.example.org']) {
    const denied = await fetch(endpoint + '/consent', {
      method: 'POST',
      headers: origin ? { origin } : {},
      body: new URLSearchParams({ nonce, pair: value }),
      redirect: 'manual',
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.has('location'), false);
  }
  const response = await fetch(endpoint + '/consent', {
    method: 'POST',
    headers: { Origin: endpoint },
    body: new URLSearchParams({ nonce, pair: value }),
    redirect: 'manual',
  });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  const callback = new URL(response.headers.get('location'));
  assert.equal(callback.searchParams.get('state'), 'test-flow');
  const exchange = (body) =>
    fetch(auth.token_endpoint, { method: 'POST', body: new URLSearchParams({ client_id, ...body }) });
  const exchangeCode = () =>
    exchange({
      grant_type: 'authorization_code',
      code_verifier: verifier,
      code: callback.searchParams.get('code'),
      redirect_uri,
      resource: metadata.resource,
    });
  assert.ok((await admin('auth/oauth', 'POST', { oauthEnabled: false })).ok);
  assert.equal((await exchangeCode()).status, 404);
  assert.ok((await admin('auth/oauth', 'POST', { oauthEnabled: true })).ok);
  const result = await exchangeCode();
  assert.equal(result.status, 200);
  const grant = await result.json();
  assert.ok((await admin('auth/oauth', 'POST', { oauthEnabled: false })).ok);
  const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: grant.refresh_token });
  assert.equal(refreshed.status, 200);
  const access = (await refreshed.json()).access_token;
  const client = await connect(metadata.resource, access);
  assert.ok((await client.listTools()).tools.length >= 20);
  await client.close();
  const revoked = await fetch(auth.revocation_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id, token: grant.refresh_token }),
  });
  assert.equal(revoked.status, 200);
  assert.equal(
    (await fetch(metadata.resource, { headers: { Authorization: `Bearer ${access}` } })).status,
    401,
  );
});
test('remote origin metadata advertises HTTPS and never issues a local bearer from the console', async (t) => {
  const { cfg, admin } = await start(t, { publicOrigin: 'https://orbit.example.org', readOnly: true });
  const { endpoint } = await (await admin('state')).json();
  const metadata = await (
    await fetch(
      `http://127.0.0.1:${cfg.mcpPort}/.well-known/oauth-protected-resource${new URL(endpoint).pathname}`,
    )
  ).json();
  assert.equal(metadata.resource, endpoint);
  assert.equal(new URL(endpoint).origin, cfg.issuer);
  assert.equal((await admin('auth/local', 'POST')).status, 400);
});
test('stdio: retired read-only profile exposes write tools but requires approval even for reads', async (t) => {
  const { raw, folder, write, storage } = await fixture(t, { readOnly: true });
  const file = path.join(folder, 'profile.json');
  fs.writeFileSync(file, JSON.stringify(raw));
  write('note.md', 'hello');
  const client = newClient();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(base, 'src', 'cli.mjs'), 'stdio', '--config', file],
    env: { ORBIT_HOME: storage },
  });
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === 'job_start' && !t.annotations.readOnlyHint));
    const result = await client.callTool({ name: 'read_file', arguments: { path: 'note.md' } });
    assert.equal(JSON.parse(result.content[0].text).status, 'pending');
  } finally {
    await client.close();
  }
});
