import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture } from './fixture.mjs';
import { serve } from '../src/http.mjs';
import { token } from '../src/common.mjs';
import { base } from '../src/config.mjs';

const newClient = () => new Client({ name: 'orbit-test', version: '1.0.0' });
async function start(t, opts) {
  const f = await fixture(t, opts);
  const service = await serve(f.w);
  t.after(() => service.close());
  const admin = (url, method = 'GET') =>
    fetch(f.cfg.admin + '/api/' + url, { method, headers: { 'x-orbit-admin': service.key } });
  return { ...f, admin, service };
}
async function connect(url, value) {
  const client = newClient();
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', url), {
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
  assert.equal((await fetch(cfg.issuer + '/mcp', { method: 'POST' })).status, 401);
  const { value } = await (await admin('auth/local', 'POST')).json();
  const client = await connect(cfg.issuer, value);
  t.after(() => client.close());
  const list = await client.listTools();
  assert.equal(list.tools.length, 24);
  assert.ok(list.tools.some((x) => x.name === 'propose_changes'));
  assert.equal((await client.listPrompts()).prompts.length, 3);
  assert.equal((await client.listResources()).resources[0].uri, 'orbit://project/info');
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  assert.equal((await call('project_info')).readOnly, false);
  const file = await call('read_file', { path: 'hello.txt' });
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
  assert.equal(
    (await fetch(cfg.issuer + '/mcp', { headers: { Authorization: `Bearer ${value}` } })).status,
    401,
  );
});
test('OAuth metadata, registration, one-time operator pairing, PKCE, refresh and revocation with SDK client', async (t) => {
  const { cfg, admin } = await start(t);
  const endpoint = cfg.issuer;
  const metadata = await (await fetch(endpoint + '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(metadata.resource, endpoint + '/mcp');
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
  const page = await fetch(auth.authorization_endpoint + '?' + query, { redirect: 'manual' });
  assert.equal(page.status, 200);
  const form = await page.text();
  const nonce = form.match(/name="nonce" value="([\w-]+)"/)[1];
  const { value } = await (await admin('auth/pair', 'POST')).json();
  const response = await fetch(endpoint + '/consent', {
    method: 'POST',
    headers: { Origin: endpoint },
    body: new URLSearchParams({ nonce, pair: value }),
    redirect: 'manual',
  });
  assert.equal(response.status, 303);
  const callback = new URL(response.headers.get('location'));
  assert.equal(callback.searchParams.get('state'), 'test-flow');
  const exchange = (body) =>
    fetch(auth.token_endpoint, { method: 'POST', body: new URLSearchParams({ client_id, ...body }) });
  const result = await exchange({
    grant_type: 'authorization_code',
    code_verifier: verifier,
    code: callback.searchParams.get('code'),
    redirect_uri,
    resource: metadata.resource,
  });
  assert.equal(result.status, 200);
  const grant = await result.json();
  const refreshed = await exchange({ grant_type: 'refresh_token', refresh_token: grant.refresh_token });
  assert.equal(refreshed.status, 200);
  const access = (await refreshed.json()).access_token;
  const client = await connect(endpoint, access);
  assert.ok((await client.listTools()).tools.length >= 20);
  await client.close();
  const revoked = await fetch(auth.revocation_endpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id, token: grant.refresh_token }),
  });
  assert.equal(revoked.status, 200);
  assert.equal(
    (await fetch(endpoint + '/mcp', { headers: { Authorization: `Bearer ${access}` } })).status,
    401,
  );
});
test('remote origin metadata advertises HTTPS and never issues a local bearer from the console', async (t) => {
  const { cfg, admin } = await start(t, { publicOrigin: 'https://orbit.example.org', readOnly: true });
  const metadata = await (
    await fetch(`http://127.0.0.1:${cfg.mcpPort}/.well-known/oauth-protected-resource/mcp`)
  ).json();
  assert.equal(metadata.resource, 'https://orbit.example.org/mcp');
  assert.equal((await admin('auth/local', 'POST')).status, 400);
});
test('stdio SDK transport with external read-only profile', async (t) => {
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
    assert.ok(!tools.some((t) => t.name === 'job_start'));
    assert.ok(tools.every((t) => t.annotations.readOnlyHint));
    const result = await client.callTool({ name: 'read_file', arguments: { path: 'note.md' } });
    assert.equal(JSON.parse(result.content[0].text).text, 'hello');
  } finally {
    await client.close();
  }
});
