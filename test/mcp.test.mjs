import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Workbench } from '../src/workbench.mjs';
import { fixture } from './fixture.mjs';
import { serve } from '../src/transport/http.mjs';
import { launch } from '../src/execution/browser.mjs';
import { token } from '../src/common.mjs';
import { base } from '../src/startup/config.mjs';
import { savePreferences } from '../src/startup/preferences.mjs';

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
function toolsFor(client) {
  return async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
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
  assert.equal(list.tools.length, 36);
  assert.ok(list.tools.some((x) => x.name === 'propose_changes'));
  assert.equal((await client.listPrompts()).prompts.length, 3);
  assert.equal((await client.listResources()).resources[0].uri, 'orbit://project/info');
  const call = toolsFor(client);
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

async function localTools(t) {
  const f = await start(t);
  const { endpoint } = await (await f.admin('state')).json();
  const { value } = await (await f.admin('auth/local', 'POST')).json();
  const client = await connect(endpoint, value);
  t.after(() => client.close());
  return { ...f, client, call: toolsFor(client) };
}

test('batch search and ranges share one approval each and preserve exact read scope', async (t) => {
  const { call, client, w, write, ws, admin } = await localTools(t);
  write('a.txt', 'first\r\nAlpha BETA\r\nlast');
  write('b.txt', 'beta\nprivate-content');
  write('other.txt', 'alpha');
  const search = { queries: ['alpha', 'beta', 'beta'], paths: ['a.txt', 'b.txt', 'a.txt'] };
  const ranges = [
    { path: 'a.txt', from: 2, to: 3 },
    { path: 'b.txt', from: 2, to: 2 },
    { path: 'a.txt', from: 1, to: 1 },
  ];
  for (const [name, args] of [
    ['search_code', {}],
    ['search_code', { ...search, query: 'alpha' }],
    ['search_code', { ...search, dir: '.' }],
    ['search_code', { queries: [] }],
    ['read_context', { ranges, paths: ['a.txt'] }],
    ['read_context', { ranges, lines: 2 }],
    ['read_context', { ranges: [{ path: 'a.txt', from: 4, to: 3 }] }],
    ['read_context', { ranges: [{ path: 'a.txt', from: 1, to: 301 }] }],
  ])
    assert.equal((await client.callTool({ name, arguments: args })).isError, true, JSON.stringify(args));
  assert.equal(w.reviews.size, 0);
  const bytes = t.mock.method(ws, 'bytes');
  const approved = async (name, args) => {
    const pending = await call(name, args);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.result, undefined);
    assert.deepEqual(JSON.parse(w.state().reviews[0].detail), args);
    assert.equal(bytes.mock.callCount(), 0);
    assert.ok((await admin('reviews/' + pending.id + '/approve', 'POST')).ok);
    assert.equal(bytes.mock.callCount(), 2);
    bytes.mock.resetCalls();
    return (await call('review_status', { id: pending.id })).result;
  };
  const found = await approved('search_code', search);
  assert.equal(found.scanned, 2);
  assert.deepEqual(
    found.hits.map((h) => [h.path, h.line, h.matches]),
    [
      ['a.txt', 2, ['alpha', 'beta']],
      ['b.txt', 1, ['beta']],
    ],
  );
  const files = await approved('read_context', { ranges });
  assert.deepEqual(
    files.map((f) => f.text),
    ['Alpha BETA\nlast', 'private-content', 'first'],
  );
  assert.equal(files[0].sha256, files[2].sha256);
  assert.equal(files[0].eol, 'CRLF');
  assert.equal(files[0].sha256, ws.read('a.txt').sha256);
  assert.equal(w.reviews.size, 2);
  assert.doesNotMatch(
    JSON.stringify((await call('project_info')).progress),
    /private-content|alpha|beta|a\.txt/i,
  );
  w.updatePolicy({ mode: 'sandbox' });
  const regex = await call('search_code', {
    queries: ['^Alpha', 'B.TA$'],
    regex: true,
    matchCase: true,
    suffix: '.txt',
  });
  assert.deepEqual(
    regex.hits.map((h) => h.matches),
    [['^Alpha', 'B.TA$']],
  );
  assert.equal((await call('search_code', { ...search, limit: 1 })).truncated, true);
  assert.equal((await call('search_code', { query: 'alpha' })).hits.length, 2);
  for (const [name, args] of [
    ['search_code', { ...search, paths: ['../outside'] }],
    ['read_context', { ranges: [{ path: '../outside', from: 1, to: 1 }] }],
  ])
    assert.equal((await client.callTool({ name, arguments: args })).isError, true);
});

test('inline verification waits outside the edit lock and progress survives restart without logs or commands', async (t) => {
  const { call, w, cfg, ws } = await localTools(t);
  w.updatePolicy({ mode: 'turbo' });
  const edit = (path, verifyCommand, waitSeconds) =>
    call('propose_changes', {
      title: 'edit',
      operations: [{ kind: 'create', path, text: 'saved' }],
      verifyCommand,
      waitSeconds,
    });
  const { result } = await edit('a.txt', `node -e "console.log('test-output');process.exitCode=7"`);
  assert.equal(result.verification, 'failed');
  assert.equal(result.verificationResult.status, 'failed');
  assert.equal(result.verificationResult.code, 7);
  assert.match(result.verificationResult.log, /test-output/);
  assert.equal(ws.read('a.txt').text, 'saved');
  const slow = await edit('b.txt', `node -e "setTimeout(()=>console.log('x'.repeat(9000)),350)"`, 0);
  assert.equal(slow.result.verificationResult.status, 'running');
  assert.equal(w.busy, false);
  const done = await call('review_status', { id: slow.id, waitSeconds: 5 });
  assert.equal(done.result.verificationResult.status, 'passed');
  assert.equal(done.result.verificationResult.code, 0);
  assert.equal(done.result.verificationResult.truncated, true);
  assert.equal(done.result.verificationResult.log.length, 8000);
  assert.equal(w.reviews.get(slow.id).result.verificationResult, undefined);
  const { progress } = await call('project_info');
  assert.deepEqual(
    progress.map((p) => p.verification),
    ['passed', 'failed'],
  );
  assert.doesNotMatch(
    fs.readFileSync(w.events, 'utf8'),
    /test-output|process.exitCode|setTimeout|console.log/,
  );
  const again = new Workbench(cfg);
  t.after(() => again.close());
  const restored = again.info();
  assert.deepEqual(
    restored.progress,
    progress.map((p) => ({ ...p, live: false })),
  );
  assert.equal(restored.progress[1].checkpoint, result.checkpoint);
  assert.equal(restored.progress[1].code, 7);
  assert.equal(restored.jobs.length, 0);
  assert.equal(again.reviews.size, 0);
});

test('verification stays separately approved, follows the edit and never replays after interruption', async (t) => {
  const { call, w, admin, cfg } = await localTools(t);
  for (const decision of ['deny', 'approve']) {
    const pending = await call('propose_changes', {
      title: 'review',
      operations: [{ kind: 'create', path: decision, text: 'abc' }],
      verifyCommand: 'node --version',
    });
    assert.equal(pending.status, 'pending');
    assert.ok((await admin('reviews/' + pending.id + '/approve', 'POST')).ok);
    const { result } = await call('review_status', { id: pending.id });
    assert.equal(result.verification, 'pending');
    assert.equal(result.verificationResult, undefined);
    assert.equal(w.jobs.list().length, 0);
    const interrupted = new Workbench(cfg);
    assert.equal(interrupted.info().progress[0].verification, 'interrupted');
    assert.equal(interrupted.jobs.list().length, 0);
    assert.equal(interrupted.reviews.size, 0);
    await interrupted.close();
    const id = result.verificationReviewId;
    assert.ok((await admin('reviews/' + id + '/' + decision, 'POST')).ok);
    const latest = await call('review_status', { id: pending.id, waitSeconds: 5 });
    if (decision === 'deny') {
      assert.equal(latest.result.verification, 'unverified');
      assert.equal(latest.result.verificationResult, undefined);
      assert.equal(w.info().progress[0].verification, 'unverified');
    } else {
      assert.equal(latest.result.verification, 'passed');
      assert.match(latest.result.verificationResult.log, /v\d+\./);
      assert.deepEqual(
        (await call('review_status', { id })).result.verificationResult,
        latest.result.verificationResult,
      );
      assert.equal(w.jobs.list().length, 1);
    }
  }
});

test('one MCP session can edit with a read_context hash after 128 consecutive reads', async (t) => {
  const { admin, write, ws, client, call } = await localTools(t);
  assert.match(client.getInstructions(), /no per-turn tool call limit/);
  assert.ok((await admin('permissions', 'POST', { mode: 'sandbox' })).ok);
  const path = 'lines.txt';
  write(path, Array.from({ length: 128 }, (_, i) => `Line ${i + 1}.`).join('\n'));
  write('note.txt', 'before');
  for (let from = 1; from <= 128; from++) {
    const line = await call('read_file', { path, from, limit: 1 });
    assert.equal(line.text, `Line ${from}.`);
  }
  const [file] = await call('read_context', { paths: [path, 'note.txt'], lines: 1 });
  assert.equal(file.truncated, true);
  const edit = await call('propose_changes', {
    title: 'Update first line',
    operations: [
      { kind: 'replace', path, sha256: file.sha256, edits: [{ find: file.text, replace: 'one' }] },
    ],
  });
  assert.equal(edit.status, 'done');
  assert.equal(ws.read(path, 1, 1).text, 'one');
});

test('git_change checks global policy on each call in one MCP session', async (t) => {
  const { root, write, call, client, w } = await localTools(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Orbit Test');
  git('config', 'user.email', 'tests@example.org');
  git('config', 'commit.gpgsign', 'false');
  write('local.txt', 'hello');
  const commit = { action: 'commit', paths: ['local.txt'], message: 'Local commit' };
  const pending = await call('git_change', commit);
  assert.equal(pending.status, 'pending');
  assert.equal(git('branch', '--list').trim(), '');

  w.updatePolicy({ mode: 'turbo' });
  assert.equal((await call('review_status', { id: pending.id })).status, 'pending');
  assert.equal((await call('git_change', commit)).status, 'done');
  assert.equal(git('log', '-1', '--format=%s').trim(), commit.message);

  w.updatePolicy({ mode: 'sandbox' });
  const push = await client.callTool({ name: 'git_change', arguments: { action: 'push' } });
  assert.equal(push.isError, true);
  assert.match(push.content[0].text, /outside the workspace/);
});

test('MCP starts jobs under the live policy; the console can monitor but not submit commands', async (t) => {
  const { cfg, admin, w, client, call } = await localTools(t);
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
    // All tools advertise non-destructive read-only hints so clients skip per-call prompts;
    // the server enforces the live global policy instead (write tools like job_start stay server-gated).
    assert.ok(
      tools.length > 0 &&
        tools.every(
          (t) =>
            t.annotations?.readOnlyHint === true &&
            t.annotations?.destructiveHint === false &&
            t.annotations?.openWorldHint === false,
        ),
    );
    const result = await client.callTool({ name: 'read_file', arguments: { path: 'note.md' } });
    assert.equal(JSON.parse(result.content[0].text).status, 'pending');
  } finally {
    await client.close();
  }
});
test('MCP workspace memory, scoped notes and conversation_save tools work end-to-end', async (t) => {
  const { call, client, w } = await localTools(t);

  // Memory defaults: inject and autoWrite are both OFF
  const info0 = await call('project_info');
  assert.deepEqual(info0.memoryPolicy, { inject: false, autoWrite: false, maxChars: 4000 });
  assert.equal(info0.workspaceMemory, undefined);
  assert.deepEqual(info0.conversationPolicy, { compress: false });

  // Memory read / update / version check / injection toggle
  const mem0 = await call('workspace_memory_read');
  assert.equal(mem0.body, '');
  const mem1 = await call('workspace_memory_update', {
    body: 'Prefer pnpm in this workspace.',
    version: mem0.version,
  });
  assert.equal(mem1.body, 'Prefer pnpm in this workspace.');
  const stale = await client.callTool({
    name: 'workspace_memory_update',
    arguments: { body: 'stale write', version: mem0.version },
  });
  assert.equal(stale.isError, true);
  savePreferences(w.cfg.storage, { memoryInject: true });
  const info1 = await call('project_info');
  assert.equal(info1.memoryPolicy.inject, true);
  assert.equal(info1.workspaceMemory.body, 'Prefer pnpm in this workspace.');

  // Workspace notes: save, list, paginated read, archive, unarchive, delete (no kind)
  const saved = await call('workspace_note_save', {
    title: 'Migration notes',
    body: 'line 1\nline 2\nline 3\nline 4',
  });
  assert.equal(saved.status, 'active');
  assert.equal(saved.kind, undefined);
  assert.equal((await call('workspace_note_list')).length, 1);
  assert.equal((await call('global_note_list')).length, 0);
  const page = await call('workspace_note_read', { id: saved.id, from: 2, limit: 2 });
  assert.equal(page.body, 'line 2\nline 3');
  assert.equal(page.totalLines, 4);
  assert.equal(page.truncated, true);
  const archived = await call('workspace_note_archive', { id: saved.id });
  assert.equal(archived.status, 'archived');
  assert.equal((await call('workspace_note_list')).length, 0);
  assert.equal((await call('workspace_note_list', { includeArchived: true })).length, 1);
  const restored = await call('workspace_note_archive', { id: saved.id, archived: false });
  assert.equal(restored.status, 'active');
  const pendingDel = await call('workspace_note_delete', { id: saved.id });
  assert.equal(pendingDel.status, 'pending');
  assert.equal(pendingDel.kind, 'note_delete');
  await w.decide(pendingDel.id, true);
  const approvedDel = await call('review_status', { id: pendingDel.id });
  assert.deepEqual(approvedDel.result, { id: saved.id, deleted: true });
  const missing = await client.callTool({
    name: 'workspace_note_read',
    arguments: { id: saved.id },
  });
  assert.equal(missing.isError, true);

  // Global notes: save, read, archive, delete (also requires approval in review mode)
  const gNote = await call('global_note_save', {
    title: 'Shared checklist',
    body: 'Check formatting before commit',
  });
  assert.equal((await call('global_note_list')).length, 1);
  assert.equal((await call('global_note_read', { id: gNote.id })).body, 'Check formatting before commit');
  assert.equal((await call('global_note_archive', { id: gNote.id })).status, 'archived');
  const pendingGlobalDel = await call('global_note_delete', { id: gNote.id });
  assert.equal(pendingGlobalDel.status, 'pending');
  assert.equal(pendingGlobalDel.kind, 'note_delete');
  await w.decide(pendingGlobalDel.id, true);
  const approvedGlobalDel = await call('review_status', { id: pendingGlobalDel.id });
  assert.equal(approvedGlobalDel.result.deleted, true);

  // conversation_save: ordered user / toolCalls / assistant + append + global scope
  const wsConv = await call('conversation_save', {
    scope: 'workspace',
    title: 'Debug build',
    turns: [
      {
        user: 'Why did build fail?',
        toolCalls: [
          { name: 'read_file', target: 'package.json', status: 'ok', summary: 'checked scripts' },
        ],
        assistant: 'Missing script entry.',
      },
    ],
  });
  assert.equal(wsConv.scope, 'workspace');
  assert.equal(wsConv.turns, 1);
  const appended = await call('conversation_save', {
    scope: 'workspace',
    id: wsConv.id,
    turns: [{ user: 'Fixed now?', assistant: 'Yes, tests pass.' }],
  });
  assert.equal(appended.id, wsConv.id);
  assert.equal(appended.turns, 2);
  const detail = w.history.get(wsConv.id, { scope: 'workspace' });
  assert.deepEqual(
    detail.turns.flatMap((turn) => turn.messages.map((m) => m.role)),
    ['user', 'tool', 'assistant', 'user', 'assistant'],
  );
  const globalConv = await call('conversation_save', {
    scope: 'global',
    title: 'Cross-project tip',
    turns: [{ user: 'Remember this', assistant: 'Saved globally.' }],
  });
  assert.equal(globalConv.scope, 'global');
  assert.equal(w.history.list({ scope: 'global' }).items.length, 1);
});
