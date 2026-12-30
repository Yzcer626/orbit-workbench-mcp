import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixture } from './fixture.mjs';
import { serve } from '../src/transport/http.mjs';
import { Workbench } from '../src/workbench.mjs';
import { configure } from '../src/startup/config.mjs';
import { hash, token } from '../src/common.mjs';
import { readEndpoint } from '../src/transport/endpoint.mjs';

// All requests stay on loopback. Exercise the HTTPS issuer as metadata, not a real tunnel.
const remote = { readOnly: true, publicOrigin: 'https://orbit.example.org' };
const origin = (cfg) => `http://127.0.0.1:${cfg.mcpPort}`;
const file = (cfg) => path.join(cfg.state, 'grants.json');
async function run(t, cfg, oneClick = false) {
  const w = new Workbench(cfg);
  const service = await serve(w, false, undefined, { oneClick });
  t.after(() => service.close());
  const admin = async (route = 'state', data) => {
    const res = await fetch(cfg.admin + '/api/' + route, {
      headers: { connection: 'close', 'x-orbit-admin': service.key, 'content-type': 'application/json' },
      method: data ? 'POST' : 'GET',
      body: JSON.stringify(data),
    });
    assert.ok(res.ok);
    return res.json();
  };
  return { ...service, admin, w };
}
async function pair(cfg, admin, confidential = true, authMethod = null) {
  await admin('auth/oauth', { oauthEnabled: true });
  const url = origin(cfg),
    redirect_uri = 'https://oauth-redirect.googleusercontent.com/a/orbit-reconnect';
  const method = authMethod || (confidential ? 'client_secret_post' : 'none');
  const isConfidential = method !== 'none';
  const registered = await fetch(url + '/register', {
    method: 'POST',
    headers: { connection: 'close', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Not persisted',
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: method,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }),
  });
  assert.equal(registered.status, 201);
  const { client_id, client_secret, client_secret_expires_at, client_id_issued_at } =
    await registered.json();
  if (isConfidential) assert.equal(client_secret_expires_at - client_id_issued_at, 365 * 86400);
  else assert.equal(client_secret_expires_at, undefined);
  assert.equal(!!client_secret, isConfidential);
  const verifier = token(),
    resource = readEndpoint(cfg).endpoint;
  const query = new URLSearchParams({
    response_type: 'code',
    client_id,
    redirect_uri,
    resource,
    scope: 'mcp',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  const html = await (
    await fetch(url + '/authorize?' + query, { headers: { connection: 'close' } })
  ).text();
  assert.match(html, /重启后恢复/);
  assert.match(html, isConfidential ? /90 天.*365 天/ : /30 天/);
  const nonce = html.match(/name="nonce" value="([\w-]+)"/)[1];
  const { value } = await admin('auth/pair', {});
  const consent = await fetch(url + '/consent', {
    method: 'POST',
    headers: { origin: cfg.issuer, connection: 'close' },
    body: new URLSearchParams({ nonce, pair: value }),
    redirect: 'manual',
  });
  assert.equal(consent.status, 303);
  const code = new URL(consent.headers.get('location')).searchParams.get('code');
  const post = (route, body) => {
    if (method === 'client_secret_basic') {
      const basic = Buffer.from(
        `${encodeURIComponent(client_id)}:${encodeURIComponent(client_secret)}`,
      ).toString('base64');
      return fetch(url + '/' + route, {
        method: 'POST',
        headers: { connection: 'close', authorization: `Basic ${basic}` },
        body: new URLSearchParams(body),
      });
    }
    return fetch(url + '/' + route, {
      method: 'POST',
      headers: { connection: 'close' },
      body: new URLSearchParams({ client_id, ...(isConfidential ? { client_secret } : {}), ...body }),
    });
  };
  const grant = await post('token', {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri,
    resource,
  });
  assert.equal(grant.status, 200);
  await admin('auth/oauth', { oauthEnabled: false });
  const { access_token, refresh_token } = await grant.json();
  const refresh = (refresh_token, extra) =>
    post('token', { grant_type: 'refresh_token', refresh_token, resource, ...extra });
  return {
    access_token,
    refresh_token,
    refresh,
    post,
    client_secret,
    client_id,
    redirect_uri,
    secrets: [
      value,
      code,
      nonce,
      access_token,
      refresh_token,
      client_secret,
      verifier,
      'Not persisted',
    ].filter(Boolean),
  };
}
async function call(cfg, access) {
  const client = new Client({ name: 'restart', version: '2.1.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(readEndpoint(cfg).mcpPath, origin(cfg)), {
        requestInit: { headers: { connection: 'close', Authorization: 'Bearer ' + access } },
      }),
    );
    const result = await client.callTool({ name: 'project_info', arguments: {} });
    assert.ok(!result.isError);
    assert.equal(JSON.parse(result.content[0].text).projectId, cfg.projectId);
  } finally {
    await client.close();
  }
}
async function unauthorized(cfg, access) {
  const res = await fetch(origin(cfg) + readEndpoint(cfg).mcpPath, {
    method: 'POST',
    headers: { connection: 'close', authorization: 'Bearer ' + access },
  });
  assert.equal(res.status, 401);
}

test('private evidence separates discovery, errors, restored access and actual use of a refreshed token', async (t) => {
  const { cfg } = await fixture(t, remote);
  const first = await run(t, cfg, true);
  const g = await pair(cfg, first.admin);
  const evidence = async (svc) => (await svc.admin('startup')).evidence;
  const headers = { connection: 'close' };
  assert.equal((await fetch(cfg.admin + '/api/startup', { headers })).status, 401);
  assert.equal((await fetch(origin(cfg) + '/api/startup', { headers })).status, 404);
  const client = new Client({ name: 'evidence-test', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(readEndpoint(cfg).mcpPath, origin(cfg)), {
        requestInit: { headers: { ...headers, Authorization: 'Bearer ' + g.access_token } },
      }),
    );
    await client.listTools();
    const fail = t.mock.method(first.w, 'info', () => {
      throw new Error('Not a successful tool call');
    });
    assert.ok((await client.callTool({ name: 'project_info', arguments: {} })).isError);
    fail.mock.restore();
    assert.equal((await first.admin()).connection.state, 'received');
    assert.deepEqual(
      (await evidence(first)).map((e) => e.event),
      ['registered', 'redirect', 'authorization_code'],
    );
    assert.ok(!(await client.callTool({ name: 'project_info', arguments: {} })).isError);
  } finally {
    await client.close();
  }
  const before = await evidence(first);
  assert.equal(before.at(-1).event, 'project_info');
  assert.equal(before.at(-1).restored, false);
  assert.equal(new Set(before.map((e) => e.client)).size, 1);
  await first.close();
  const next = await run(t, cfg);
  assert.equal((await g.refresh('invalid')).status, 400);
  const refreshed = await (await g.refresh(g.refresh_token)).json();
  await call(cfg, g.access_token);
  await call(cfg, refreshed.access_token);
  const events = await evidence(next);
  const failure = events.find((e) => e.event === 'token_rejected');
  assert.deepEqual(failure, {
    at: failure.at,
    event: 'token_rejected',
    client: before[0].client,
    status: 400,
    stage: 'grant',
    method: 'post',
  });
  const after = events.filter((e) => e.event !== 'token_rejected');
  assert.deepEqual(
    after.map((e) => e.event),
    ['restored', 'refresh_token', 'project_info', 'project_info'],
  );
  assert.ok(after.every((e) => e.restored && e.grant === after[0].grant && e.client === before[0].client));
  assert.equal(after[2].refreshedHere, false);
  assert.equal(after[3].refreshedHere, true);
  const serialized = JSON.stringify([...before, ...events]);
  for (const value of [
    ...g.secrets,
    g.client_id,
    g.redirect_uri,
    refreshed.access_token,
    first.key,
    next.key,
  ])
    assert.ok(!serialized.includes(value));
  assert.ok(!fs.readFileSync(file(cfg), 'utf8').includes('project_info'));
  await next.admin('auth/reset', {});
  assert.deepEqual(await evidence(next), []);
});

test('confidential DCR: restore on restart, auto-refresh after access expiry, revoke durably without saving plaintext', async (t) => {
  const { cfg } = await fixture(t, remote);
  let svc = await run(t, cfg, true);
  const grant = await pair(cfg, svc.admin);
  const { access_token, refresh_token, client_secret, refresh } = grant;
  await call(cfg, access_token);
  const previous = (await svc.auth.verifyAccessToken(access_token)).extra.sessionId;
  const firstKey = svc.key;
  const saved = fs.readFileSync(file(cfg), 'utf8');
  for (const secret of [...grant.secrets, previous, firstKey]) assert.equal(saved.includes(secret), false);
  await svc.close();
  svc = await run(t, cfg);
  assert.notEqual(firstKey, svc.key);
  const state = await svc.admin();
  assert.equal(state.connection.state, 'restored');
  assert.equal(state.connection.lastRequest, 0);
  assert.equal(state.sessions.length, 1);
  await call(cfg, access_token);
  assert.equal((await svc.admin()).connection.state, 'received');
  assert.notEqual((await svc.auth.verifyAccessToken(access_token)).extra.sessionId, previous);
  await svc.close();
  const clock = Date.now();
  t.mock.method(Date, 'now', () => clock + 3700000);
  svc = await run(t, cfg);
  await unauthorized(cfg, access_token);
  for (const bad of ['', hash(client_secret), 'wrong'])
    assert.equal((await refresh(refresh_token, { client_secret: bad })).status, 400);
  assert.equal((await refresh(refresh_token, { resource: 'https://other.example.org/mcp' })).status, 400);
  const response = await refresh(refresh_token);
  assert.equal(response.status, 200);
  const next = await response.json();
  assert.equal(next.refresh_token, refresh_token);
  await call(cfg, next.access_token);
  assert.equal((await grant.post('revoke', { token: refresh_token })).status, 200);
  assert.equal(fs.existsSync(file(cfg)), false);
  await svc.close();
  svc = await run(t, cfg, true);
  await unauthorized(cfg, next.access_token);
  assert.equal((await refresh(refresh_token)).status, 400);
  assert.equal((await svc.admin()).connection.authorized, 0);
});
test('public OAuth refresh rotates and a spent token cannot survive a restart or be replayed', async (t) => {
  const { cfg } = await fixture(t, remote);
  let svc = await run(t, cfg, true);
  const { refresh, refresh_token } = await pair(cfg, svc.admin, false);
  await svc.close();
  svc = await run(t, cfg);
  const next = await (await refresh(refresh_token)).json();
  assert.notEqual(next.refresh_token, refresh_token);
  await call(cfg, next.access_token);
  await svc.close();
  svc = await run(t, cfg);
  assert.equal((await refresh(refresh_token)).status, 400);
  await unauthorized(cfg, next.access_token);
  assert.equal((await refresh(next.refresh_token)).status, 400);
  assert.equal(fs.existsSync(file(cfg)), false);
});
test('restart cache fails closed on profile, authority, permission changes or invalid data', async (t) => {
  const { cfg, raw, storage } = await fixture(t, remote);
  for (const delta of [
    { mcpPort: raw.mcpPort + 10 },
    { publicOrigin: 'https://different.example.org' },
    null,
  ]) {
    const svc = await run(t, cfg, true);
    const g = await pair(cfg, svc.admin);
    await svc.close();
    if (!delta) fs.writeFileSync(file(cfg), '{');
    const other = configure({ ...raw, ...delta }, storage);
    const newSvc = await run(t, other);
    assert.equal((await newSvc.admin()).connection.state, delta ? 'changed' : 'invalid');
    await unauthorized(other, g.access_token);
    assert.equal(fs.existsSync(file(cfg)), false);
    await newSvc.close();
  }
  // Changing ignore, browser or browserOrigins preserves the saved OAuth grant.
  const svc = await run(t, cfg, true);
  await pair(cfg, svc.admin);
  await svc.close();
  const relaxed = configure(
    { ...raw, ignore: ['more/'], browser: 'msedge', browserOrigins: ['http://127.0.0.1:4399'] },
    storage,
  );
  const keptSvc = await run(t, relaxed);
  assert.equal((await keptSvc.admin()).connection.state, 'restored');
  await keptSvc.close();
});
test('legacy service remains ephemeral, explicit opt-in, local expiry, opt-out and reset work across restarts', async (t) => {
  const { cfg } = await fixture(t);
  let svc = await run(t, cfg);
  const old = svc.auth.localToken().value;
  assert.equal(fs.existsSync(file(cfg)), false);
  const options = (await svc.admin()).startup.options;
  assert.equal(options.reconnect, false);
  await svc.admin('startup', { ...options, reconnect: true });
  await unauthorized(cfg, old);
  const local = svc.auth.localToken();
  assert.ok(!fs.readFileSync(file(cfg), 'utf8').includes(local.value));
  await svc.close();
  svc = await run(t, cfg);
  await call(cfg, local.value);
  await svc.close();
  const now = local.expiresAt * 1000 + 1;
  t.mock.method(Date, 'now', () => now);
  svc = await run(t, cfg);
  assert.equal((await svc.admin()).connection.state, 'expired');
  await unauthorized(cfg, local.value);
  assert.equal(fs.existsSync(file(cfg)), false);
  const second = svc.auth.localToken();
  await svc.admin('auth/reset', {});
  assert.equal(fs.existsSync(file(cfg)), false);
  await svc.close();
  svc = await run(t, cfg, true);
  await unauthorized(cfg, second.value);
  const third = svc.auth.localToken();
  await svc.admin('startup', options);
  await svc.close();
  svc = await run(t, cfg, true);
  assert.equal((await svc.admin()).connection.reconnect, false);
  await unauthorized(cfg, third.value);
});

test('SDK automatically retries an expired bearer after restart via discovery and one refresh, no new pairing', async (t) => {
  const { cfg } = await fixture(t, remote);
  const first = await run(t, cfg, true);
  const grant = await pair(cfg, first.admin);
  const issuer = cfg.issuer + '/';
  let tokens = {
    access_token: grant.access_token,
    refresh_token: grant.refresh_token,
    token_type: 'Bearer',
    issuer,
  };
  const authProvider = {
    redirectUrl: grant.redirect_uri,
    clientMetadata: { scope: 'mcp' },
    clientInformation: () => ({
      client_id: grant.client_id,
      client_secret: grant.client_secret,
      token_endpoint_auth_method: 'client_secret_post',
      issuer,
    }),
    tokens: () => tokens,
    saveTokens: (next) => {
      tokens = next;
    },
    redirectToAuthorization: () => assert.fail('Unexpected re-pair'),
    saveCodeVerifier: () => assert.fail('Unexpected authorization code flow'),
  };
  const requests = [];
  const client = new Client({ name: 'reconnect', version: '2.1.0' });
  const { mcpPath } = readEndpoint(cfg);
  const transport = new StreamableHTTPClientTransport(new URL(mcpPath, issuer), {
    authProvider,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.origin, cfg.issuer);
      const headers = new Headers(init?.headers);
      headers.set('connection', 'close');
      const response = await fetch(origin(cfg) + url.pathname + url.search, {
        ...init,
        headers,
        redirect: 'error',
      });
      requests.push(url.pathname + ':' + response.status);
      return response;
    },
  });
  try {
    await client.connect(transport);
    await first.close();
    const now = Date.now() + 3700 * 1000;
    t.mock.method(Date, 'now', () => now);
    const restarted = await run(t, cfg);
    requests.length = 0;
    const result = await client.callTool({ name: 'project_info', arguments: {} });
    assert.equal(JSON.parse(result.content[0].text).projectId, cfg.projectId);
    assert.notEqual(tokens.access_token, grant.access_token);
    assert.equal(requests.filter((r) => r === '/token:200').length, 1);
    assert.ok(requests.includes(mcpPath + ':401'));
    assert.ok(requests.includes(mcpPath + ':200'));
    assert.equal((await restarted.admin()).connection.state, 'received');
    const { evidence } = await restarted.admin('startup');
    assert.deepEqual(
      evidence.map((e) => e.event),
      ['restored', 'refresh_token', 'project_info'],
    );
    assert.ok(evidence.at(-1).restored && evidence.at(-1).refreshedHere);
  } finally {
    await client.close();
  }
});

test('confidential refresh has a rolling idle limit and cannot extend past the DCR client lifetime', async (t) => {
  const { cfg } = await fixture(t, remote);
  const now = Date.now();
  let day = 0;
  t.mock.method(Date, 'now', () => now + day * 86400000);
  const service = await run(t, cfg, true);
  const active = await pair(cfg, service.admin);
  const idle = await pair(cfg, service.admin);
  const atDay = (n) => Math.floor(now / 1000) + n * 86400;
  assert.equal(service.auth.status().expiresAt, atDay(90));
  day = 89;
  assert.equal((await active.refresh(active.refresh_token)).status, 200);
  day = 90;
  assert.equal((await idle.refresh(idle.refresh_token)).status, 400);
  assert.equal(service.auth.status().expiresAt, atDay(179));
  for (day = 178; day < 365; day += 89) {
    assert.equal((await active.refresh(active.refresh_token)).status, 200);
    assert.equal(service.auth.status().expiresAt, atDay(Math.min(day + 90, 365)));
  }
  day = 365;
  assert.equal((await active.refresh(active.refresh_token)).status, 400);
  assert.equal((await service.admin()).connection.authorized, 0);
  assert.equal(fs.existsSync(file(cfg)), false);
});

test('upgrading an old read-only grant requires reauthorization instead of widening access', async (t) => {
  const { cfg, storage, raw } = await fixture(t, { readOnly: true });
  const service = await run(t, cfg, true);
  const local = service.auth.localToken();
  await service.close();
  const saved = JSON.parse(fs.readFileSync(file(cfg), 'utf8'));
  saved.binding = hash(JSON.stringify({ ...cfg, readOnly: true, allowPush: false, sandbox: 'none' }));
  fs.writeFileSync(file(cfg), JSON.stringify(saved));
  const next = configure(raw, storage);
  const restarted = await run(t, next);
  assert.equal((await restarted.admin()).connection.state, 'changed');
  await unauthorized(next, local.value);
});

test('DCR supports client_secret_basic and enforces per-grant access and spent refresh caps', async (t) => {
  const { cfg } = await fixture(t, remote);
  const svc = await run(t, cfg, true);
  const basic = await pair(cfg, svc.admin, true, 'client_secret_basic');
  await call(cfg, basic.access_token);
  const basicRefreshed = await basic.refresh(basic.refresh_token);
  assert.equal(basicRefreshed.status, 200);
  const basicTokens = await basicRefreshed.json();
  await call(cfg, basicTokens.access_token);
  const basicRevoked = await basic.post('revoke', { token: basicTokens.refresh_token });
  assert.equal(basicRevoked.status, 200);
  await unauthorized(cfg, basicTokens.access_token);

  // Confidential grant: rolling access token window capped at 16.
  const conf = await pair(cfg, svc.admin, true);
  let latest = conf.access_token;
  for (let i = 0; i < 18; i++) {
    const res = await conf.refresh(conf.refresh_token);
    assert.equal(res.status, 200);
    latest = (await res.json()).access_token;
  }
  const [confRecord] = [...svc.auth.families].filter((g) => g.clientId === conf.client_id);
  assert.equal(confRecord.access.length, 16);
  await unauthorized(cfg, conf.access_token);
  await call(cfg, latest);

  // Public grant: hitting 2000 spent refresh tokens revokes the grant.
  const pub = await pair(cfg, svc.admin, false);
  const [pubRecord] = [...svc.auth.families].filter((g) => g.clientId === pub.client_id);
  pubRecord.spent = Array.from({ length: 2000 }, (_, i) => hash(`old-${i}`));
  const blocked = await pub.refresh(pub.refresh_token);
  assert.equal(blocked.status, 400);
  assert.equal(
    [...svc.auth.families].some((g) => g.clientId === pub.client_id),
    false,
  );
});

test('concurrent public refresh stays idempotent within grace window and unused public DCR clients do not exhaust cap', async (t) => {
  const { cfg } = await fixture(t, remote);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const svc = await run(t, cfg, true);
  const pub = await pair(cfg, svc.admin, false);

  // Concurrent refresh with the same public refresh token returns the rotated pair instead of revoking.
  const [firstRes, secondRes] = await Promise.all([
    pub.refresh(pub.refresh_token),
    pub.refresh(pub.refresh_token),
  ]);
  assert.equal(firstRes.status, 200);
  assert.equal(secondRes.status, 200);
  const firstTokens = await firstRes.json();
  const secondTokens = await secondRes.json();
  assert.equal(secondTokens.refresh_token, firstTokens.refresh_token);
  assert.equal(secondTokens.access_token, firstTokens.access_token);
  await call(cfg, firstTokens.access_token);

  // Concurrent MCP tool calls on the same session all complete cleanly.
  await Promise.all([
    call(cfg, firstTokens.access_token),
    call(cfg, firstTokens.access_token),
    call(cfg, firstTokens.access_token),
  ]);

  // After the 10-second grace window expires, replaying the spent token still revokes the grant.
  now += 11_000;
  assert.equal((await pub.refresh(pub.refresh_token)).status, 400);
  await unauthorized(cfg, firstTokens.access_token);

  // Unused public DCR registrations are evicted rather than locking out the 100-client cap,
  // while active authorized clients remain intact.
  const active = await pair(cfg, svc.admin, true);
  const redirect_uri = 'https://oauth-redirect.googleusercontent.com/a/orbit-cap';
  for (let i = 0; i < 105; i++) {
    svc.auth.clientsStore.registerClient({
      client_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      redirect_uris: [redirect_uri],
      token_endpoint_auth_method: 'none',
    });
  }
  assert.equal(svc.auth.clients.size, 100);
  assert.ok(svc.auth.clients.has(active.client_id));
  await call(cfg, active.access_token);

  // Local RPC diagnostics log records start/done timing without leaking tokens or the secret MCP path.
  const diagLog = fs.readFileSync(path.join(cfg.storage, 'mcp-diagnostics.log'), 'utf8');
  assert.match(diagLog, /start route=mcp method=POST/);
  assert.match(diagLog, /done route=mcp method=POST status=200 ms=\d+ rpc=tools\/call tool=project_info/);
  assert.match(diagLog, /done route=\/token method=POST status=200/);
  assert.ok(!diagLog.includes(active.access_token));
  assert.ok(!diagLog.includes(active.refresh_token));
  assert.ok(!diagLog.includes(readEndpoint(cfg).mcpPath));
});
