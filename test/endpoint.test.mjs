import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fixture } from './fixture.mjs';
import { load, save } from '../src/common.mjs';
import { configure } from '../src/startup/config.mjs';
import { serve } from '../src/transport/http.mjs';
import { Workbench } from '../src/workbench.mjs';
import { endpointFile, readEndpoint } from '../src/transport/endpoint.mjs';
import { connectFunnel as connect } from '../src/transport/funnel.mjs';
import { launch as launchBrowser } from '../src/execution/browser.mjs';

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

const origin = 'https://orbit.example.ts.net';
const connectFunnel = (cfg, options) =>
  connect(cfg, { resolveCli: () => 'tailscale', startClient: null, ...options });
function status(name = 'Orbit.Example.ts.net.', state = 'Running') {
  return { stdout: JSON.stringify({ BackendState: state, Self: { DNSName: name } }) };
}
function proxy(output) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.connected = true;
  child.disconnect = (code = 0) => {
    child.connected = false;
    child.stdout.end();
    child.stderr.end();
    child.emit('exit', code);
  };
  queueMicrotask(() => output(child));
  return child;
}

test('automatic first-run setup opens only Tailscale approvals and waits for the exact DNS name', async (t) => {
  const { cfg, raw, storage } = await fixture(t);
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  let loggedIn = false,
    installed = false;
  const customCli = 'D:\\My Tools\\工具\\Tailscale\\tailscale.exe';
  const resolveCli = t.mock.fn(() => (installed ? customCli : 'tailscale.exe'));
  const notices = [];
  const spawnInstaller = (cli, args, options) => {
    assert.deepEqual(notices, ['cli.tailscaleInstall']);
    assert.equal(cli, 'winget.exe');
    assert.deepEqual(args, [
      'install',
      '--id',
      'Tailscale.Tailscale',
      '--exact',
      '--source',
      'winget',
      '--interactive',
    ]);
    assert.equal(options.stdio, 'inherit');
    assert.ok(options.timeout > 300_000);
    const child = new EventEmitter();
    queueMicrotask(() => {
      installed = true;
      child.emit('close', 0);
    });
    return child;
  };
  const run = async (cli, args) => {
    assert.equal(cli, installed ? customCli : 'tailscale.exe');
    if (args[0] === 'funnel') return { stdout: JSON.stringify({ TCP: { 8443: { HTTPS: true } } }) };
    assert.deepEqual(args, ['status', '--json', '--peers=false']);
    if (!installed) throw Object.assign(new Error(), { code: 'ENOENT' });
    return loggedIn ? status() : status('', 'NeedsLogin');
  };
  const opened = [];
  const browser = async (url) => opened.push(url);
  const launch = t.mock.fn((cli, args) =>
    proxy((child) => {
      assert.equal(cli, customCli);
      if (args[0] === 'up') {
        child.stderr.write('\thttps://login.tailscale.com/a/test\n');
        loggedIn = true;
        child.disconnect();
      } else {
        assert.deepEqual(args, ['funnel', '--https=443', `http://127.0.0.1:${cfg.mcpPort}`]);
        child.stdout.write('https://login.tailscale.com.example.org/not-auth\n');
        child.stdout.write('  https://login.tailscale.com/f/funnel\n');
        child.stdout.write('Available on the internet:\n\n' + origin + '/\n');
      }
    }),
  );
  const session = await connectFunnel(cfg, {
    run,
    browser,
    launch,
    resolveCli,
    spawnInstaller,
    notify: (key) => notices.push(key),
  });
  assert.equal(resolveCli.mock.callCount(), 2);
  assert.deepEqual(notices, ['cli.tailscaleInstall', 'cli.tailscaleLogin', 'cli.funnelStarting']);
  assert.deepEqual(opened, ['https://login.tailscale.com/a/test', 'https://login.tailscale.com/f/funnel']);
  assert.equal(session.profile.issuer, origin);
  assert.deepEqual(load(cfg.filename), { ...raw, funnel: true, publicOrigin: origin });
  const child = launch.mock.calls.at(-1).result;
  await session.close();
  assert.equal(child.connected, false);
  assert.equal(session.error, undefined);
});

test('a cold Tailscale service starts once and can take time to accept CLI requests', async (t) => {
  const { cfg } = await fixture(t, { funnel: true, publicOrigin: origin });
  const startClient = t.mock.fn(() => true);
  let probes = 0;
  const session = await connectFunnel(cfg, {
    startClient,
    browser: assert.fail,
    spawnInstaller: assert.fail,
    run: async (_cli, [cmd]) => {
      assert.equal(startClient.mock.callCount(), 1);
      if (cmd === 'funnel') return { stdout: 'null' };
      if (++probes === 1) throw new Error('service not ready');
      return status();
    },
    launch: (_cli, [cmd]) => {
      assert.equal(cmd, 'funnel');
      return proxy((child) => child.stdout.write(origin + '/\n'));
    },
  });
  t.after(() => session.close?.());
  assert.equal(session.error, undefined);
  assert.equal(probes, 2);
});

test('Funnel waits for Tailscale startup and the current node name after login', async (t) => {
  const { cfg } = await fixture(t, { funnel: true, publicOrigin: origin });
  const states = [status('', 'NoState'), status('', 'NeedsLogin'), status('', 'Starting'), status()];
  const commands = [];
  const session = await connectFunnel(cfg, {
    browser: assert.fail,
    run: async (_cli, args) => (args[0] === 'status' ? states.shift() : { stdout: 'null' }),
    launch: (_cli, [cmd]) =>
      proxy((child) => {
        commands.push(cmd);
        if (cmd === 'up') child.disconnect();
        else child.stdout.write(origin + '/\n');
      }),
  });
  t.after(() => session.close?.());
  assert.equal(session.error, undefined);
  assert.deepEqual(commands, ['up', 'funnel']);
  const pending = await connectFunnel(cfg, {
    run: async () => status('', 'NoState'),
    launch: assert.fail,
    timeout: 10,
  });
  assert.match(pending.error, /not ready/);
});

test('a canceled, missing or timed-out installer explains local fallback without starting login', async (t) => {
  const { cfg } = await fixture(t);
  const run = async () => {
    throw Object.assign(new Error(), { code: 'ENOENT' });
  };
  const skip = t.mock.fn(assert.fail);
  assert.match((await connectFunnel(cfg, { run, spawnInstaller: skip })).error, /Tailscale CLI/);
  for (const [outcome, message] of [
    ['cancel', /canceled or failed/],
    ['missing', /canceled or failed/],
    ['timeout', /Timed out/],
  ]) {
    const spawnInstaller = () => {
      const child = new EventEmitter();
      child.killed = outcome === 'timeout';
      queueMicrotask(() => {
        if (outcome === 'missing') child.emit('error', new Error('winget not found'));
        else child.emit('close', child.killed ? null : 1);
      });
      return child;
    };
    const warn = t.mock.fn();
    const result = await connectFunnel(cfg, { run, browser: skip, launch: skip, spawnInstaller, warn });
    assert.match(result.error, message);
    assert.deepEqual(warn.mock.calls[0].arguments, [result.error]);
  }
  assert.equal(skip.mock.callCount(), 0);
});

test('offline, declined, timed out or renamed Funnel never overwrites a project or an existing proxy', async (t) => {
  const { cfg, raw, storage } = await fixture(t);
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  const skip = t.mock.fn(assert.fail);
  for (const extra of [{ funnel: false }, { publicOrigin: 'https://custom.example.org' }])
    assert.equal(await connectFunnel({ ...cfg, ...extra }, { run: skip, startClient: skip }), undefined);
  assert.equal(skip.mock.callCount(), 0);
  const missing = async () => {
    throw Object.assign(new Error(), { code: 'ENOENT' });
  };
  assert.match((await connectFunnel(cfg, { run: missing })).error, /Tailscale CLI/);
  await assert.rejects(connectFunnel(cfg, { requested: true, run: missing }), /Tailscale CLI/);
  assert.match((await connectFunnel(cfg, { run: async () => status('', 'NeedsLogin') })).error, /Sign in/);
  const inUse = { TCP: { 443: { HTTPS: true } } };
  for (const active of [inUse, { Foreground: { existing: inUse } }]) {
    const busy = await connectFunnel(cfg, {
      run: async (_cli, args) => (args[0] === 'status' ? status() : { stdout: JSON.stringify(active) }),
      launch: skip,
    });
    assert.match(busy.error, /port 443/);
  }
  const run = async () => status();
  for (const output of [
    (child) => child.disconnect(1),
    (child) => child.stdout.write(`Waiting for ${origin}/\n${origin}.other.example/\n`),
  ]) {
    const launch = t.mock.fn(() => proxy(output));
    const result = await connectFunnel(cfg, { run, launch, timeout: 35 });
    assert.match(result.error, /Funnel is not running/);
    assert.equal(launch.mock.calls[0].result.connected, false);
    assert.deepEqual(load(cfg.filename), raw);
  }
  const saved = { ...raw, publicOrigin: origin, funnel: true };
  save(cfg.filename, saved);
  const previous = configure(saved, storage, cfg.filename);
  const renamed = await connectFunnel(previous, {
    run: async () => status('new.example.ts.net.'),
    launch: skip,
  });
  assert.match(renamed.error, /hostname changed/);
  assert.equal(skip.mock.callCount(), 0);
  assert.deepEqual(load(cfg.filename), saved);
});

test('failed or interrupted forwarding is visible in the console and does not erase the saved HTTPS URL', async (t) => {
  const { w, cfg, raw, storage } = await fixture(t, { funnel: true, publicOrigin: origin });
  cfg.filename = path.join(storage, 'profile.json');
  save(cfg.filename, raw);
  const launch = t.mock.fn(() => proxy((child) => child.stdout.write(origin + '/\n')));
  const service = await serve(w, false, undefined, {
    publish: (profile) => connectFunnel(profile, { run: async () => status(), launch }),
  });
  t.after(() => service.close());
  const state = async () =>
    (await fetch(cfg.admin + '/api/state', { headers: { 'x-orbit-admin': service.key } })).json();
  const first = await state();
  assert.equal(first.funnel.active, true);
  assert.ok(!readEndpoint(cfg).offline);
  assert.equal(first.endpoint, origin + readEndpoint(cfg).mcpPath);
  launch.mock.calls[0].result.disconnect(1);
  const next = await state();
  assert.equal(next.funnel.active, false);
  assert.match(next.funnel.error, /not running/);
  assert.equal(next.endpoint, first.endpoint);
  assert.equal(readEndpoint(cfg).offline, true);
  assert.equal(next.oauthEnabled, false);
  assert.deepEqual(load(cfg.filename), raw);
  await service.close();
  const offline = await serve(new Workbench(cfg), false, undefined, {
    publish: (profile) => connectFunnel(profile, { run: async () => status('', 'NeedsLogin') }),
  });
  t.after(() => offline.close());
  assert.equal(offline.auth.resource.href, first.endpoint);
  assert.equal(readEndpoint(cfg).endpoint, first.endpoint);
  assert.equal(readEndpoint(cfg).offline, true);
  assert.match(offline.funnel.error, /Sign in/);
  assert.deepEqual(load(cfg.filename), raw);
});

test(
  'MCP copy uses the displayed project URL and hides a disconnected HTTPS endpoint',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const browser = await launchBrowser('auto');
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 360, height: 680 } });
    page.setDefaultTimeout(5000);
    // Exercise both clipboard paths without replacing the desktop clipboard.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          async writeText(value) {
            if (window.denied) throw Error('NotAllowedError');
            window.copied = value;
          },
        },
      });
      document.execCommand = (command) => {
        const field = document.activeElement;
        if (command !== 'copy' || field.tagName !== 'TEXTAREA') return false;
        window.copied = field.value.slice(field.selectionStart, field.selectionEnd);
        return true;
      };
    });
    for (const remote of [false, true]) {
      const { w, cfg } = await fixture(t, remote ? { funnel: true, publicOrigin: origin } : {});
      const service = await serve(w, false, undefined, {
        oneClick: true,
        publish: remote ? () => ({}) : undefined,
      });
      t.after(() => service.close());
      await page.goto(cfg.admin + '/#' + service.key);
      await page.getByRole('button', { name: '连接客户端', exact: true }).click();
      const row = page.locator('.endpoint');
      const url = service.auth.resource.href;
      assert.equal(await row.locator('code').innerText(), url);
      if (!remote) assert.match(await row.innerText(), /本机 MCP/);
      for (const denied of [false, true]) {
        await page.evaluate((denied) => {
          window.denied = denied;
          window.copied = '';
        }, denied);
        await row.getByRole('button', { name: '复制', exact: true }).click();
        assert.equal(await page.evaluate(() => window.copied), url);
        assert.equal(await page.locator('dialog[open], .copy-buffer').count(), 0);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (remote) {
        service.funnel.error = 'offline';
        await page.getByRole('button', { name: '刷新', exact: true }).click();
        await row.waitFor({ state: 'detached' });
        assert.ok(!(await page.locator('#content').innerText()).includes(url));
      }
    }
  },
);
