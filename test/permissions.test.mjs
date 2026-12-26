import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, port } from './fixture.mjs';
import { Workbench } from '../src/workbench.mjs';
import { configure } from '../src/startup/config.mjs';
import { pause, save } from '../src/common.mjs';
import { serve } from '../src/transport/http.mjs';
const mode = (w, mode) => w.updatePolicy({ scope: 'global', mode });
const version = { command: 'node --version' };

test('one persistent global mode across projects and sessions; switching does not drain pending commands', async (t) => {
  const { w, cfg, raw, folder, storage } = await fixture(t);
  w.openSession('a', 'first');
  w.openSession('b', 'second');
  const root = path.join(folder, 'second');
  fs.mkdirSync(root);
  const other = new Workbench(configure({ ...raw, root }, storage));
  t.after(() => other.close());
  assert.equal(w.info().permissions.mode, 'review');
  const pending = await w.run(version, 'a');
  assert.equal(pending.status, 'pending');
  mode(other, 'turbo');
  assert.equal((await w.review(pending.id)).status, 'pending');
  assert.equal(w.jobs.list().length, 0);
  assert.equal(w.state().permissions.mode, 'turbo');
  const again = new Workbench(cfg);
  t.after(() => again.close());
  assert.equal(again.info().permissions.mode, 'turbo');
  for (const [workbench, session] of [
    [w, 'a'],
    [w, 'b'],
    [other, 'console'],
  ]) {
    const result = await workbench.run(version, session);
    assert.equal(result.status, 'done');
    assert.equal((await workbench.jobs.logs(result.result.jobId, 5)).status, 'passed');
  }
  assert.equal(w.reviews.size, 1);
  mode(w, 'review');
  assert.equal((await other.run(version)).status, 'pending');
  assert.equal((await w.run(version, 'b')).status, 'pending');
  await other.close();
  w.endSession('a');
  assert.equal((await w.review(pending.id)).status, 'cancelled');
});

test('legacy presets, project overrides, trust and automatic modes cannot authorize shell commands', async (t) => {
  const { cfg, storage } = await fixture(t, {
    commands: { test: { executable: process.execPath, args: ['--version'] } },
    workflows: { verify: ['test'] },
  });
  save(path.join(cfg.state, 'permissions.json'), { mode: 'turbo', trust: { test: 'old' } });
  save(path.join(storage, 'permissions.json'), 'turbo');
  const w = new Workbench(cfg);
  t.after(() => w.close());
  assert.equal(cfg.commands, undefined);
  assert.equal(cfg.workflows, undefined);
  assert.equal(w.info().recipes, undefined);
  assert.equal(w.state().recipes, undefined);
  assert.equal((await w.run(version)).status, 'pending');
  save(path.join(storage, 'permissions.json'), { mode: 'turbo' });
  assert.equal(w.permissions.resolve().mode, 'review');
  save(path.join(storage, 'permissions.json'), 'auto');
  assert.equal((await w.run(version)).status, 'pending');
  for (const scope of ['project', 'session', 'trust', 'rules']) {
    assert.throws(() => w.updatePolicy({ scope, mode: 'turbo', session: 'console' }));
  }
  assert.throws(() => mode(w, 'auto'));
  await assert.rejects(() => w.run({ name: 'test' }));
  assert.equal(w.jobs.list().length, 0);
  await w.close();
});

test('each approval applies only to the exact submitted command and timeout', async (t) => {
  const { w, root, ws } = await fixture(t);
  const input = { command: `node -e "require('fs').writeFileSync('marker','approved')"`, timeoutSec: 15 };
  const r = await w.run(input);
  const detail = JSON.parse(w.state().reviews[0].detail);
  assert.equal(detail.command, input.command);
  assert.equal(detail.timeoutSec, 15);
  assert.equal(detail.project, root);
  assert.equal(detail.shell, w.info().shell);
  input.command = 'node --version';
  assert.equal(ws.bytes('marker', true), null);
  const { jobId } = await w.decide(r.id, true);
  assert.equal((await w.jobs.logs(jobId, 5)).status, 'passed');
  assert.equal(ws.read('marker').text, 'approved');
  await assert.rejects(w.decide(r.id, true), /no longer pending/);
  const repeat = await w.run({ command: detail.command });
  assert.equal(repeat.status, 'pending');
  await w.decide(repeat.id, false);
  assert.equal(w.jobs.list().length, 1);
  assert.ok(!JSON.stringify([w.activity, w.info(), w.recent()]).includes('writeFileSync'));
});

test('file decision never approves verify; denial, expiry and rejection of the edit have independent effects', async (t) => {
  const { w, ws } = await fixture(t);
  const propose = (name) =>
    w.propose({
      title: name,
      operations: [{ path: name, kind: 'create', text: 'ok' }],
      verifyCommand: version.command,
    });
  const no = propose('no');
  await w.decide(no.id, false);
  assert.equal(ws.bytes('no', true), null);
  assert.equal(w.reviews.size, 1);
  for (const name of ['deny', 'expire']) {
    const r = propose(name);
    await w.decide(r.id, true);
    const { result } = await w.review(r.id);
    assert.ok(result.checkpoint);
    assert.equal(ws.read(name).text, 'ok');
    if (name === 'deny') await w.decide(result.verificationReviewId, false);
    else w.reviews.get(result.verificationReviewId).until = 0;
    const done = await w.review(r.id);
    assert.equal(done.status, 'done');
    assert.equal(done.result.verification, 'unverified');
    assert.match(done.result.verificationError, /denied|expired/);
  }
  assert.equal(w.jobs.list().length, 0);
});
test('approval is not widened on a mode change; automatic edits, verification and restores share one policy', async (t) => {
  const { w, ws } = await fixture(t);
  const propose = (path) =>
    w.propose({
      title: path,
      operations: [{ kind: 'create', path, text: 'ok' }],
      verifyCommand: version.command,
    });
  const pending = propose('pending');
  mode(w, 'turbo');
  assert.equal((await w.review(pending.id)).status, 'pending');
  await w.decide(pending.id, false);
  assert.equal(ws.bytes('pending', true), null);
  const done = await propose('now');
  assert.equal(done.status, 'done');
  assert.equal(ws.read('now').text, 'ok');
  assert.equal((await w.jobs.logs(done.result.jobId, 5)).status, 'passed');
  assert.equal(w.propose({ title: 'undo', checkpoint: done.result.checkpoint }).status, 'done');
  assert.equal(ws.bytes('now', true), null);
  assert.ok(!w.activity.some((a) => a.event === 'approved'));
});

test('sandbox always confines commands, forbids external operations, and never falls back to the host', async (t) => {
  const { cfg } = await fixture(t, {
    sandbox: 'none',
    readOnly: true,
    allowPush: true,
    browserOrigins: ['http://127.0.0.1:4320'],
  });
  const w = new Workbench(cfg, {
    probe: () => false,
    wrap: () => {
      throw Error('unreachable');
    },
  });
  t.after(() => w.close());
  mode(w, 'sandbox');
  assert.equal(w.info().shell, '/bin/sh');
  await assert.rejects(() => w.run(version), /sandbox is unavailable/);
  assert.throws(() => w.browser({ url: 'http://127.0.0.1:4320' }), /outside the workspace/);
  await assert.rejects(w.git({ action: 'push' }), /outside the workspace/);
  await assert.rejects(w.conversation('worktree', {}), /outside the workspace/);
  const edit = await w.propose({
    title: 'inside',
    operations: [{ kind: 'create', path: 'new', text: 'ok' }],
    verifyCommand: version.command,
  });
  assert.equal(edit.status, 'done');
  assert.equal(w.ws.read('new').text, 'ok');
  assert.match(edit.result.verificationError, /sandbox is unavailable/);
  assert.equal(w.jobs.list().length, 0);
  assert.equal(w.propose({ title: 'undo', checkpoint: edit.result.checkpoint }).status, 'done');
  assert.equal(w.ws.bytes('new', true), null);
});

test(
  'live Linux / WSL sandbox writes the workspace but not its parent, with no network or host mounts',
  { skip: process.env.ORBIT_SANDBOX_TEST !== '1' },
  async (t) => {
    const { w, root, folder } = await fixture(t);
    mode(w, 'sandbox');
    const outside = path.join(folder, 'outside');
    fs.writeFileSync(outside, 'original');
    const target =
      process.platform === 'win32'
        ? '/mnt/' + outside[0].toLowerCase() + outside.slice(2).replaceAll('\\', '/')
        : outside;
    const command = `pwd && printf '%s' "hello sandbox" > local.txt && ! test -e /etc/passwd && ! test -e '${target}' && ! (echo changed > '${target}') && test ! -e /sys/class/net/eth0`;
    const job = (await w.run({ command })).result.jobId;
    const result = await w.jobs.logs(job, 15);
    assert.equal(result.status, 'passed', result.log);
    assert.ok(result.decision.sandboxed);
    assert.match(result.log, /\/workspace/);
    assert.equal(w.ws.read('local.txt').text, 'hello sandbox');
    assert.equal(fs.readFileSync(outside, 'utf8'), 'original');
    const git = await w.run({
      command: 'git init -b main && git config user.name Orbit && git config user.email test@example.org',
    });
    const init = await w.jobs.logs(git.result.jobId, 10);
    assert.equal(init.status, 'passed', init.log);
    const commit = await w.git({ action: 'commit', paths: ['local.txt'], message: 'Workspace commit' });
    assert.equal(commit.status, 'done', commit.error);
    const timer = await w.run({ command: 'sleep 2 && touch should-not-exist', timeoutSec: 1 });
    const stopped = await w.jobs.logs(timer.result.jobId, 6);
    assert.equal(stopped.status, 'timeout', stopped.log);
    await pause(1400);
    assert.equal(fs.existsSync(path.join(root, 'should-not-exist')), false);
    fs.linkSync(outside, path.join(root, 'alias'));
    await assert.rejects(() => w.run({ command: 'echo changed > alias' }), /Links and special/);
  },
);

test('a switch back to review during launch prevents an automatic spawn', async (t) => {
  const { w, cfg } = await fixture(t, { sandbox: 'bubblewrap' });
  mode(w, 'sandbox');
  const other = new Workbench(cfg, {
    probe: () => {
      mode(w, 'review');
      return true;
    },
    wrap: (invocation) => invocation,
  });
  t.after(() => other.close());
  await assert.rejects(() => other.run(version), /Permissions changed/);
  assert.equal(other.jobs.list().length, 0);
});

test('readOnly is retired; duplicate services rejected even with different ports', async (t) => {
  const { w, cfg } = await fixture(t, { readOnly: true });
  assert.equal(cfg.readOnly, undefined);
  assert.equal((await w.run(version)).status, 'pending');
  mode(w, 'turbo');
  assert.equal((await w.jobs.logs((await w.run(version)).result.jobId, 5)).status, 'passed');
  const svc = await serve(w);
  t.after(() => svc.close());
  const other = new Workbench({ ...cfg, adminPort: await port(), mcpPort: await port() });
  t.after(() => other.close());
  await assert.rejects(serve(other), /workspace/);
});

test('branch switches preserve global mode, cancel pending requests and handoffs, and isolate active tasks', async (t) => {
  const { w } = await fixture(t);
  const wait = { command: 'node -e "setInterval(()=>{},1000)"' };
  const first = w.history.importCopy({ title: 'first', text: 'visible' });
  const fork = await w.conversation('fork', { id: first.id, turn: 1, version: first.version });
  const session = 'bound';
  w.openSession(session, 'demo');
  w.bind(session, first.id);
  const review = w.propose(
    { title: 'write', operations: [{ kind: 'create', path: 'out', text: 'data' }] },
    session,
  );
  mode(w, 'turbo');
  w.history.preview({ ...first, turn: 1, session });
  const pending = w.history.read(session);
  w.bind(session, fork.id);
  await assert.rejects(pending);
  assert.equal(w.history.previews.size, 0);
  assert.equal(w.permissions.resolve().mode, 'turbo');
  assert.equal((await w.review(review.id)).status, 'cancelled');
  const job = (await w.run(wait, session)).result.jobId;
  await assert.rejects(() => w.run(wait, 'console'), /Shared workspace/);
  assert.throws(() => w.bind(session, first.id), /Stop active/);
  await w.jobs.stop(job);
  assert.equal(w.history.get(fork.id).evidence.at(-1).status, 'stopped');
  assert.deepEqual(w.history.get(first.id).evidence, []);
});

test('TerminalSandbox wrap and wrapAsync report hard link path with pnpm hint and i18n mapping', async (t) => {
  const { TerminalSandbox, clearProbeCache } = await import('../src/execution/sandbox.mjs');
  const { translator } = await import('../shared/i18n/index.js');
  const { cfg, root, write } = await fixture(t);
  write('deps/a.js', 'module.exports = 1;');
  fs.linkSync(path.join(root, 'deps', 'a.js'), path.join(root, 'deps', 'b.js'));
  const sandbox = new TerminalSandbox(cfg);
  const checkError = (err) => {
    assert.match(err.message, /Links and special files are not supported in sandbox: deps\/[ab]\.js/);
    assert.match(err.message, /hard link.*pnpm/i);
    const zh = translator('zh-CN').message(err.message);
    assert.match(zh, /沙盒不支持硬链接：deps\/[ab]\.js/);
    assert.match(zh, /pnpm/);
    return true;
  };
  assert.throws(() => sandbox.wrap({ executable: '/bin/sh', args: ['-c', 'true'] }), checkError);
  await assert.rejects(sandbox.wrapAsync({ executable: '/bin/sh', args: ['-c', 'true'] }), checkError);
  clearProbeCache();
  const missing = new TerminalSandbox({ ...cfg, root: path.join(root, 'missing-dir') });
  assert.equal(missing.probe({ fresh: true }), false);
  assert.equal(await missing.probeAsync({ fresh: true }), false);
});

test('workspace mode confines commands with network enabled, never falls back, and removes non-scope blocks', async (t) => {
  const { cfg } = await fixture(t, {
    browserOrigins: ['http://127.0.0.1:4320'],
  });
  const calls = [];
  const unavailable = new Workbench(cfg, {
    probe: (options) => {
      calls.push(['probe', options]);
      return false;
    },
    wrap: () => {
      throw Error('unreachable');
    },
  });
  t.after(() => unavailable.close());
  mode(unavailable, 'workspace');
  assert.equal(unavailable.info().shell, '/bin/sh');
  assert.match(unavailable.info().sandbox, /bubblewrap · network$/);
  await assert.rejects(() => unavailable.run(version), /sandbox is unavailable/);
  assert.deepEqual(calls, [['probe', { network: true }]]);
  assert.deepEqual(unavailable.permissions.evaluate({ external: true }), {
    mode: 'workspace',
    source: 'global',
    action: 'run',
    reason: 'Workspace files and commands only',
  });
  const edit = await unavailable.propose({
    title: 'workspace-write',
    operations: [{ kind: 'create', path: 'note.txt', text: 'ok' }],
    verifyCommand: version.command,
  });
  assert.equal(edit.status, 'done');
  assert.equal(unavailable.ws.read('note.txt').text, 'ok');
  assert.match(edit.result.verificationError, /sandbox is unavailable/);

  const wrapped = [];
  const available = new Workbench(cfg, {
    probe: (options) => {
      wrapped.push(['probe', options]);
      return true;
    },
    wrap: (invocation, options) => {
      wrapped.push(['wrap', invocation, options]);
      return { executable: process.execPath, args: ['-e', 'console.log("wrapped-net")'] };
    },
  });
  t.after(() => available.close());
  const started = await available.run({ command: 'echo hi' });
  assert.equal(started.status, 'done');
  const log = await available.jobs.logs(started.result.jobId, 5);
  assert.equal(log.status, 'passed', log.log);
  assert.ok(log.decision.sandboxed);
  assert.match(log.log, /wrapped-net/);
  assert.deepEqual(wrapped[0], ['probe', { network: true }]);
  assert.deepEqual(wrapped[1], [
    'wrap',
    { executable: '/bin/sh', args: ['-c', 'echo hi'] },
    { network: true },
  ]);

  const { TerminalSandbox } = await import('../src/execution/sandbox.mjs');
  const real = new TerminalSandbox(cfg);
  assert.ok(real.invocation(['/bin/sh', '-c', 'true']).args.includes('offline'));
  assert.ok(real.invocation(['/bin/sh', '-c', 'true'], { network: true }).args.includes('net'));
});

test(
  'live Linux / WSL workspace mode confines filesystem to /workspace while sharing network',
  { skip: process.env.ORBIT_SANDBOX_TEST !== '1' },
  async (t) => {
    const { w, folder } = await fixture(t);
    mode(w, 'workspace');
    const outside = path.join(folder, 'outside');
    fs.writeFileSync(outside, 'original');
    const target =
      process.platform === 'win32'
        ? '/mnt/' + outside[0].toLowerCase() + outside.slice(2).replaceAll('\\', '/')
        : outside;
    const command = `pwd && printf '%s' "hello workspace" > local.txt && ! test -e /etc/passwd && ! test -e '${target}' && ! (echo changed > '${target}') && test -e /etc/resolv.conf`;
    const job = (await w.run({ command })).result.jobId;
    const result = await w.jobs.logs(job, 15);
    assert.equal(result.status, 'passed', result.log);
    assert.ok(result.decision.sandboxed);
    assert.match(result.log, /\/workspace/);
    assert.equal(w.ws.read('local.txt').text, 'hello workspace');
    assert.equal(fs.readFileSync(outside, 'utf8'), 'original');
  },
);
